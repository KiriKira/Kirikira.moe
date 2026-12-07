import { handle } from '@astrojs/cloudflare/handler';
import { adminGate, isAdminPath } from './lib/access';

/** The site's ordinary 404 page, so a locked admin URL looks like any missing page. */
async function notFound(request: Request, env: Env): Promise<Response> {
  const page = await env.ASSETS.fetch(new URL('/404.html', request.url));
  return new Response(page.body, { status: 404, headers: { 'content-type': 'text/html; charset=utf-8' } });
}

/**
 * robots.txt by hostname: the real site (kirikira.moe) serves public/robots.txt; the
 * *.workers.dev addresses (kept for the gated deploys' pre-release checks) tell crawlers to
 * stay out, so they never compete with the real domain in search results.
 */
async function robots(request: Request, env: Env): Promise<Response> {
  if (new URL(request.url).hostname.endsWith('.workers.dev')) {
    return new Response('User-agent: *\nDisallow: /\n', {
      headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'public, max-age=3600', 'x-robots-tag': 'noindex' },
    });
  }
  return env.ASSETS.fetch(request);
}

export default {
  async fetch(request, env, ctx) {
    const { pathname } = new URL(request.url);
    if (pathname === '/robots.txt') return robots(request, env);
    if (!isAdminPath(pathname)) return handle(request, env, ctx);

    // Everything under /admine (CMS, comment admin, its API) shares this one check.
    const gate = await adminGate(request, env);
    if (!gate.allow) return gate.response ?? notFound(request, env);

    const res = await handle(request, env, ctx);
    const out = new Response(res.body, res);
    out.headers.set('x-robots-tag', 'noindex, nofollow');
    out.headers.set('cache-control', 'no-store');
    return out;
  },
} satisfies ExportedHandler<Env>;
