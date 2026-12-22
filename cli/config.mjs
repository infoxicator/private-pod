import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { join, resolve } from 'node:path';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { atomicWrite, json, readJson, run } from './system.mjs';

export const root = fileURLToPath(new URL('../', import.meta.url));
export const stateDir = resolve(process.env.POD_STATE_DIR ?? join(root, '.pod-state'));
const configFile = join(root, 'pod.config.json');
const tokenPattern = /^[a-f0-9]{64}$/;

export async function readConfig() {
  return readJson(configFile);
}

export async function writeConfig(config) {
  await atomicWrite(configFile, json(config));
}

export function origin(value, local = false) {
  let url;
  try { url = new URL(value); } catch { throw new Error('Set a valid podcast base URL.'); }
  const localhost = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if ((url.protocol !== 'https:' && !(local && localhost && url.protocol === 'http:')) ||
    url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('Use a podcast origin without credentials, path, query or fragment. HTTPS is required outside localhost.');
  }
  return url.origin;
}

export function baseUrl(config, local) {
  const value = local ? process.env.POD_LOCAL_BASE_URL ?? config.localBaseUrl : config.baseUrl;
  if (value.includes('YOUR-SUBDOMAIN')) throw new Error('Set the workers.dev origin with pod init --base-url or pod init --deploy.');
  return origin(value, local);
}

async function keychainValue(config, account) {
  if (process.platform !== 'darwin') return undefined;
  try {
    const { stdout } = await run('security', ['find-generic-password', '-s', config.keychainService, '-a', account, '-w']);
    return stdout.trim();
  } catch (error) {
    if (/could not be found|specified item.*not.*keychain/i.test(error.detail ?? '')) return undefined;
    throw new Error(`Could not read Keychain account "${account}". Unlock the login Keychain and retry.`);
  }
}

export async function feedToken(config, local) {
  const token = (local ? process.env.PODCAST_TOKEN : undefined)
    ?? await keychainValue(config, 'feed-token')
    ?? process.env.PODCAST_TOKEN;
  if (!token || !tokenPattern.test(token)) {
    throw new Error('No valid feed token. Run pod init, or set a 64-character hex PODCAST_TOKEN.');
  }
  return token;
}

export async function initToken(config, rotate) {
  const existing = await keychainValue(config, 'feed-token');
  if (!rotate && existing) return feedToken(config, false);
  if (process.platform !== 'darwin') throw new Error('pod init requires macOS Keychain.');
  if (!/^[a-zA-Z0-9._-]+$/.test(config.keychainService)) throw new Error('Invalid Keychain service name.');
  const token = randomBytes(32).toString('hex');
  try {
    // Interactive mode accepts its command on stdin, keeping the token off argv.
    await run('security', ['-i'], {
      input: `add-generic-password -U -s ${config.keychainService} -a feed-token -w ${token}\n`,
    });
    if (await keychainValue(config, 'feed-token') !== token) throw new Error('Readback failed.');
  } catch {
    throw new Error('Could not store the feed token in Keychain. Unlock the login Keychain and retry.');
  }
  return token;
}

export async function geminiKey(config) {
  return process.env.GEMINI_API_KEY || await keychainValue(config, 'gemini-api-key');
}

export async function cloudflareToken(config) {
  return process.env.CLOUDFLARE_API_TOKEN || await keychainValue(config, 'cloudflare-api-token');
}

export async function kodyToken(config) {
  return process.env.KODY_API_TOKEN || await keychainValue(config, 'kody-api-token');
}

export async function locked(mode, action) {
  const lock = join(stateDir, `${mode}.lock`);
  await mkdir(stateDir, { recursive: true, mode: 0o700 });
  try {
    await mkdir(lock, { mode: 0o700 });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    throw new Error(`Another ${mode} command may be running. If a previous process was interrupted, confirm it exited before removing ${lock}.`);
  }
  try {
    await writeFile(join(lock, 'pid'), String(process.pid), { mode: 0o600 });
    return await action();
  } finally {
    await rm(lock, { recursive: true, force: true });
  }
}
