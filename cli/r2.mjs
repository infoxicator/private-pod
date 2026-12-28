import { resolve, join } from 'node:path';
import { createHash } from 'node:crypto';
import { root, stateDir } from './config.mjs';
import { run } from './system.mjs';

export const persistence = resolve(process.env.POD_R2_PERSIST ?? join(root, 'worker', '.wrangler', 'state'));

export function cachePath(config, local) {
  if (!/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(config.bucket)) throw new Error('Invalid R2 bucket name in pod.config.json.');
  const namespace = local ? 'local-' + createHash('sha256').update(persistence).digest('hex').slice(0, 16) : 'remote';
  return join(stateDir, namespace, config.bucket, 'episodes.json');
}

export function wrangler(args, { logLevel = 'error', cfToken, ...options } = {}) {
  const env = {
    ...process.env, WRANGLER_SEND_METRICS: 'false', WRANGLER_LOG: logLevel, WRANGLER_LOG_SANITIZE: 'true',
  };
  if (cfToken && !env.CLOUDFLARE_API_TOKEN) env.CLOUDFLARE_API_TOKEN = cfToken;
  delete env.PODCAST_TOKEN;
  delete env.GEMINI_API_KEY;
  return run(join(root, 'node_modules', '.bin', 'wrangler'), ['--config', join(root, 'worker', 'wrangler.jsonc'),
    ...args], { cwd: root, env, ...options });
}

function missing(error) {
  return /The specified key does not exist\./i.test(error.detail ?? '');
}

export function createStorage(bucket, local, cfToken) {
  const scope = local ? ['--local', '--persist-to', persistence] : ['--remote'];
  const auth = local ? {} : { cfToken };
  const object = (command, key, args, options) =>
    wrangler(['r2', 'object', command, `${bucket}/${key}`, ...scope, ...args], { ...auth, ...options });
  return {
    async get(key) {
      try {
        return (await object('get', key, ['--pipe'])).stdout;
      } catch (error) {
        if (missing(error)) return null;
        throw error;
      }
    },
    async download(key, path) {
      try {
        await object('get', key, ['--file', resolve(path)]);
        return true;
      } catch (error) {
        if (missing(error)) return false;
        throw error;
      }
    },
    async put(key, data, type, file = false) {
      const args = file ? ['--file', resolve(data)] : ['--pipe'];
      await object('put', key, [...args, '--content-type', type, '--force'], file ? {} : { input: data });
    },
    async delete(key) {
      try {
        await object('delete', key, []);
      } catch (error) {
        if (!missing(error)) throw error;
      }
    },
  };
}

export async function provisionBucket(bucket, cfToken) {
  try {
    await wrangler(['r2', 'bucket', 'info', bucket], { cfToken });
  } catch (error) {
    if (!/does not exist|not found|\[code: 10006\]/i.test(error.detail ?? '')) throw error;
    await wrangler(['r2', 'bucket', 'create', bucket], { cfToken });
  }
}
