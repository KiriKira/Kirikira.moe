# 迁移执行手册（给执行迁移的人/agent）

本手册假设新站代码已就绪（本仓库根目录的 Astro 项目），你手上有旧站生产库 `db.sqlite3`。
按顺序执行；每一步都有「预期结果」，不符合就停下来排查，不要跳步。

> **隐私红线**：`data/` 目录已被 `.gitignore` 忽略。`db.sqlite3`、`data/comments.sql`、
> `data/images.json`、`data/migration-report.md` 含评论者邮箱等个人数据，**绝不能提交或上传到任何地方**
> （除了 `wrangler d1 execute` 导入 D1）。提交前务必 `git status` 确认 `data/` 下没有文件被跟踪。

## 0. 环境

- Node **≥ 22.23.4**（推荐 24 LTS；`.node-version` 写的是 24）。迁移脚本用到 Node 内置的 `node:sqlite` 和 TypeScript 类型擦除，无需额外依赖。
- `npm ci`
- Cloudflare 账号，`npx wrangler login`（或设置 `CLOUDFLARE_API_TOKEN`）。
- 先跑一遍自检：`npm test && npx astro check && npm run build`，应全部通过（0 errors）。

## 1. 先用假数据演练（可选但推荐，2 分钟）

```sh
npm run migrate:fixture                       # 生成 data/fixture.sqlite3（与 Django 相同表结构）
npm run migrate:export -- --db data/fixture.sqlite3
npm run migrate:images
npm run migrate:verify -- --db data/fixture.sqlite3
```

预期：verify 输出 `OK: migrated content matches the database.`。
演练完**清理**：`rm src/content/posts/*.md; rm -rf public/uploads/legacy; git checkout public/_redirects; rm data/*`
（保留 `src/content/posts/.gitkeep`）。

## 2. 导出真实数据

```sh
mkdir -p data && cp /path/to/db.sqlite3 data/db.sqlite3
npm run migrate:export                        # 默认读取 data/db.sqlite3
```

生成：

| 输出 | 说明 | 提交？ |
|---|---|---|
| `src/content/posts/<id>.md` | 每篇文章一个文件，草稿带 `draft: true` | ✅ |
| `public/_redirects` 中的生成块 | 旧分类 URL `/category/<pk>/` → `/category/<名称>/` 的 301 | ✅ |
| `data/comments.sql` | 旧评论的 `INSERT OR IGNORE`（按 `legacy_id` 幂等） | ❌ |
| `data/migration-report.md` | 数量统计 + 需人工检查的清单 | ❌ |
| `data/legacy-urls.txt` | 旧站所有公开 URL，供第 6 步检查 | ❌ |

要点：
- **URL 不变**：文章文件名/slug 默认就是旧的数字 id，所以 `/post/12/` 原样可用，无需重定向。
  想给旧文换成英文 slug：写 `data/slugs.json`（如 `{"12": "v2ray-mitm"}`），带 `--slugs data/slugs.json --force` 重跑，会自动生成 `/post/12/ → /post/v2ray-mitm/` 的 301。
- **评论归属**：迁移文章的评论线程 id 固定为 `legacyId`（见 `src/lib/posts.ts` 的 `commentThreadId`），改 slug 不会丢评论。**不要改 `legacyId`。**
- 已存在的文件不会被覆盖，需要时加 `--force`。
- 正文转换（`scripts/migrate/lib.ts`，有单测）：去掉与标题重复的首个标题；pymdownx `???` 折叠块 → `<details>`；`` `#!lang code` `` → 普通行内代码；setext 标题转 ATX；标题整体平移使最浅一级为 `##`（旧站 downheader 的效果）；`~a b~` 转义（旧站不会把带空格的当下标）。`H~2~O` 这类下标保留，站点开启了 subscript，渲染与旧站一致。
- 摘要为空的文章会自动截取正文开头生成摘要（报告里标为 `auto-excerpt`，不想要就加 `--no-auto-excerpt`）。

**检查 `data/migration-report.md`**：
- `posts in DB` / `published` / `drafts` 数量合理；`orphan comments` 是引用了已删除文章的评论（被跳过）。
- 「Things to review by hand」逐条看：`raw-embed`（含 iframe/script，确认还能用）、`single-tilde`、`details-converted`、`inlinehilite-converted`。

