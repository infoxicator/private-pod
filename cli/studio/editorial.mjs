import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { root } from '../config.mjs';

export const hosts = ['Sophie', 'Claire', 'Mark'];
const speakerPattern = hosts.join('|');
const wordCount = (text) => text.match(/[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu)?.length ?? 0;

export function chapterTitle(value) {
  if (typeof value !== 'string') return '';
  return value.replace(/[\x00-\x1f\x7f]+/g, ' ').trim()
    .replace(/^\[?\d{1,2}:\d{2}(?::\d{2})?(?:\s*[-–—]\s*\d{1,2}:\d{2}(?::\d{2})?)?\]?\s*[:–—-]?\s*/, '')
    .replace(new RegExp(`\\s*(?:[(:–—-]\\s*)(?:${speakerPattern})(?:\\s*(?:,|&|and|\\+)\\s*(?:${speakerPattern}))*\\s*\\)?$`, 'i'), '')
    .trim().slice(0, 66);
}

export async function showVoice(listener) {
  return voiceGuide(await readFile(join(root, 'shows', 'daily', 'format.md'), 'utf8'), listener);
}

export function voiceGuide(source, listener) {
  const writingSection = source.split(/^## 4\..*$/m)[1]?.split(/^## 5\./m)[0]?.trim() ?? '';
  return [
    writingSection.replaceAll(/\bRuben\b/g, listener || 'the listener'),
    'Sophie is a warm, curious lead. Claire is sunny and instinctively practical. Mark is crisp, energetic and sceptical. Let those differences come through in how they respond to one another.',
    'Use the voice and pacing rules above with this episode’s own structure. Open with a cold open or a hook, then close with a proper sign-off. Have the host address the listener naturally when it fits.',
    'Choose the two or three things that matter most. Explain what happened and why it matters through a genuine exchange. Save secondary facts for the notes. Give each speaker turn its own line.',
  ].join('\n\n');
}

const cliches = /let['’]s (?:dive in|unpack this)|welcome back to another exciting episode|game[- ]changer|buckle up|without further ado|in today['’]s fast-paced world|double-edged sword/i;
const inlineSpeaker = new RegExp(`\\s+(?=(?:${speakerPattern})(?:\\s+\\[[^\\]]+\\])?:[ \\t]+)`, 'gi');
const lineSpeaker = /^([A-Za-z]+)(?:\s+\[([^\]]+)\])?:\s+(.+)$/;
const exactVersion = /\b(?:v?\d+\.\d+\.\d+(?:[-+][\w.]+)?|\d{4}-\d{2}-\d{2}|CVE-\d{4}-\d+)\b/i;
const codeDeclaration = /\b(?:const|let|var)\s+[a-z_$][\w$]*\s*=|\bfunction\s+[a-z_$][\w$]*\s*\(/i;
const rawSyntax = /\b(?:https?:\/\/|www\.|file:\/\/)|`|(?:^|\s)--[a-z][\w-]+\b|(?:^|\s)(?:\.\.?\/|~\/|\/)[a-z\d._-]+(?:\/[\w.-]+)+|\b(?:npm|pnpm|npx|pip|curl|sudo|git|mkdir|chmod|rm)\s+(?:install|run|exec|clone|checkout|push|commit|https?:|(?:--?|\.\/|\/))\b/i;
const sentenceSegmenter = new Intl.Segmenter('en-GB', { granularity: 'sentence' });
const sentencesOf = (body) => [...sentenceSegmenter.segment(body)].map(({ segment }) => segment.trim()).filter(Boolean);
const linesOf = (body) => typeof body === 'string' ? body.split(/\r?\n/).map((line) => line.trim()).filter(Boolean) : [];
const cueLimit = (count) => Math.max(2, Math.ceil(count / 3));

export function repairDialogue(draft) {
  if (!Array.isArray(draft?.segments)) return draft;
  return { ...draft, segments: draft.segments.map((segment, index) => {
    const lines = linesOf(segment?.dialogue).flatMap((line) => line.split(inlineSpeaker));
    const turns = lines.flatMap((line) => {
      const match = lineSpeaker.exec(line);
      if (!match) return [{ line }];
      const [, speaker, cue, body] = match;
      const sentences = sentencesOf(body);
      const chunks = [];
      let current = [];
      let words = 0;
      for (const sentence of sentences) {
        const count = wordCount(sentence);
        if (current.length && (current.length === 3 || words + count > 40)) {
          chunks.push(current.join(' '));
          current = [];
          words = 0;
        }
        current.push(sentence);
        words += count;
      }
      if (current.length) chunks.push(current.join(' '));
      return chunks.map((part, offset) => ({ speaker, cue: offset === 0 ? cue : undefined, body: part }));
    });
    const limit = cueLimit(turns.length);
    let cues = 0;
    return {
      ...segment,
      title: chapterTitle(segment?.title) || `Part ${index + 1}`,
      dialogue: turns.map(({ line, speaker, cue, body }) =>
        line ?? `${speaker}${cue && ++cues <= limit ? ` [${cue}]` : ''}: ${body}`).join('\n'),
    };
  }) };
}

export function validateDialogue(draft, cast) {
  const hard = [];
  const soft = [];
  const segments = draft?.segments;
  let spokenWords = 0;
  const failures = [];
  const add = (target, issue) => { if (!target.includes(issue)) target.push(issue); };
  if (!Array.isArray(segments) || !segments.length) {
    hard.push('The script needs spoken segments.');
    return { hard, soft, failures, issues: hard, spokenWords };
  }
  for (const [index, segment] of segments.entries()) {
    const blockers = [];
    const style = [];
    const turns = linesOf(segment?.dialogue);
    const speakers = new Set();
    let offTarget = 0, sentenceCount = 0, cues = 0, numeric = 0, lastSpeaker, handoffs = 0;
    for (const line of turns) {
      const match = lineSpeaker.exec(line);
      if (!match) { add(blockers, 'Use a named speaker at the start of each line.'); continue; }
      const [, speaker, cue, body] = match;
      if (!cast.includes(speaker)) add(blockers, 'Use only the approved hosts.');
      if (body.split(inlineSpeaker).length > 1) add(blockers, 'Put each speaker on their own line.');
      if (rawSyntax.test(body) || codeDeclaration.test(body)) add(blockers, 'Remove links, code and command syntax from spoken dialogue.');
      if (cue) cues++;
      speakers.add(speaker);
      if (lastSpeaker && speaker !== lastSpeaker) handoffs++;
      lastSpeaker = speaker;
      const sentences = sentencesOf(body).map(wordCount).filter(Boolean);
      const words = wordCount(body);
      if (!words) add(blockers, 'Give each speaker something to say.');
      spokenWords += words;
      sentenceCount += sentences.length;
      offTarget += sentences.filter((count) => count < 8 || count > 16).length;
      if (words > 48 || sentences.length > 3 || sentences.some((count) => count > 22)) {
        add(style, 'Use one to three short sentences per turn.');
      }
      numeric += body.match(/\b\d+(?:[.,]\d+)*\b/g)?.length ?? 0;
      if (exactVersion.test(body)) add(style, 'Keep exact versions and ISO dates in the notes.');
      if (cliches.test(body)) add(style, 'Remove stock podcast clichés.');
    }
    if (!turns.length) add(blockers, 'Add spoken dialogue.');
    if (!chapterTitle(segment?.title)) add(style, 'Add a short chapter title.');
    if (index > 0 && index < segments.length - 1 && cast.length > 1 && (turns.length < 4 || speakers.size < 2 || handoffs < 2)) {
      add(style, 'Give both hosts at least four turns between them.');
    }
    if (sentenceCount >= 5 && offTarget / sentenceCount > 0.45) add(style, 'Aim for eight to sixteen words per sentence.');
    if (numeric > Math.max(2, Math.ceil(turns.length / 3))) add(style, 'Focus on the key numbers and phrase them for speech.');
    if (cues > cueLimit(turns.length)) add(style, 'Use cues sparingly.');
    if (blockers.length || style.length) failures.push({ index, hard: blockers, soft: style });
    hard.push(...blockers.map((issue) => `Segment ${index + 1}: ${issue}`));
    soft.push(...style.map((issue) => `Segment ${index + 1}: ${issue}`));
  }
  return { hard, soft, failures, issues: [...hard, ...soft], spokenWords };
}

export function betterDialogue(candidate, baseline, targetWords) {
  if (candidate.hard.length !== baseline.hard.length) return candidate.hard.length < baseline.hard.length;
  if (candidate.soft.length !== baseline.soft.length) return candidate.soft.length < baseline.soft.length;
  return Math.abs(candidate.spokenWords - targetWords) < Math.abs(baseline.spokenWords - targetWords);
}

export function shortTakeaways(items, limit = 155) {
  if (!Array.isArray(items)) return [];
  return items.filter((item) => typeof item === 'string' && item.trim()).slice(0, 4).flatMap((item) => {
    const normalized = item.replace(/\s+/g, ' ').trim();
    if (normalized.length <= limit) return [normalized];
    const complete = sentencesOf(normalized)[0];
    if (complete && complete.length <= limit && /[.!?][”'"]?$/.test(complete)) return [complete];
    const bounded = normalized.slice(0, limit);
    const end = bounded.lastIndexOf(' ');
    return end > 0 ? [bounded.slice(0, end).replace(/[,;:–—-]+$/, '').trimEnd() + '…'] : [];
  });
}
