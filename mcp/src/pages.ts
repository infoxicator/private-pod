import type { ConsentDescription } from '@cloudflare/workers-oauth-provider';

// Client names come from whoever registered the client.
const escape = (value: string) => value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

const page = (title: string, body: string) => `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style>
  :root { color-scheme: light dark; }
  body { font: 16px/1.5 system-ui, sans-serif; max-width: 26rem; margin: 12vh auto; padding: 0 1.25rem; }
  h1 { font-size: 1.4rem; line-height: 1.25; }
  label, input { display: block; width: 100%; box-sizing: border-box; }
  input { font: inherit; padding: .6rem; margin: .35rem 0 1rem; }
  button { font: inherit; padding: .55rem 1.1rem; margin-right: .5rem; cursor: pointer; }
</style>
${body}
</html>`;

export function signInPage(details: ConsentDescription, handle: string): string {
  const name = escape(details.clientName);
  return page('Connect to Private Pod', `<h1>Let ${name} make podcasts for you?</h1>
<p>It will be able to save scripts, spend Gemini credit on audio, and publish to your private feed.</p>
<p>${details.clientDomain ? `Published by <strong>${escape(details.clientDomain)}</strong>.` : 'This app named itself, so check you started this.'}
Access goes to <strong>${escape(details.redirectHost)}</strong>${details.redirectIsLoopback ? ', an app on this computer' : ''}.</p>
<form method="post">
  <input type="hidden" name="handle" value="${escape(handle)}">
  <label for="key">Access key</label>
  <input id="key" name="key" type="password" autocomplete="current-password" autofocus>
  <button name="decision" value="approve">Connect</button>
  <button name="decision" value="deny">Cancel</button>
</form>`);
}

export const deniedPage = (message: string) => page('Not connected', `<h1>Not connected</h1><p>${escape(message)}</p>`);