## 3. 迁移图片

```sh
npm run migrate:images            # 加 --dry-run 先看会处理什么
```

- 外链图片（主要是 `i.yusa.me`，截至 2026-10 仍可访问）下载到 `public/uploads/legacy/<hash>.<ext>`，并改写文章里的链接；源站失效时自动尝试 Wayback Machine 原图。
- `/static/...` 从 `legacy/blog/static/` 复制；`/media/...` 需要旧服务器的 MEDIA_ROOT：`--media-dir /path/to/media`。
- 可重复执行（已下载的会跳过）。结果见 `data/images.json`。
- 失败的 URL 会保留原外链；如果不想下载某些站点的图（如 GitHub raw），用 `--skip-hosts raw.githubusercontent.com`。

## 4. 校验

```sh
npm run migrate:verify -- --check-remote
npm run build
```

预期：verify 退出码 0（`WARN` 可以接受但要看一眼：仍为外链的图片、失效的音乐 URL 等）；build 成功。
构建会用 zod 校验所有文章的 front matter，如果报错，按提示修文章。

抽查渲染：`npm run dev`，打开 http://localhost:4321 ，至少看：首页、一篇代码多的文章（如 V2Ray 系列）、一篇带音乐的文章、一篇有折叠块/脚注的文章、分类页、`/archives/`。和旧站（如果还在线）或 `legacy/articles-md/` 对照。

## 5. 提交内容

```sh
git status                         # 确认 data/ 下没有任何文件出现
git add src/content/posts public/uploads public/_redirects
git commit -m "content: migrate posts from Django database"
```

## 6. Cloudflare 部署

### 6.1 D1 数据库与密钥

```sh
npx wrangler d1 create kirikira
# 把输出的 database_id 填进 wrangler.jsonc 的 d1_databases[0].database_id（替换全 0 占位）
npm run db:migrate:remote          # 建表（含 0002：AI 打分字段；以后新增 migration 也是这条命令）
npx wrangler d1 execute kirikira --remote --file data/comments.sql    # 导入旧评论（可重复执行）
npx wrangler d1 execute kirikira --remote --command "SELECT COUNT(*) FROM comments"
# ↑ 应等于报告里的 "comments exported to SQL"

openssl rand -hex 32 > /tmp/comment_secret && npx wrangler secret put COMMENT_SECRET < /tmp/comment_secret
# 把这个值存进密码管理器再删掉文件：重建 Worker 时要用同一个值（否则旧的 IP 哈希/封禁规则对不上）
```

### 6.2 部署（必须走 `scripts/deploy.mjs`，不要直接 `wrangler deploy`）

> 背景：预览站出现过「构建成功、上传成功，但所有路径（连 `/robots.txt` 都）返回 `error code: 1101`」，
> 只能删掉 Worker 重建。`astro build` 会让裸的 `wrangler deploy` 走 `no_bundle` 多模块上传（主模块 + 二十多个 chunk），
> 这条路反复出事。`scripts/deploy.mjs` 改为上传**单个打包好的脚本**，并且**新版本先不接流量**：
>
> 1. 预检：构建产物齐全、只有 1 个脚本、gzip 后远小于免费版 3 MiB 上限、D1 id 不是占位符
> 2. D1 迁移（迁移必须兼容正在运行的旧版本：只加列/加表，不删不改）
> 3. `wrangler versions upload`：上传新版本，拿到它专属的预览地址，**此时线上流量仍在旧版本**
> 4. `scripts/smoke.mjs` 冒烟测试这个预览地址（静态文件、首页、文章页、归档、RSS、评论 API + D1、PoW 签名、后台 404、404 页）——不通过就停，线上不受影响
> 5. 通过才 `wrangler versions deploy <新版本>@100%`，并更新 cron
> 6. 再对线上地址冒烟一次；失败则**自动回滚**到上一个版本并再验证
>
> 任何一步失败都以非 0 退出：GitHub Actions 标红并开 issue 通知你（见下）。

**自动部署：GitHub Actions**（`.github/workflows/deploy.yml`，不用 Cloudflare Workers Builds）

push 到 `main` 就跑（在线编辑器 Sveltia CMS 保存也是提交到 `main`）：`npm ci` → `npm test` → `npm run build` → `node scripts/deploy.mjs`。
每次都是全新环境、不用任何构建缓存，完整日志在 GitHub 的 Actions 页面。Workers Builds 曾经在删文章后构建失败却没有任何提醒（首页和文章页都停在旧版本），所以换掉了。

