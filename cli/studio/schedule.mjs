import { readFile, mkdir, rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { root, stateDir } from '../config.mjs';
import { atomicWrite, run } from '../system.mjs';

const dayMs = 86_400_000;
const week = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
export const dayNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

export function scheduleFields({ days, time, zone }) {
  if (!Array.isArray(days) || !days.length || days.some((d) => !Number.isInteger(d) || d < 0 || d > 6)) {
    throw new Error('Choose at least one day.');
  }
  if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)) throw new Error('Choose a time of day.');
  try {
    zone = new Intl.DateTimeFormat('en-GB', { timeZone: zone || 'Europe/London' }).resolvedOptions().timeZone;
  } catch { throw new Error('Choose a valid time zone, such as Europe/London.'); }
  return { days: [...new Set(days)].sort(), time, zone };
}

export function scheduleWindow(routine, timestamp = Date.now()) {
  const formatter = new Intl.DateTimeFormat('en-GB', {
    timeZone: routine.zone, weekday: 'short', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  });
  const local = (value) => Object.fromEntries(formatter.formatToParts(value).map(({ type, value: part }) => [type, part]));
  const [hour, minute] = routine.time.split(':').map(Number);
  const base = local(timestamp);
  const today = Date.UTC(+base.year, +base.month - 1, +base.day);
  const slots = [];
  for (let day = -7; day <= 7; day++) {
    const date = today + day * dayMs;
    if (!routine.days.includes(new Date(date).getUTCDay())) continue;
    const wall = date + (hour * 60 + minute) * 60_000;
    const key = new Date(date).toISOString().slice(0, 10);
    const matching = [];
    for (const sampled of [wall - dayMs, wall, wall + dayMs]) {
      const p = local(sampled);
      const offset = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute) - sampled;
      matching.push(wall - offset);
    }
    const valid = matching.filter((value) => {
      const p = local(value);
      return week.includes(p.weekday) && key === `${p.year}-${p.month}-${p.day}` && `${p.hour}:${p.minute}` === routine.time;
    });
    // In a spring-forward gap, apply the pre-transition offset to keep the intended minute.
    slots.push({ key, timestamp: valid.length ? Math.min(...valid) : matching[0] });
  }
  return {
    previous: slots.findLast((slot) => slot.timestamp <= timestamp),
    next: slots.find((slot) => slot.timestamp > timestamp),
  };
}

export async function dailyWorkflow() {
  try {
    const yaml = await readFile(join(root, '.github', 'workflows', 'daily-podcast.yml'), 'utf8');
    const cron = [...yaml.matchAll(/^\s+- cron:\s*['"]([^'"]+)['"]/gm)].map(([, source]) => {
      const match = /^(\d+) (\d+) \* \* \*$/.exec(source);
      return match ? `${match[2].padStart(2, '0')}:${match[1].padStart(2, '0')} UTC` : source;
    });
    return cron.length ? { title: 'Daily show · GitHub Actions', cron } : null;
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

const label = 'com.infoxicator.private-pod.studio';
const xml = (s) => String(s).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&apos;');

export function schedulePlist({ node = process.execPath, cli = join(root, 'bin', 'pod.mjs'), directory = stateDir,
  searchPath = `${dirname(node)}:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin` } = {}) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${label}</string>
  <key>ProgramArguments</key><array>
    ${[node, cli, 'studio', '--run-due'].map((arg) => `<string>${xml(arg)}</string>`).join('\n    ')}
  </array>
  <key>EnvironmentVariables</key><dict>
    <key>PATH</key><string>${xml(searchPath)}</string>
    <key>POD_STATE_DIR</key><string>${xml(directory)}</string>
  </dict>
  <key>StartInterval</key><integer>60</integer>
  <key>RunAtLoad</key><true/>
</dict>
</plist>
`;
}

export async function manageSchedule(install) {
  if (process.platform !== 'darwin') throw new Error('The LaunchAgent is available on macOS. Use pod studio --run-due with your scheduler on other platforms.');
  const path = join(homedir(), 'Library', 'LaunchAgents', label + '.plist');
  const domain = 'gui/' + process.getuid();
  const target = domain + '/' + label;
  const unload = () => run('launchctl', ['bootout', target]).catch((error) => {
    if (!/no such process|could not find service|service not found/i.test(error.detail ?? '')) throw error;
  });
  await unload();
  if (install) {
    await mkdir(dirname(path), { recursive: true });
    await atomicWrite(path, schedulePlist());
    await run('launchctl', ['bootstrap', domain, path]);
  } else {
    await rm(path, { force: true });
  }
  console.log(install ? 'Studio schedule installed.' : 'Studio schedule uninstalled.');
}
