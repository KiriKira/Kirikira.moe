/**
 * "Sign in with GitHub" for the CMS (Sveltia CMS), served by this Worker under
 * /admine/api/github/ instead of Netlify or a separate sveltia-cms-auth Worker. It speaks the
 * same protocol as sveltia-cms-auth:
 *
 *  1. The CMS opens a popup on GET /admine/api/github/auth: we redirect to GitHub's authorize
 *     page with a random `state`, also kept in a short-lived HttpOnly cookie (CSRF check).
 *  2. GitHub sends the popup back to GET /admine/api/github/callback?code&state: we exchange
 *     the code for a token (client secret stays here) and return a tiny page that hands the
 *     token to the CMS window by postMessage: "authorizing:github" handshake first, then
 *     "authorization:github:success:{json}", sent only to a window of this same site.
 *  3. Expiring tokens (GitHub App setting): the CMS POSTs {grant_type: "refresh_token",
 *     refresh_token} to /admine/api/github/auth; we forward it to GitHub with the client
 *     secret and pass GitHub's JSON back.
 *
 * All of it sits behind Cloudflare Access (only the owner can start a sign-in) and the
 * Worker's admin gate. Use a GitHub App installed on this repository only, with
 * Contents: read & write: its tokens can't touch anything else (docs/MIGRATION_RUNBOOK.md 7.1).
 */

export const OAUTH_BASE = '/admine/api/github';
const STATE_COOKIE = 'gh_oauth_state';
const GITHUB = 'https://github.com';
/** Ignored by GitHub Apps (their permissions are set on the app); least privilege for OAuth Apps. */
const OAUTH_APP_SCOPE = 'public_repo,read:user';

export interface OAuthEnv {
  GITHUB_CLIENT_ID?: string;
  GITHUB_CLIENT_SECRET?: string;
}

type Fetch = typeof fetch;

const noStore = { 'cache-control': 'no-store' };

function client(env: OAuthEnv) {
  const id = env.GITHUB_CLIENT_ID?.trim();
  const secret = env.GITHUB_CLIENT_SECRET?.trim();
  return id && secret ? { id, secret } : null;
}

function readCookie(request: Request, name: string): string | null {
  for (const part of (request.headers.get('cookie') ?? '').split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return v.join('=');
  }
  return null;
}

