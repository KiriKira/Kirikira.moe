import type { APIRoute } from 'astro';
import { env } from '../../../../lib/env';
import { adminIdentity } from '../../../../lib/access';
import { authorize, refresh } from '../../../../lib/github-oauth';

export const prerender = false;

/** CMS "Sign in with GitHub" popup -> GitHub (src/lib/github-oauth.ts). */
export const GET: APIRoute = async ({ request, url }) => {
  if (!(await adminIdentity(request, env))) return new Response('Forbidden', { status: 403 });
  return authorize(env, url);
};

/** Token refresh for expiring GitHub App tokens. */
export const POST: APIRoute = async ({ request }) => {
  if (!(await adminIdentity(request, env))) return new Response('Forbidden', { status: 403 });
  return refresh(env, request);
};