一次性设置：

1. Cloudflare → My Profile → API Tokens → Create Token → 模板 **Edit Cloudflare Workers**，再加一条权限 **Account · D1 · Edit**；Account Resources 只选你的账户，Zone Resources 选 `kirikira.moe`（绑域名要用）。
2. GitHub 仓库 → Settings → Secrets and variables → Actions：
   - Secrets：`CLOUDFLARE_API_TOKEN`（上一步的 token）、`CLOUDFLARE_ACCOUNT_ID`（控制台右侧栏的 Account ID）
   - Variables：`SITE_URL=https://kirikira.moe`（**域名绑好之后**再加；没加时用 workers.dev 地址做发布后验证）
3. **停用 Workers Builds**：Worker → Settings → Build → Disconnect。不停的话每次 push 两边各部署一次。

失败时（构建、测试、冒烟、发布任何一步）：线上**仍是上一个版本**；commit 显示红 ✗；自动开一个 `deploy-failed` issue，里面有日志末尾和运行链接（GitHub 会按你的通知设置发邮件/App 推送；建议在仓库右上角 Watch 选 All Activity 或至少 Issues）。下一次部署成功时 issue 自动关闭。
手动重跑：Actions → Deploy → Run workflow → 选分支。

**第一次部署**（新 Worker 还没有可回滚的版本，只能显式确认）：

```sh
npm run build
node scripts/deploy.mjs --first          # 部署到 kirikira-moe.<子域>.workers.dev 并冒烟
npm run check-urls -- https://kirikira-moe.<子域>.workers.dev
```

预期：冒烟 `All 10 checks passed`，`N/N legacy URLs OK.`。之后的每次发布都不需要 `--first`；
如果脚本说「could not read the live version」，说明 API/登录出了问题，**不要**加 `--first` 硬推。

随时手动检查任一环境：`npm run smoke -- https://kirikira.moe`。

### 6.3 管理后台保护（Cloudflare Access + GitHub 登录，必须做）

整个后台（CMS、评论管理、过滤规则、后台接口）都在 `/admine` 下，只保护这一个路径，文章和评论区不受影响。登录方式用 GitHub：打开 `/admine/` → 跳到 Cloudflare 的登录页 → 用 GitHub 登录 → 回到后台。预览站和正式站用同一套，只是各建一个 Access 应用。

一次性准备（Zero Trust 控制台，免费计划即可）：

1. **团队域名**：Zero Trust 首次进入时会让你起一个 team 名，比如 `kiri`，得到 `kiri.cloudflareaccess.com`（Settings → Custom Pages 里也能看到）。
2. **GitHub 登录**：GitHub → Settings → Developer settings → OAuth Apps → New OAuth App：
   - Homepage URL：`https://kiri.cloudflareaccess.com`
   - Authorization callback URL：`https://kiri.cloudflareaccess.com/cdn-cgi/access/callback`
   - 创建后拿到 Client ID，再 Generate a new client secret。
   然后 Zero Trust → Integrations → Identity providers → Add new → GitHub，填这两个值，保存后点 Test 试一下。

每个站点一个 Access 应用（Zero Trust → Access controls → Applications → Add → Self-hosted）：

| | 预览站 | 正式站 |
|---|---|---|
| 目标（Destinations，两条） | `kirikira-moe-preview.kiri-so.workers.dev/admine` 和 `…/admine/*` | `kirikira.moe/admine` 和 `kirikira.moe/admine/*` |
| Login methods | 只勾 GitHub，开 Instant Auth（直接跳 GitHub，不用先选） | 同左 |
| Policy | Allow，Include → Emails → 你 GitHub 账号的邮箱（或 Include → GitHub organization / 用户） | 同左 |

创建后在应用的 Additional settings 里复制 **Application Audience (AUD) Tag**，和 team 域名一起填进**对应分支**的 `wrangler.jsonc`：

```jsonc
"ACCESS_TEAM_DOMAIN": "kiri.cloudflareaccess.com",
"ACCESS_AUD": "<这个应用的 AUD>"
```

提交后自动部署。之后：

