/**
 * Image uploads from the CMS editor to S.EE (the successor of SM.MS, where the old posts'
 * images live). The browser side is public/admine/image-upload.js; this side only adds the
 * API key, so the key never reaches the page.
 *
 * The browser sends the exact multipart body S.EE expects (one `file` part) and we pass the
 * stream through untouched: nothing is parsed or buffered here, which keeps big photos inside
 * the free plan's 10 ms of CPU per request.
 *
 * https://s.ee/docs/developers/smms-compatibility/
 */
const ENDPOINT = 'https://s.ee/api/v1/file/upload';
export const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;

export interface SeeEnv {
  /** Secret: S.EE API key (s.ee → Tools → API Token). */
  SEE_API_KEY?: string;
}

const fail = (status: number, error: string) => Response.json({ error }, { status, headers: { 'cache-control': 'no-store' } });

/** The direct image URL in S.EE's answer, or null. */
function imageUrl(body: unknown): string | null {
  const url = (body as { data?: { url?: unknown } } | null)?.data?.url;
  if (typeof url !== 'string') return null;
  const parsed = URL.parse(url);
  return parsed?.protocol === 'https:' ? parsed.href : null;
}

/** Forward one upload. Answers {url} or {error}, with the message meant for the editor. */
export async function uploadToSee(env: SeeEnv, request: Request, fetcher: typeof fetch = fetch): Promise<Response> {
  const key = env.SEE_API_KEY?.trim();
  if (!key) return fail(503, '还没有设置 s.ee 的 API key（Worker secret：SEE_API_KEY）');

  const type = request.headers.get('content-type') ?? '';
  if (!/^multipart\/form-data;\s*boundary=/i.test(type) || !request.body) return fail(400, '上传格式不对');
  const length = Number(request.headers.get('content-length'));
  if (!length) return fail(411, '缺少文件大小');
  if (length > MAX_UPLOAD_BYTES) return fail(413, `图片超过 ${MAX_UPLOAD_BYTES / 1024 / 1024} MB`);

  let res: Response;
  try {
    res = await fetcher(ENDPOINT, {
      method: 'POST',
      headers: { authorization: key, 'content-type': type, accept: 'application/json' },
      body: request.body,
      signal: AbortSignal.timeout(60_000),
    });
  } catch {
    return fail(502, '连不上 s.ee，稍后再试');
  }

  const body: unknown = await res.json().catch(() => null);
  const url = res.ok ? imageUrl(body) : null;
  if (url) return Response.json({ url }, { headers: { 'cache-control': 'no-store' } });

  const message = (body as { message?: unknown } | null)?.message;
  return fail(502, `s.ee 拒绝了上传：${typeof message === 'string' && message ? message.slice(0, 200) : `HTTP ${res.status}`}`);
}
