import { readdir, readFile, stat } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';

const numbered = /^(\d+)[-_](.+)\.txt$/i;
const speakerName = /^[\p{L}\p{N}]+(?:[ .'-][\p{L}\p{N}]+)*$/u;
const validRoles = new Set(['cold-open', 'hook', 'chapter', 'outro']);
const validTransitions = new Set(['sting', 'pause', 'none']);

export function parseCast(value) {
  const entries = value.split(',').map((assignment) => assignment.split('=').map((part) => part.trim()));
  if (entries.length > 2 || entries.some(([name, voice, ...rest]) =>
    !speakerName.test(name) || !voice || !/^[a-zA-Z0-9_-]+$/.test(voice) || rest.length)) {
    throw new Error('Use one or two speaker assignments, for example Sam=Charon,Marco=Puck.');
  }
  if (new Set(entries.map(([name]) => name.toLowerCase())).size !== entries.length) {
    throw new Error('Speaker names must be unique.');
  }
  return Object.fromEntries(entries);
}

export function parseSegment(source, path, defaults) {
  const filename = basename(path);
  const match = numbered.exec(filename);
  if (!match) throw new Error(`Expected a numbered chapter .txt file: ${filename}`);
  const lines = source.replace(/^\uFEFF/, '').split(/\r?\n/);
  const directives = {};
  let index = 0;
  for (; index < lines.length; index++) {
    const line = lines[index];
    if (!line.trim()) continue;
    const directive = /^\s*#\s*(chapter|speakers|style|role|transition)\s*:\s*(.*?)\s*$/i.exec(line);
    if (!directive) break;
    const [, name, value] = directive;
    const key = name.toLowerCase();
    if (!value || Object.hasOwn(directives, key)) throw new Error(`Invalid or duplicate # ${key} directive in ${filename}.`);
    directives[key] = value;
  }
  const role = (directives.role ?? 'chapter').toLowerCase();
  if (!validRoles.has(role)) {
    throw new Error(`Invalid # role "${directives.role}" in ${filename}. Use cold-open, hook, chapter, or outro.`);
  }
  const transition = directives.transition ? directives.transition.toLowerCase() : undefined;
  if (transition && !validTransitions.has(transition)) {
    throw new Error(`Invalid # transition "${directives.transition}" in ${filename}. Use sting, pause, or none.`);
  }
  const script = lines.slice(index).join('\n').trim();
  if (!script) throw new Error(`Chapter script is empty: ${filename}`);

  let cast = directives.speakers ? parseCast(directives.speakers) : defaults.cast;
  const voicePool = directives.speakers ? cast : { ...(defaults.voiceBook ?? {}), ...cast };
  const spokenBy = new Set();
  for (const line of script.split('\n')) {
    const cue = /^\s*([^:[\]]+?)(?:\s*\[[^\]]+\])?\s*:\s+/.exec(line);
    if (!cue || !speakerName.test(cue[1].trim())) continue;
    const name = cue[1].trim();
    if (Object.hasOwn(voicePool, name)) spokenBy.add(name);
    else if (cast && Object.keys(cast).length > 1) {
      throw new Error(`Uncast speaker "${name}" in ${filename}. Set # speakers: for this chapter.`);
    }
  }
  if (spokenBy.size > 2) {
    throw new Error(`Too many speakers (${[...spokenBy].join(', ')}) in ${filename}. Gemini TTS supports at most 2 speakers per segment file; split into separate segments.`);
  }
  if (spokenBy.size >= 1) {
    cast = Object.fromEntries([...spokenBy].map((name) => [name, voicePool[name]]));
  }
  if (!spokenBy.size && Object.keys(cast).length > 1) {
    const [name, voice] = Object.entries(cast)[0];
    cast = { [name]: voice };
  }
  const explicitChapter = directives.chapter;
  const hideChapter = explicitChapter?.toLowerCase() === 'none' || (!explicitChapter && (role === 'hook' || role === 'outro'));
  const title = hideChapter
    ? null
    : explicitChapter ?? match[2].replace(/[-_]+/g, ' ').replace(/^./u, (letter) => letter.toUpperCase());
  return {
    path,
    number: Number(match[1]),
    title,
    role,
    transition,
    cast,
    style: directives.style ?? defaults.style,
    script,
  };
}

export async function loadSegments(paths, defaults) {
  const entries = await Promise.all(paths.map(async (input) => {
    const path = resolve(input);
    if (!(await stat(path)).isDirectory()) return [path];
    const files = await readdir(path, { withFileTypes: true });
    return files.filter((file) => file.isFile() && numbered.test(file.name)).map((file) => join(path, file.name));
  }));
  const chapters = await Promise.all([...new Set(entries.flat())].map(async (path) =>
    parseSegment(await readFile(path, 'utf8'), path, defaults),
  ));
  chapters.sort((a, b) => a.number - b.number);
  if (!chapters.length) throw new Error('No numbered chapter scripts found.');
  if (chapters.some((chapter, index) => index > 0 && chapter.number === chapters[index - 1].number)) {
    throw new Error('Chapter numbers must be unique.');
  }
  return chapters;
}