- 打开 `/admine/` → GitHub 登录 → 进后台；Access 的登录有效期在应用设置里调（Session Duration，默认 24 小时，可以设成一个月）。
- 两个变量一填，Worker 就只认 Access 的登录票据（`Cf-Access-Jwt-Assertion`，签名和 AUD 都校验），旧的 `?token=` 登录自动失效。确认 GitHub 登录能用之后删掉预览站的旧密钥：`npx wrangler secret delete ADMIN_TOKEN --name kirikira-moe-preview`。
- 没登录的人在 `/admine` 下只会被带去 Cloudflare 的登录页；绕过 Access 直接访问（比如版本预览地址 `xxxx-kirikira-moe-preview….workers.dev`）时 Worker 自己校验不通过，看到的是普通 404。发布时的冒烟测试两种都接受。
- 未配置这两个变量时：生产环境后台对所有人都是 404（安全默认），本地 `npm run dev` 直接放行，预览站退回 `?token=` 登录（`ADMIN_TOKEN`，cookie 30 天）。**正式站不要设置 ADMIN_TOKEN。**
- 在线写文章的 Sveltia CMS 自己还需要一个 GitHub 凭据才能提交，见 7.1（CMS 里的「Sign in with GitHub」，由本站 Worker 提供）。

### 6.4 切换域名（上线）

分支与资源（2026-12 起）：

| | 用途 |
|---|---|
| `main`（默认分支） | 线上站点的唯一来源：push 即部署到 Worker `kirikira-moe-preview`（名字是历史遗留，别改，改名会部署出一个新的空 Worker），数据库 D1 `kirikira-preview`（全部评论都在这里） |
| `legacy` | 旧 Django 站的代码，只读备份 |
| `migration-preview` | 迁移期间用的分支，已并入 `main`，不再部署；确认无用后可删 |

`*.workers.dev` 地址要保留：每次发布先在新版本自己的 workers.dev 预览地址上冒烟，再切流量。它们对爬虫返回 `Disallow: /`（`src/worker.ts` 按域名决定 `robots.txt`），不会和正式域名抢搜索结果；`kirikira.moe` 上则是正常的 `public/robots.txt`。

按顺序做：

1. **冻结旧站评论**：旧站停掉评论提交（或直接把旧站设为只读），然后导出最新的 `db.sqlite3`。
2. **补导旧站新增的评论**（只导新的。不要整份重导：整份 `comments.sql` 会把在新站后台删掉的垃圾评论重新插回来）：
   ```sh
   npx wrangler d1 execute kirikira-preview --remote --command "SELECT MAX(legacy_id) AS n FROM comments"
   # 用上面查到的数 N；其它输出都写到 data/tmp，不会动仓库里的文章和 _redirects
   node scripts/migrate/export.ts --db data/db.sqlite3 --comments-after N \
     --out data/tmp/posts --redirects data/tmp/_redirects --urls data/tmp/urls.txt \
     --report data/tmp/report.md --comments-sql data/comments-new.sql
   npx wrangler d1 execute kirikira-preview --remote --file data/comments-new.sql
   ```
   导入时已按规则判过一遍垃圾（明显的以隐藏状态进库）。`data/` 下的文件含评论者邮箱，不要提交、不要外传，用完删掉。
3. **绑域名**：确认 `kirikira.moe` 的 DNS 在 Cloudflare。Worker `kirikira-moe-preview` → Settings → Domains & Routes → Add → Custom Domain → `kirikira.moe`。它只替换 `kirikira.moe` 本身的 A/AAAA 记录；MX、`notify.kirikira.moe`（回复邮件发件域）、媒体子域等其它记录不受影响，绑之前截图 DNS 列表，绑完对比一遍。旧服务器先别关（保留 1–2 周便于回退）。
   - 如果在用 `www.kirikira.moe`：给它加一条 Redirect Rule 跳到 `https://kirikira.moe`（保留路径）。
   - 检查 `kirikira.moe` 这个 zone 里旧站时代留下的 Page Rules / Redirect Rules / 缓存规则，别让它们拦在 Worker 前面。
