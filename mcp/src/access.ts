import { tokensMatch } from '../../worker/src/index.ts';

const encoder = new TextEncoder();
const week = 7 * 24 * 60 * 60;

const usable = (key: string | undefined): key is string => key !== undefined && key.length >= 32;

/** True only for the owner's key. A missing or short key locks everyone out. */
export async function isOwner(candidate: string, key: string | undefined): Promise<boolean> {
  return usable(key) && await tokensMatch(candidate, key);
}

async function signature(secret: string, path: string, expires: number): Promise<string> {
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const bytes = new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(`audio-link\n${path}\n${expires}`)));
  return [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** Links that play in any browser or app, for one file and one week. */
export async function signAudio(origin: string, secret: string, id: string, name: string, now = Date.now()): Promise<string> {
  const path = `/audio/${id}/${name}.mp3`;
  const expires = Math.floor(now / 1000) + week;
  return `${origin}${path}?expires=${expires}&signature=${await signature(secret, path, expires)}`;
}

export async function verifyAudio(url: URL, secret: string | undefined, now = Date.now()): Promise<{ id: string; name: string } | null> {
  const match = /^\/audio\/([a-z0-9][a-z0-9_-]{0,99})\/([a-z0-9][a-z0-9_-]{0,99})\.mp3$/.exec(url.pathname);
  const expires = Number(url.searchParams.get('expires'));
  if (!usable(secret) || !match || !Number.isSafeInteger(expires) || expires * 1000 <= now) return null;
  if (!await tokensMatch(url.searchParams.get('signature') ?? '', await signature(secret, url.pathname, expires))) return null;
  return { id: match[1], name: match[2] };
}