function sameString(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

const stateCookie = (value: string, maxAge: number) =>
  `${STATE_COOKIE}=${value}; Path=${OAUTH_BASE}; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Lax`;

/**
 * The popup page that hands the result to the CMS window. JSON is embedded with "<" escaped
 * so nothing in it can close the script tag.
 */
export function popupPage(result: { token?: string; refreshToken?: string; error?: string; errorCode?: string }): Response {
  const ok = !!result.token;
  const content = ok
    ? { provider: 'github', token: result.token, ...(result.refreshToken ? { refreshToken: result.refreshToken } : {}) }
    : { provider: 'github', error: result.error ?? 'Sign-in failed', errorCode: result.errorCode ?? 'UNKNOWN' };
  const message = `authorization:github:${ok ? 'success' : 'error'}:${JSON.stringify(content)}`;
  const js = JSON.stringify(message).replace(/</g, '\\u003c');
  const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="robots" content="noindex"><title>GitHub 登录</title></head>
<body><p>${ok ? '登录成功，正在返回…' : '登录失败，可以关闭这个窗口重试。'}</p><script>
(() => {
  const handshake = 'authorizing:github';
  window.addEventListener('message', ({ data, origin, source }) => {
    // Only the CMS window of this very site gets the token.
    if (data !== handshake || origin !== location.origin || source !== window.opener) return;
    window.opener.postMessage(${js}, location.origin);
  });
  window.opener?.postMessage(handshake, location.origin);
})();
</script></body></html>`;
  return new Response(html, {
    status: ok ? 200 : 400,
    headers: { 'content-type': 'text/html; charset=utf-8', ...noStore, 'set-cookie': stateCookie('', 0) },
  });
}

/** Step 1: GET /auth -> GitHub's authorize page. */
export function authorize(env: OAuthEnv, requestUrl: URL): Response {
  const app = client(env);
  if (!app) return popupPage({ error: 'GITHUB_CLIENT_ID / GITHUB_CLIENT_SECRET are not set on the Worker.', errorCode: 'MISCONFIGURED_CLIENT' });
  if ((requestUrl.searchParams.get('provider') ?? 'github') !== 'github') {
    return popupPage({ error: 'Only GitHub is supported.', errorCode: 'UNSUPPORTED_BACKEND' });
  }
  const state = crypto.randomUUID().replaceAll('-', '');
  const target = new URL('/login/oauth/authorize', GITHUB);
  target.searchParams.set('client_id', app.id);
  target.searchParams.set('redirect_uri', new URL(`${OAUTH_BASE}/callback`, requestUrl).href);
  target.searchParams.set('scope', OAUTH_APP_SCOPE);
  target.searchParams.set('state', state);
  return new Response(null, { status: 302, headers: { location: target.href, ...noStore, 'set-cookie': stateCookie(state, 600) } });
}

/** Step 2: GET /callback?code&state -> exchange the code, hand the token to the CMS. */
export async function callback(env: OAuthEnv, request: Request, fetchImpl: Fetch = fetch): Promise<Response> {
  const app = client(env);
  if (!app) return popupPage({ error: 'GITHUB_CLIENT_ID / GITHUB_CLIENT_SECRET are not set on the Worker.', errorCode: 'MISCONFIGURED_CLIENT' });
  const url = new URL(request.url);
  const code = url.searchParams.get('code');
  const state = url.searchParams.get('state');
  const expected = readCookie(request, STATE_COOKIE);
  if (url.searchParams.get('error')) {
    return popupPage({ error: url.searchParams.get('error_description') ?? url.searchParams.get('error')!, errorCode: 'ACCESS_DENIED' });
  }
  if (!code || !state) return popupPage({ error: 'GitHub did not return a code.', errorCode: 'AUTH_CODE_REQUEST_FAILED' });
  if (!expected || !/^[0-9a-f]{32}$/.test(state) || !sameString(state, expected)) {
    return popupPage({ error: 'The sign-in expired or did not start here. Try again.', errorCode: 'CSRF_DETECTED' });
  }
  const result = await exchange(fetchImpl, { client_id: app.id, client_secret: app.secret, code });
  if (!result.ok) return popupPage({ error: result.error, errorCode: 'TOKEN_REQUEST_FAILED' });
  return popupPage({ token: result.body.access_token as string, refreshToken: result.body.refresh_token as string | undefined });
}

/** Step 3: POST /auth {grant_type: "refresh_token", refresh_token} -> GitHub's JSON. */
export async function refresh(env: OAuthEnv, request: Request, fetchImpl: Fetch = fetch): Promise<Response> {
  const app = client(env);
  if (!app) return Response.json({ error: 'misconfigured_client' }, { status: 500, headers: noStore });
  let params: { grant_type?: unknown; refresh_token?: unknown } | null = null;
  try {
    params = await request.json();
  } catch {
    /* handled below */
  }
  if (params?.grant_type !== 'refresh_token' || typeof params.refresh_token !== 'string' || !params.refresh_token) {
    return Response.json({ error: 'invalid_request' }, { status: 400, headers: noStore });
  }
  try {
    const res = await fetchImpl(new URL('/login/oauth/access_token', GITHUB), {
      method: 'POST',
      headers: { accept: 'application/json', 'content-type': 'application/json' },
      body: JSON.stringify({ grant_type: 'refresh_token', refresh_token: params.refresh_token, client_id: app.id, client_secret: app.secret }),
    });
    // GitHub reports a bad refresh token as 200 with an `error` field; the CMS handles that.
    return Response.json(await res.json(), { status: res.status, headers: noStore });
  } catch {
    return Response.json({ error: 'token_request_failed' }, { status: 502, headers: noStore });
  }
}

async function exchange(
  fetchImpl: Fetch,
  body: Record<string, string>,
): Promise<{ ok: true; body: Record<string, unknown> } | { ok: false; error: string }> {
  try {
    const res = await fetchImpl(new URL('/login/oauth/access_token', GITHUB), {
      method: 'POST',
      headers: { accept: 'application/json', 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    const json = (await res.json()) as Record<string, unknown>;
    if (typeof json.access_token === 'string' && json.access_token) return { ok: true, body: json };
    return { ok: false, error: String(json.error_description ?? json.error ?? `GitHub answered ${res.status}`) };
  } catch (err) {
    return { ok: false, error: `Could not reach GitHub: ${String(err)}` };
  }
}