4. **后台登录**：Zero Trust 里现有的 Access 应用（预览站那个）再加两个目标 `kirikira.moe/admine` 和 `kirikira.moe/admine/*`。同一个应用 AUD 不变，`wrangler.jsonc` 不用改。确认已删除 `ADMIN_TOKEN` 密钥。
5. **发布验证指向正式域名**：GitHub 仓库 Variables 加 `SITE_URL=https://kirikira.moe`。**一定在第 3 步之后**：在域名还指向旧站时设置，发布后的验证会去测旧站、判定失败并自动回滚。
6. **验证**：
   ```sh
   npm run smoke -- https://kirikira.moe
   npm run check-urls -- https://kirikira.moe      # 旧链接（/post/<id>/、/category/<id>/、/rss/ 等）都能打开或 301
   curl -s https://kirikira.moe/robots.txt          # 正常规则 + Sitemap
   curl -s https://kirikira-moe-preview.kiri-so.workers.dev/robots.txt   # Disallow: /
   ```
   再手动：`/admine/` 用 GitHub 登录；发一条测试评论并回复它，确认两封通知邮件；手机上翻一个图集；电脑上悬停相册。
7. **搜索引擎**：在 Google Search Console / Bing 提交 `https://kirikira.moe/sitemap-index.xml`。

注意：上线后 `main` 的每次提交（包括 CMS 保存）几分钟内就会出现在正式站上；发布失败时线上保持上一个版本，并开 `deploy-failed` issue。目前没有站外的可用性监控（watchdog 已移除），需要的话可以加回 `.github/workflows/watchdog.yml`（定时任务只从默认分支 `main` 运行）。

### 6.5 旧 Service Worker

旧站在 `/sw.js` 注册过缓存首页的 Service Worker。新站的 `public/sw.js` 是「自毁」版本：老访客的浏览器下次检查更新时会清空缓存、注销自己并刷新页面；
页面里也会主动注销残留的 SW。**不要删除 `public/sw.js`**，至少保留一年。

## 7. CMS（在线写文章）与媒体存储

### 7.1 登录 CMS（「Sign in with GitHub」）

后台有两道门，各管各的：
- **Cloudflare Access**（6.3）：谁能打开 `/admine`。登录方式只有 GitHub 且开了 Instant Auth，所以看不到 Cloudflare 的登录页，会直接跳到 GitHub。评论管理、过滤规则只需要这一道。
- **CMS 的 GitHub 凭据**：Sveltia CMS 在浏览器里直接通过 GitHub API 提交文章，所以它自己需要一个能写本仓库的 GitHub 令牌；Access 的登录不会把这样的令牌交给网页。CMS 里点「Sign in with GitHub」，由本站 Worker 的 `/admine/api/github/`（`src/lib/github-oauth.ts`，也在 Access 后面）完成授权，令牌保存在这台浏览器里，下次打开不用再点。

一次性设置（用 **GitHub App**，令牌只能碰这一个仓库）：

1. GitHub → Settings → Developer settings → **GitHub Apps** → New GitHub App：
   - GitHub App name：随意（如 `kirikira-moe-cms`）；Homepage URL：`https://kirikira.moe`
   - Callback URL：`https://kirikira.moe/admine/api/github/callback`
   - 勾选 **Expire user authorization tokens**（令牌 8 小时过期，CMS 会自动用 refresh token 续期；不勾也能用，令牌就不过期）
   - 不勾 "Request user authorization (OAuth) during installation"；Webhook：取消 Active
   - Repository permissions：**Contents: Read and write**、**Metadata: Read-only**（必选），其它都 No access
   - Where can this GitHub App be installed：Only on this account
2. 创建后：记下 **Client ID**，点 Generate a new client secret 得到 **Client secret**。
3. 左侧 Install App → 安装到自己的账号 → **Only select repositories** → 只选 `KiriKira/Kirikira.moe`。
4. 把两个值存成 Worker 密钥（不进仓库）：
   ```sh
   npx wrangler secret put GITHUB_CLIENT_ID --name kirikira-moe-preview
   npx wrangler secret put GITHUB_CLIENT_SECRET --name kirikira-moe-preview
   ```
5. 打开 `https://kirikira.moe/admine/` → 点「Sign in with GitHub」→ 第一次会让你授权这个 App → 回到 CMS。之前粘贴过的令牌可以在 GitHub 里撤销。

