import { join } from 'node:path';
import { McpServer } from '@modelcontextprotocol/server';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { z } from 'zod';
import { stateDir } from '../config.mjs';
import { redact } from '../system.mjs';
import { formatGuide, formats } from './formats.mjs';
import { makeScripts } from './scripts.mjs';

const id = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,99}$/);
const hostName = z.string().regex(/^[A-Za-z]{1,40}$/, 'Use a single name with letters only.');
const segment = z.object({
  title: z.string().min(1).max(66).describe('Short chapter title shown in podcast apps.'),
  dialogue: z.string().min(1).max(12000).describe('One turn per line, as `Name [cue]: words`. At most two hosts.'),
  role: z.enum(['cold-open', 'hook', 'chapter', 'outro']).optional()
    .describe('Controls the music. Defaults to hook for the first segment, outro for the last and chapter between.'),
  transition: z.enum(['sting', 'pause', 'none']).optional().describe('What plays after this chapter. Defaults to a short music sting.'),
});
const variation = z.object({
  name: id.describe('For example "original", "calm" or "mark-hosts".'),
  hosts: z.record(hostName, z.object({ name: hostName.optional(), voice: z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/).optional() })).optional()
    .describe('Recast hosts, keyed by the name in the script.'),
  style: z.string().min(1).max(1200).optional().describe('Delivery direction. Replaces the show’s default.'),
  music: z.boolean().optional().describe('Default true.'),
});

export function podServer({ config, scripts, mock }) {
  const server = new McpServer({ name: 'private-pod', version: '1.0.0' }, {
    instructions: 'Make podcast episodes for a private feed. You write the script and this server voices, mixes and publishes it. ' +
      'Call get_format_guide, then save_script, then render_variations with one or more variations, then check_variations until they are ready. ' +
      'Voicing costs money, so render only what was asked for. Publish only when the user asked for the episode to go on their feed.' +
      (mock ? ' This is mock mode: audio is test tones and nothing is published.' : ''),
  });
  const tool = (name, description, inputSchema, annotations, run) =>
    server.registerTool(name, { description, inputSchema: z.object(inputSchema), annotations }, async (input, context) => {
      try {
        return { content: [{ type: 'text', text: JSON.stringify(await run(input, context), null, 1) }] };
      } catch (error) {
        return { isError: true, content: [{ type: 'text', text: redact(error.message) }] };
      }
    });

  tool('get_format_guide', 'Read this before writing a script. Returns the podcast formats (daily, deep-dive, travel-guide, follow-up, show-inspired, custom), hosts, writing rules and the variation options.',
    { format: z.enum(Object.keys(formats)).optional().describe('Leave out to see every format.') },
    { readOnlyHint: true, openWorldHint: false }, ({ format }) => formatGuide(config, format));

  tool('save_script', 'Save a podcast script you have written, or replace a saved one by passing script_id. Checks that it can be voiced and returns style suggestions, length and cost. Free.',
    {
      script_id: id.optional().describe('Only to replace a saved script. Existing audio is kept.'),
      format: z.enum(Object.keys(formats)),
      title: z.string().min(1).max(180),
      summary: z.string().min(1).max(700).describe('One or two sentences for the podcast app.'),
      notes: z.string().max(20000).optional().describe('Markdown show notes with takeaways and source links.'),
      segments: z.array(segment).min(1).max(12),
    },
    { readOnlyHint: false, destructiveHint: false, openWorldHint: false }, (input) => scripts.save(input));

  tool('render_variations', 'Turn a saved script into one or more audio versions with different hosts, voices, delivery or music. Runs in the background and costs a few cents a minute. Unchanged segments reuse saved voices, and repeating a finished variation is free.',
    { script_id: id, variations: z.array(variation).min(1).max(6).default([{ name: 'original' }]) },
    { readOnlyHint: false, destructiveHint: false, openWorldHint: true }, async ({ script_id: script, variations }) => ({
      script_id: script, variations: await scripts.render(script, variations),
    }));

  tool('check_variations', 'See render progress. Returns the audio file path, length, chapters and cost of each ready variation.',
    { script_id: id, names: z.array(id).max(20).optional(), wait_seconds: z.number().int().min(0).max(45).default(0).describe('Wait up to this long for renders to finish.') },
    { readOnlyHint: true, openWorldHint: false }, async ({ script_id: script, names, wait_seconds: wait }, context) => ({
      script_id: script, variations: await scripts.check(script, names, wait, context?.mcpReq?.signal),
    }));

  tool('list_library', 'List saved scripts with their variations, and episodes already on the private feed.',
    { limit: z.number().int().min(1).max(100).default(20) },
    { readOnlyHint: true, openWorldHint: true }, ({ limit }) => scripts.list(limit));

  tool('get_episode', 'Read a saved script, or the notes and chapters of a published episode. Use it for follow-ups and edits.',
    { id: id.describe('A script_id or a published slug.') },
    { readOnlyHint: true, openWorldHint: true }, ({ id: wanted }) => scripts.get(wanted));

  tool('publish_episode', 'Add a ready variation to the user’s live podcast feed. It appears in their podcast app. Use only when the user asked for it to be published.',
    {
      script_id: id, variation: id,
      title: z.string().min(1).max(180).optional().describe('Overrides the script title, for example to tell two variations apart.'),
      slug: id.optional().describe('Permanent id on the feed. Defaults to the title.'),
      replace: z.boolean().default(false).describe('Replace the audio of an episode that already has this slug.'),
    },
    { readOnlyHint: false, destructiveHint: true, openWorldHint: true }, (input) => scripts.publish(input));

  return server;
}

export async function runMcp(config, { mock = false } = {}) {
  const scripts = makeScripts({ dir: join(stateDir, 'mcp', mock ? 'mock' : 'live'), config, mock });
  // Stdout carries the protocol, so anything else must go to stderr.
  serveStdio(() => podServer({ config, scripts, mock }), { onerror: (error) => console.error(`pod mcp: ${redact(error.message)}`) });
  let closing;
  const stop = () => closing ??= scripts.close().finally(() => process.exit(0));
  process.stdin.once('end', stop).once('close', stop);
  process.once('SIGINT', stop).once('SIGTERM', stop);
}
