import { spawn } from 'node:child_process';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { dirname } from 'node:path';

export class CommandError extends Error {
  constructor(command, code, detail, stdout) {
    super(`${command} exited with ${code}.${detail ? '\n' + detail.trim() : ''}`);
    this.code = code;
    this.stdout = stdout;
    this.detail = detail;
  }
}

export function run(command, args, { input, cwd, env, signal, inherit = false } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd, env, signal, stdio: inherit ? 'inherit' : ['pipe', 'pipe', 'pipe'],
    });
    const stdout = [];
    const stderr = [];
    child.once('error', (error) => reject(
      error.code === 'ENOENT' ? new Error(`Required command is unavailable: ${command}`) : error,
    ));
    child.stdout?.on('data', (chunk) => stdout.push(chunk));
    child.stderr?.on('data', (chunk) => stderr.push(chunk));
    child.stdin?.on('error', (error) => {
      if (error.code !== 'EPIPE') reject(error);
    });
    child.stdin?.end(input);
    child.once('close', (code, signal) => {
      const output = Buffer.concat(stdout).toString();
      const detail = Buffer.concat(stderr).toString();
      if (code === 0) resolve({ stdout: output, stderr: detail });
      else reject(new CommandError(command, code ?? signal, detail, output));
    });
  });
}

export async function atomicWrite(path, data) {
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, data, { mode: 0o600, flag: 'wx' });
    await rename(temporary, path);
  } finally {
    await unlink(temporary).catch((error) => {
      if (error.code !== 'ENOENT') throw error;
    });
  }
}

export function json(value) {
  return JSON.stringify(value, null, 2) + '\n';
}

export async function readJson(path) {
  return JSON.parse(await readFile(path, 'utf8'));
}

export function redact(message) {
  let safe = String(message)
    .replace(/[a-f0-9]{64}/gi, '[redacted]')
    .replace(/\bcfat_[A-Za-z0-9_-]+/g, '[redacted]')
    .replace(/\bkody_at_[A-Za-z0-9_-]+/g, '[redacted]');
  for (const secret of [process.env.GEMINI_API_KEY, process.env.PODCAST_TOKEN, process.env.CLOUDFLARE_API_TOKEN, process.env.KODY_API_TOKEN]) {
    if (secret) safe = safe.replaceAll(secret, '[redacted]');
  }
  return safe;
}