日常：
1. CMS 左下角的浮动条可以直接跳到「评论管理」「过滤规则」。
2. 新建文章时填英文 slug（成为 `/post/<slug>/`，保存后锁定不可改）；保存即提交到 `main`，GitHub Actions 约 2–3 分钟后上线（Actions 页面可看进度）。
3. 草稿：勾选「草稿」，线上不会显示，`npm run dev` 里能看到。

### 7.2 R2 媒体桶（图片/视频）

视频/音频放 R2，不进 git（图片走 s.ee，见 7.5；Workers 静态资源单文件上限 25 MiB，仓库也会越来越大）。R2 免费额度：10 GB 存储，出站流量免费。

1. Cloudflare → R2 → Create bucket：`kirikira-media`。
2. 桶 → Settings → Custom Domains → 添加 `media.kirikira.moe`（自动建 DNS 记录并公开读取）。
3. 桶 → Settings → CORS Policy：
   ```json
   [{ "AllowedOrigins": ["https://kirikira.moe"], "AllowedMethods": ["GET", "PUT", "DELETE", "HEAD"],
      "AllowedHeaders": ["*"], "ExposeHeaders": ["ETag"], "MaxAgeSeconds": 3000 }]
   ```
4. R2 → Manage API Tokens → Create：权限 **Object Read & Write**，只限 `kirikira-media` 桶。
5. 把 **Access Key ID** 和 **Account ID** 填进 `public/admine/config.yml` 的 `media_libraries.cloudflare_r2`（替换 `REPLACE_WITH_…`）并提交。
   **Secret Access Key 不要写进任何文件**：第一次在 CMS 里用 R2 上传时它会提示输入，只存在你的浏览器里。

（可选）迁移脚本默认把旧文章的图片放进 `public/uploads/legacy/`（进 git，约几十张，问题不大）。想统一放 R2：
`npx wrangler r2 object put kirikira-media/legacy/<文件名> --file public/uploads/legacy/<文件名> --remote` 逐个上传后，把文章里的 `/uploads/legacy/` 替换成 `https://media.kirikira.moe/legacy/`。

### 7.3 AI 反垃圾（Workers AI · Clef-flash）

`wrangler.jsonc` 里已绑定 `AI`，部署后自动生效，免费额度足够（每条评论约 1–2 Neuron，免费 10,000 Neuron/天）：

- 新评论：通过隐形计算验证、蜜罐、时间检查后，交给 Clef-flash 判断，结果和规则分数叠加（见 README「评论反垃圾」）。
- 旧评论：迁移脚本导入时已按规则判过一遍（报告里的「imported as spam」）。之后打开 `/admine/comments`，点「重新检查全部公开评论」，会用规则 + AI 分批重判全部公开评论，判为垃圾的移到「垃圾」列表，可以随时恢复；AI 不可用时自动只按规则判。改过规则后可以再跑。
- 验证提示词：`CLOUDFLARE_ACCOUNT_ID=… CLOUDFLARE_API_TOKEN=…（Workers AI 权限） node scripts/eval/eval-spam.ts --compare`，对 `scripts/eval/spam-samples.json` 打分并对比旧的多题提示词；结果里「hides N genuine」必须是 0 才合并。被判错的真实评论（去掉邮箱）加进样本再跑。
- 关闭：把 `vars.AI_SPAM_CHECK` 改成 `"off"`。
- 本地开发（`npm run dev` / `wrangler dev --local`）没有 AI，只按规则判。

### 7.4 回复邮件通知（可选，默认关闭）

有人回复某条评论时，给那条评论的作者发邮件（他留了邮箱、没取消勾选「有人回复我时发邮件通知」、没退订）。没配置时整个功能关闭，评论框里也不显示那个勾选项；表结构（migration 0003）随部署自动建好，不影响任何现有功能。

为什么不用 Cloudflare 自己的发信：Cloudflare Email Service 给**任意地址**发信需要 Workers Paid（$5/月，含 3,000 封）；免费计划只能发给你自己账户里验证过的地址，通知不了读者。所以默认用 **Resend 免费计划**（3,000 封/月、100 封/天，个人博客的回复量远远够）。

1. 注册 https://resend.com ，Domains → Add Domain，建议用子域名 `notify.kirikira.moe`（不影响根域名的邮件信誉和 Email Routing 的 MX 记录）。它会给出几条 DNS 记录（DKIM、SPF、MX），选「Sign in to Cloudflare」自动添加，或手动加到 Cloudflare DNS（**关闭橙色云朵代理**）。等状态变成 Verified。
2. API Keys → Create，权限选 **Sending access**、只限这个域名。然后：
   ```sh
   npx wrangler secret put RESEND_API_KEY      # 粘贴 re_... ；只存在 Cloudflare，不进仓库
   ```
