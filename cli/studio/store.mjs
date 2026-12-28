import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { EventEmitter } from 'node:events';
import { atomicWrite, json } from '../system.mjs';

export const now = () => new Date().toISOString();
export const newChat = (id, title) => ({ id, title, messages: [] });

export async function openStore(dir) {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, 'studio.json');
  let data;
  try {
    data = JSON.parse(await readFile(file, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    data = {
      settings: { name: 'Foxi', appearance: 'system', collapsed: false, feedbackHidden: false, speed: 2, preferences: [] },
      chats: { main: newChat('main', 'Main chat') },
      jobs: {}, episodes: {}, series: {}, routines: {}, stars: {}, published: [],
      usage: {}, copyAvailable: false,
    };
  }
  const events = new EventEmitter();
  events.setMaxListeners(0);
  let queue = Promise.resolve();
  const change = (fn) => {
    const task = queue.then(async () => {
      const next = structuredClone(data);
      const result = fn(next);
      await atomicWrite(file, json(next));
      data = next;
      events.emit('changed');
      return result;
    });
    queue = task.catch(() => {});
    return task;
  };
  await change((state) => {
    for (const job of Object.values(state.jobs)) {
      if (job.status === 'running') {
        job.status = 'interrupted';
        job.error = 'Studio closed during this episode. Retry to continue from the saved stage.';
        const routine = state.routines[job.context?.routineId];
        if (routine?.last && routine.last.slug === job.slug) {
          routine.last.status = 'interrupted';
          routine.last.error = job.error;
        }
      }
    }
    for (const chat of Object.values(state.chats)) {
      for (const item of chat.messages) {
        if (item.kind === 'confirmation' && item.confirming) {
          item.confirming = false;
          item.dismissed = true;
          item.interrupted = true;
        }
      }
      if (chat.pending) {
        chat.pending = false;
        chat.error = 'Studio closed before the reply was ready. Retry to continue.';
      }
    }
  });
  return { get data() { return data; }, change, events };
}

export async function withStudioLock(dir, action, { skip = false } = {}) {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const path = join(dir, 'studio.pid');
  const claim = () => writeFile(path, String(process.pid), { mode: 0o600, flag: 'wx' });
  try {
    await claim();
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    const pid = Number(await readFile(path, 'utf8'));
    if (!Number.isSafeInteger(pid) || pid < 1) throw new Error('Studio is already starting. Try again shortly.');
    try {
      process.kill(pid, 0);
      if (skip) return;
      throw new Error('Studio is already running with this state directory.');
    } catch (probe) {
      if (probe.code !== 'ESRCH') throw probe;
    }
    // Serialize recovery so concurrent scheduler invocations cannot delete a fresh lock.
    const recovery = join(dir, 'studio.recovery');
    try { await mkdir(recovery); } catch (busy) {
      if (busy.code === 'EEXIST' && skip) return;
      throw busy;
    }
    try {
      if (Number(await readFile(path, 'utf8')) !== pid) throw new Error('Studio is already starting.');
      await rm(path);
      await claim();
    } finally {
      await rm(recovery, { recursive: true });
    }
  }
  try {
    return await action();
  } finally {
    await rm(path, { force: true });
  }
}
