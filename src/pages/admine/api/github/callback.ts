import type { APIRoute } from 'astro';
import { env } from '../../../../lib/env';
import { adminIdentity } from '../../../../lib/access';
import { callback } from '../../../../lib/github-oauth';

export const prerender = false;

/** GitHub -> here: exchange the code and hand the token to the CMS (src/lib/github-oauth.ts). */
export const GET: APIRoute = async ({ request }) => {
  if (!(await adminIdentity(request, env))) return new Response('Forbidden', { status: 403 });
  return callback(env, request);
};