3. 在 `wrangler.jsonc` 的 `vars` 里填发件人并提交（GitHub Actions 自动部署）：
   ```jsonc
   "MAIL_FROM": "Kiri 的博客 <noreply@notify.kirikira.moe>"
   ```
4. 验证：在任意文章下用自己的另一个邮箱留言，再回复它，1 分钟内应收到邮件；点邮件底部「不想再收到回复通知」应能退订。发送记录在 D1 的 `notifications` 表（只存邮箱的 HMAC，不存地址；失败的有错误信息）：
   ```sh
   npx wrangler d1 execute kirikira --remote --command "SELECT comment_id, status, error, created_at FROM notifications ORDER BY id DESC LIMIT 20"
   ```

规则：只通知已公开的回复（被判垃圾的不发；在后台把 7 天内的误判回复恢复为公开时会补发）；自己回复自己不发；同一个收件人每天最多 5 封，全站每天最多 `MAIL_DAILY_LIMIT`（默认 90，低于 Resend 免费的 100）；邮件里回复内容是纯文本，只链接到本站的评论；每封都带一键退订（`List-Unsubscribe`）。旧站导入的评论同样会收到通知（有邮箱的话），可随时退订。

**每条新评论都通知你（站长）**：再设一个 secret 就开启（和上面共用发信配置）：
```sh
npx wrangler secret put ADMIN_EMAIL      # 你的邮箱；用 secret 是为了不把地址写进公开仓库
```
每条评论（公开的，或被判为垃圾隐藏的）都会发一封：标题是「【新评论】」或「【已拦截】」+ 文章名 + 昵称，正文有状态、判定原因、AI 判断、作者昵称/邮箱/网址、评论原文、「查看评论」和「后台处理」链接；评论者留了邮箱的话，直接回复这封邮件就是回复给他。不发的情况：没通过隐形计算验证/蜜罐/时间检查的机器人（不是真浏览器，可能一天上百条，在后台看）、你自己的评论（邮箱和 `ADMIN_EMAIL` 相同）；每天最多 `ADMIN_EMAIL_DAILY_LIMIT`（默认 30）封，把 Resend 免费额度的大头留给读者的回复通知。关闭：`npx wrangler secret delete ADMIN_EMAIL`。

以后升级到 Workers Paid 想改用 Cloudflare 发信：在 Cloudflare 后台为域名开通 Email Service，`wrangler.jsonc` 加 `"send_email": [{ "name": "EMAIL" }]`，删掉 `RESEND_API_KEY` 这个 secret 即可（两者都有时优先用 Resend）。
关闭：把 `MAIL_FROM` 改回空字符串。

### 7.5 图片上传到 s.ee

在编辑器正文里粘贴、拖放的图片，以及左下角「🖼 图片」按钮选的图片，会在浏览器里转成 WebP（最长边 2400px，同时去掉照片里的 GPS 等 EXIF 信息；GIF、WebP、AVIF 原样上传），经 `/admine/api/upload` 传到 s.ee，再插入文章。

1. 登录 https://s.ee → Tools → API Token，生成一个 key。
2. 存成 Worker secret（不进仓库，也不会出现在网页里）：
   ```sh
   npx wrangler secret put SEE_API_KEY --name kirikira-moe-preview
   ```
   或者在 Cloudflare 后台：Workers → `kirikira-moe-preview` → Settings → Variables and Secrets → Add → 类型选 Secret。

- 免费账户额度（2026-12 用 API 查到的）：每月 1000 张、每天 200 张、总共 5 GB。随时可查：`curl -H "Authorization: <key>" https://s.ee/api/v1/usage`。
- 没设置 key、额度用完、登录过期时，编辑器右下角会显示原因，文章内容不受影响。临时要传图，可以用编辑器工具栏自带的图片按钮（存进仓库）。
- 在文章里删掉图片不会删除 s.ee 上的文件，要到 https://s.ee/user/files/ 手动删。
- 视频不走 s.ee，见 7.2。

## 8. 收尾

