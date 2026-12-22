import { describe, expect, it, vi } from 'vitest';
import { MAX_UPLOAD_BYTES, uploadToSee } from '../src/lib/see-upload';

const env = { SEE_API_KEY: ' see-key \n' };
const type = 'multipart/form-data; boundary=xyz';
const req = (headers: Record<string, string> = {}) =>
  new Request('https://kirikira.moe/admine/api/upload', {
    method: 'POST',
    headers: { 'content-type': type, 'content-length': '7', cookie: 'CF_Authorization=jwt', ...headers },
    body: '--xyz--',
  });
const see = (body: unknown, status = 200) => vi.fn<typeof fetch>(async () => Response.json(body, { status }));
const error = async (res: Response) => ((await res.json()) as { error: string }).error;

describe('uploadToSee', () => {
  it('passes the body through with the key and answers the direct image URL', async () => {
    const fetcher = see({ code: 200, data: { url: 'https://i.see.you/2026/12/22/ab/cat.webp', page: 'https://s.ee/x' } });
    const res = await uploadToSee(env, req(), fetcher);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ url: 'https://i.see.you/2026/12/22/ab/cat.webp' });

    const [url, init] = fetcher.mock.calls[0];
    expect(url).toBe('https://s.ee/api/v1/file/upload');
    const headers = new Headers(init!.headers);
    expect(headers.get('authorization')).toBe('see-key');
    expect(headers.get('content-type')).toBe(type);
    expect(headers.get('cookie')).toBeNull(); // the admin login stays here
    expect(await new Response(init!.body).text()).toBe('--xyz--');
  });

  it('passes on why S.EE refused, never the key', async () => {
    const res = await uploadToSee(env, req(), see({ code: 400, message: 'Upload quota exceeded', data: '' }));
    expect(res.status).toBe(502);
    expect(await error(res)).toBe('s.ee 拒绝了上传：Upload quota exceeded');
    expect(await error(await uploadToSee(env, req(), see('oops', 500)))).toContain('HTTP 500');
  });

  it('only accepts an https image address', async () => {
    for (const url of ['javascript:alert(1)', 'http://i.see.you/a.webp', '', 5]) {
      expect((await uploadToSee(env, req(), see({ code: 200, data: { url } }))).status).toBe(502);
    }
  });

  it('refuses without a key, a multipart body or a sane size, before calling S.EE', async () => {
    const fetcher = see({});
    const status = async (e: object, r: Request) => (await uploadToSee(e, r, fetcher)).status;
    expect(await status({}, req())).toBe(503);
    expect(await status(env, req({ 'content-type': 'application/json' }))).toBe(400);
    expect(await status(env, req({ 'content-length': '' }))).toBe(411);
    expect(await status(env, req({ 'content-length': String(MAX_UPLOAD_BYTES + 1) }))).toBe(413);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('reports a network failure', async () => {
    const res = await uploadToSee(env, req(), vi.fn<typeof fetch>().mockRejectedValue(new Error('down')));
    expect(await error(res)).toContain('连不上 s.ee');
  });
});
