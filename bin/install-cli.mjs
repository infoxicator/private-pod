import { mkdir, readlink, symlink } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const executable = fileURLToPath(new URL('./pod.mjs', import.meta.url));
const link = join(homedir(), '.local', 'bin', 'pod');
await mkdir(dirname(link), { recursive: true });
try {
  await symlink(executable, link);
} catch (error) {
  if (error.code !== 'EEXIST') throw error;
  const target = await readlink(link).catch(() => '');
  if (resolve(dirname(link), target) !== executable) {
    console.error(`An existing command occupies ${link}.`);
    process.exit(1);
  }
}
console.log(`Installed ${link}. Put ~/.local/bin ahead of /usr/local/bin on PATH to use it as pod.`);
