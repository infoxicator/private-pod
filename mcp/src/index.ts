import { AuthorizationError, CimdFetchError, OAuthProvider } from '@cloudflare/workers-oauth-provider';
import { createMcpHandler } from '@modelcontextprotocol/server';
import { env as settings } from 'cloudflare:workers';
import config from '../../pod.config.json';
import showBible from '../../shows/daily/format.md';
import { isOwner, signAudio, verifyAudio } from './access.ts';
import { deniedPage, signInPage } from './pages.ts';
import type { Env } from './env.ts';
import { makeScripts } from './scripts.ts';
import { podServer } from './server.ts';
import { keys } from './storage.ts';

export { Mixer } from './mixer.ts';
export { RenderWorkflow } from './render.ts';

const origin = new URL((settings as unknown as Env).PUBLIC_URL).origin;
const resource = `${origin}/mcp`;
const scope = 'podcast';
const pageHeaders = { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' };

async function authorize(request: Request, env: Env): Promise<Response> {
  const oauth = env.OAUTH_PROVIDER;
  try {
    if (request.method === 'GET') {
      const wanted = await oauth.parseAuthRequest(request);
      const details = await oauth.describeConsent(wanted);
      const { handle, headers } = await oauth.beginConsent(wanted);
      for (const [name, value] of Object.entries(pageHeaders)) headers.set(name, value);
      return new Response(signInPage(details, handle), { headers });
    }
    const form = await request.formData();
    const handle = String(form.get('handle'));
    if (form.get('decision') !== 'approve') {
      const { headers } = await oauth.denyConsent(request, handle);
      return new Response(null, { status: 302, headers });
    }
    // Checked before the handle is used up, so a mistyped key can be corrected.
    if (!await isOwner(String(form.get('key') ?? '').trim(), env.MCP_ACCESS_KEY)) {
      return new Response(deniedPage('That access key is not right. Go back and try again.'), { status: 401, headers: pageHeaders });
    }
    const approved = await oauth.approveConsent(request, handle, { scope: [scope] });
    const { redirectTo } = await oauth.completeAuthorization({
      request: approved.request, userId: 'owner', metadata: {}, scope: [scope], props: {},
    });
    approved.headers.set('Location', redirectTo);
    return new Response(null, { status: 302, headers: approved.headers });
  } catch (error) {
    if (error instanceof AuthorizationError && error.redirectTo) return Response.redirect(error.redirectTo, 302);
    if (error instanceof AuthorizationError || error instanceof CimdFetchError) {
      return new Response(deniedPage('This sign-in link is not valid or has expired. Start again from your agent.'), { status: 400, headers: pageHeaders });
    }
    throw error;
  }
}

async function audio(request: Request, env: Env, url: URL): Promise<Response> {
  const file = await verifyAudio(url, env.MCP_ACCESS_KEY);
  const key = file && keys.audio(file.id, file.name);
  const ranged = request.method === 'GET' && request.headers.has('Range');
  const object = !key ? null : request.method === 'HEAD' ? await env.POD_BUCKET.head(key)
    : await env.POD_BUCKET.get(key, ranged ? { range: request.headers } : {}).catch(() => null);
  if (!object) return new Response('Not Found', { status: 404 });
  const headers = new Headers({
    'Content-Type': 'audio/mpeg', 'Accept-Ranges': 'bytes', 'Cache-Control': 'private, max-age=300',
    'X-Robots-Tag': 'noindex', 'X-Content-Type-Options': 'nosniff', ETag: object.httpEtag,
  });
  const { offset, length } = { offset: 0, length: object.size, ...(ranged ? object.range as { offset?: number; length?: number } : {}) };
  headers.set('Content-Length', String(length));
  if (ranged) headers.set('Content-Range', `bytes ${offset}-${offset + length - 1}/${object.size}`);
  return new Response('body' in object ? object.body as ReadableStream : null, { status: ranged ? 206 : 200, headers });
}

export default new OAuthProvider<Env>({
  apiRoute: '/mcp',
  apiHandler: {
    async fetch(request: Request, env: Env) {
      const scripts = makeScripts({
        bucket: env.POD_BUCKET, renders: env.RENDERS, config,
        audioUrl: (id, name) => signAudio(origin, env.MCP_ACCESS_KEY, id, name),
      });
      return createMcpHandler(() => podServer({ config, showBible, scripts, mock: env.MOCK_TTS === 'true' }), {
        onerror: (error) => console.error('mcp:', error.name),
      }).fetch(request);
    },
  },
  defaultHandler: {
    async fetch(request: Request, env: Env) {
      const url = new URL(request.url);
      if (url.pathname === '/authorize' && ['GET', 'POST'].includes(request.method)) return authorize(request, env);
      if (url.pathname.startsWith('/audio/') && ['GET', 'HEAD'].includes(request.method)) return audio(request, env, url);
      if (url.pathname === '/robots.txt') return new Response('User-agent: *\nDisallow: /\n');
      return new Response('Not Found', { status: 404 });
    },
  },
  authorizeEndpoint: '/authorize',
  tokenEndpoint: '/oauth/token',
  clientRegistrationEndpoint: '/oauth/register',
  clientIdMetadataDocumentEnabled: true,
  scopesSupported: [scope],
  requiredScopes: [scope],
  resourceMetadata: { resource },
  // Agents without a browser send the access key itself as a bearer token.
  resolveExternalToken: async ({ token, env }) =>
    await isOwner(token, (env as Env).MCP_ACCESS_KEY) ? { props: {}, audience: resource } : null,
});