- 新站稳定运行 1–2 周后再下线旧服务器。
- 旧库 `db.sqlite3` 和 `data/` 离线备份到安全的地方，然后从工作目录删除。
- 旧仓库中的 `legacy/kirikira/settings.py` 曾提交过 Django `SECRET_KEY`；旧站下线后它就无用了，但不要在任何地方复用它。

## 事故处理（线上打不开 / 1101 / 大面积 500）

按顺序做，每步之后 `npm run smoke -- https://kirikira.moe`：

1. **确认范围**：`curl -sI https://kirikira.moe/robots.txt`。静态文件也 1101/500，说明 Worker 在启动阶段就挂了（和预览站那次一样），不是业务代码的问题。
2. **回滚到上一个好版本**（几秒生效，D1 数据不受影响）：
   ```sh
   npx wrangler deployments list --name kirikira-moe-preview                 # 找到上一个正常的版本 ID
   npx wrangler versions deploy <版本ID>@100 --yes --name kirikira-moe-preview
   ```
3. **回滚也不行 = Worker 实体本身坏了**（预览站那次的情况）：用同一份构建换一个新 Worker 名，再把域名挪过去。数据都在 D1 里，不会丢。
   ```sh
   # wrangler.jsonc 里把 "name" 临时改成 "kirikira-moe-b"（不要提交），然后：
   npm run build && node scripts/deploy.mjs --first --no-migrate
   npx wrangler secret put COMMENT_SECRET --name kirikira-moe-b      # 用密码管理器里的同一个值
   npm run smoke -- https://kirikira-moe-b.<子域>.workers.dev
   ```
   冒烟通过后：控制台 → 旧 Worker → Domains & Routes 移除 `kirikira.moe` → 新 Worker 添加 `kirikira.moe`（约 1 分钟生效），
   Access 应用不用改（它按域名路径保护），然后把仓库里的 name 正式改过去。
4. 事后：开一个 issue 记录原因和处理，以后发布照常走 `scripts/deploy.mjs`（push 到 `main`）。

**建议在上线前演练一次第 2 步**（在 workers.dev 地址上），确认自己能在 10 分钟内恢复。

### 1102（Worker exceeded resource limits）

免费计划每个请求只有 **10 ms CPU**（等数据库、等 AI 的时间不算）。超过就是 1102，通常只影响动态请求（评论接口、后台），文章页是静态文件不受影响；而且往往是**操作已经完成、跳转后的那一页超了**，先刷新确认数据。

- 看是哪条路由、用了多少：`npx wrangler tail <worker名> --format json`，找 `"outcome": "exceededCpu"` 和 `cpuTime`；或控制台 → Worker → Observability → Logs，按 outcome 筛选。
- 代码里已经做的（2026-11）：Worker 里不再渲染 Markdown（评论由浏览器渲染，后台显示原文）；后台页面用不含侧栏/横幅图的轻量布局（`src/layouts/Admin.astro`）；评论列表每页 25 条；提交评论时的检查合并成一次 D1 查询。本地实测后台评论页、评论接口、提交评论都回到了约 10 ms 以内。
- 以后新增动态页面时同样注意：不要在 Worker 里 import 大库（Markdown、图片处理、全部文章），不要逐条查询数据库。
- 如果日志里仍然频繁 exceededCpu：升级 Workers Paid（$5/月，每请求 CPU 上限 30 秒，顺带可以用 Cloudflare 自己发通知邮件），代码不用改。

## 出问题时

| 现象 | 处理 |
|---|---|
| verify 报 `has no file` | export 时文件已存在被跳过 → 加 `--force` 重跑 |
| verify 报评论数量不一致 | 检查报告里的 orphan comments；重跑 export |
| build 报 front matter 错误 | 按提示修对应 `.md` |
| 评论区一直「加载中」 | 看 Worker 日志：多半是 D1 未建表（6.1）或 `COMMENT_SECRET` 未设置 |
| 正常评论被判为垃圾 | 后台筛选「垃圾」→ 勾选 → 恢复公开；看「状态」列里命中的规则，必要时调整 `src/lib/comments/spam.ts` 的权重，或在「过滤规则」里加负权重的白名单规则 |
| 想回滚 | DNS 指回旧服务器即可（旧站没有动过）；评论在 D1 里不会丢 |
