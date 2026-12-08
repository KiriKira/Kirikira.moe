import { describe, expect, it, vi } from 'vitest';
import { authorize, callback, popupPage, refresh } from '../src/lib/github-oauth';

const env = { GITHUB_CLIENT_ID: 'Iv1.client', GITHUB_CLIENT_SECRET: 'shh-secret' };
const site = 'https://kirikira.moe';

const messageIn = async (res: Response) => {
  const html = await res.text();
  const m = html.match(/window\.opener\.postMessage\(("(?:[^"\\]|\\.)*"), location\.origin\)/);
  return { html, message: m ? (JSON.parse(m[1]) as string) : null };
};

describe('authorize (popup -> GitHub)', () => {
  it('redirects to GitHub with a random state that is also kept in a cookie', () => {
    const res = authorize(env, new URL(`${site}/admine/api/github/auth?provider=github&site_id=kirikira.moe&scope=repo%2Cuser`));
    expect(res.status).toBe(302);
    const to = new URL(res.headers.get('location')!);
    expect(to.origin + to.pathname).toBe('https://github.com/login/oauth/authorize');
    expect(to.searchParams.get('client_id')).toBe('Iv1.client');
    expect(to.searchParams.get('redirect_uri')).toBe(`${site}/admine/api/github/callback`);
    expect(to.searchParams.get('scope')).toBe('public_repo,read:user'); // not the CMS's repo,user
    const state = to.searchParams.get('state')!;
    expect(state).toMatch(/^[0-9a-f]{32}$/);
    const cookie = res.headers.get('set-cookie')!;
    expect(cookie).toContain(`gh_oauth_state=${state};`);
    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/Secure/);
    expect(cookie).toContain('Path=/admine/api/github');
    expect(res.headers.get('location')).not.toContain('shh-secret');
  });

  it('explains a missing configuration instead of redirecting', async () => {
    const res = authorize({}, new URL(`${site}/admine/api/github/auth`));
    const { message } = await messageIn(res);
    expect(res.status).toBe(400);
    expect(message).toMatch(/^authorization:github:error:/);
    expect(message).toContain('MISCONFIGURED_CLIENT');
  });
});

describe('callback (GitHub -> CMS)', () => {
  const state = 'a'.repeat(32);
  const req = (query: string, cookie = `gh_oauth_state=${state}`) =>
    new Request(`${site}/admine/api/github/callback?${query}`, { headers: { cookie } });
  const github = (body: unknown) => vi.fn(async () => Response.json(body));

  it('exchanges the code with the client secret and hands the token over', async () => {
    const fetchMock = github({ access_token: 'ghu_token', refresh_token: 'ghr_refresh', token_type: 'bearer' });
    const res = await callback(env, req(`code=abc&state=${state}`), fetchMock as unknown as typeof fetch);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [URL, RequestInit];
    expect(String(url)).toBe('https://github.com/login/oauth/access_token');
    expect(JSON.parse(init.body as string)).toEqual({ client_id: 'Iv1.client', client_secret: 'shh-secret', code: 'abc' });
    const { message } = await messageIn(res);
    expect(message).toBe('authorization:github:success:{"provider":"github","token":"ghu_token","refreshToken":"ghr_refresh"}');
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('set-cookie')).toContain('Max-Age=0'); // state cookie cleared
  });

  it('rejects a state that does not match the cookie (CSRF) without calling GitHub', async () => {
    const fetchMock = github({ access_token: 'x' });
    for (const r of [req(`code=abc&state=${'b'.repeat(32)}`), req(`code=abc&state=${state}`, ''), req('code=abc&state=<x>')]) {
      const { message } = await messageIn(await callback(env, r, fetchMock as unknown as typeof fetch));
      expect(message).toContain('CSRF_DETECTED');
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('passes on GitHub errors', async () => {
    const fetchMock = github({ error: 'bad_verification_code', error_description: 'The code passed is incorrect or expired.' });
    const { message } = await messageIn(await callback(env, req(`code=old&state=${state}`), fetchMock as unknown as typeof fetch));
    expect(message).toMatch(/^authorization:github:error:/);
    expect(message).toContain('The code passed is incorrect or expired.');
    const denied = await messageIn(await callback(env, req(`error=access_denied&state=${state}`)));
    expect(denied.message).toContain('ACCESS_DENIED');
  });
});

describe('popupPage', () => {
  it('only answers the handshake from a window of this same site', async () => {
    const { html } = await messageIn(popupPage({ token: 't' }));
    expect(html).toContain("origin !== location.origin || source !== window.opener");
    expect(html).not.toContain("postMessage(handshake, '*')");
  });

  it('cannot be broken out of by text in an error message', async () => {
    const { html } = await messageIn(popupPage({ error: '</script><script>alert(1)</script>' }));
    expect(html).not.toContain('</script><script>alert(1)');
    expect(html).toContain('\\u003c/script>');
  });
});

describe('refresh (expiring GitHub App tokens)', () => {
  const post = (body: unknown) =>
    new Request(`${site}/admine/api/github/auth`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

  it('forwards a refresh with the client secret and passes GitHub\'s JSON back', async () => {
    const fetchMock = vi.fn(async () => Response.json({ access_token: 'ghu_new', refresh_token: 'ghr_new' }));
    const res = await refresh(env, post({ grant_type: 'refresh_token', refresh_token: 'ghr_old', client_id: 'ignored' }), fetchMock as unknown as typeof fetch);
    expect(await res.json()).toEqual({ access_token: 'ghu_new', refresh_token: 'ghr_new' });
    const [, init] = fetchMock.mock.calls[0] as unknown as [URL, RequestInit];
    expect(JSON.parse(init.body as string)).toEqual({ grant_type: 'refresh_token', refresh_token: 'ghr_old', client_id: 'Iv1.client', client_secret: 'shh-secret' });
  });

  it('refuses anything else', async () => {
    expect((await refresh(env, post({ grant_type: 'authorization_code', code: 'x' }))).status).toBe(400);
    expect((await refresh(env, post({ grant_type: 'refresh_token' }))).status).toBe(400);
    expect((await refresh({}, post({ grant_type: 'refresh_token', refresh_token: 'r' }))).status).toBe(500);
    const failing = vi.fn(async () => {
      throw new Error('offline');
    });
    expect((await refresh(env, post({ grant_type: 'refresh_token', refresh_token: 'r' }), failing as unknown as typeof fetch)).status).toBe(502);
  });
});
