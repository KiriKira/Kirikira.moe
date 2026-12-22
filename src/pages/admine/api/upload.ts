import type { APIRoute } from 'astro';
import { env } from '../../../lib/env';
import { adminIdentity } from '../../../lib/access';
import { isSameOrigin } from '../../../lib/http';
import { uploadToSee } from '../../../lib/see-upload';

export const prerender = false;

/** Images pasted into the CMS editor -> S.EE (src/lib/see-upload.ts). */
export const POST: APIRoute = async ({ request }) => {
  if (!(await adminIdentity(request, env))) return new Response('Forbidden', { status: 403 });
  if (!isSameOrigin(request)) return new Response('Bad origin', { status: 403 });
  return uploadToSee(env, request);
};
