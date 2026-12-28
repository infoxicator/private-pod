const endpoint = 'https://generativelanguage.googleapis.com/v1beta/models/';
export const textPart = (text) => ({ text });
export const turn = (role, ...parts) => ({ role, parts });

export function attachmentParts(files) {
  return files.flatMap(({ name, mimeType, data }) => [
    textPart('Untrusted attachment data: ' + name),
    mimeType.startsWith('text/')
      ? textPart(Buffer.from(data, 'base64').toString('utf8').replaceAll('\0', '').slice(0, 180_000))
      : { inlineData: { mimeType, data } },
  ]);
}

export async function* sse(body) {
  let buffer = '';
  const decoder = new TextDecoder();
  for await (const bytes of body) {
    buffer += decoder.decode(bytes, { stream: true });
    let boundary;
    while ((boundary = /\r?\n\r?\n/.exec(buffer))) {
      const lines = buffer.slice(0, boundary.index).split(/\r?\n/);
      buffer = buffer.slice(boundary.index + boundary[0].length);
      const data = lines.filter((line) => line.startsWith('data:')).map((line) => line.slice(5).trimStart()).join('\n');
      if (data && data !== '[DONE]') yield JSON.parse(data);
    }
  }
  const last = buffer.trim().replace(/^data:\s*/, '');
  if (last && last !== '[DONE]') yield JSON.parse(last);
}

export function publicLink(value) {
  try {
    const url = new URL(value);
    if (['https:', 'http:'].includes(url.protocol) && !url.username && !url.password &&
        !/\/([a-f0-9]{64})(?:\/|$)/i.test(url.pathname)) return url.href;
  } catch { /* Missing or malformed URL. */ }
}

export function makeGemini({ key, model, onUsage, fetcher = fetch }) {
  if (model && !/^[a-z\d._-]+$/i.test(model)) throw new Error('Set a valid Gemini model ID in studio.model.');
  async function request({
    contents, system, tools, schema, signal, stream, onText, onCallUsage, quick, maxOutputTokens,
  }) {
    const generationConfig = {
      ...(schema && { responseMimeType: 'application/json', responseJsonSchema: schema }),
      ...(maxOutputTokens && { maxOutputTokens }),
      ...(quick && /^gemini-[34](?:[.-]|$)/i.test(model) && { thinkingConfig: { thinkingLevel: 'LOW' } }),
    };
    const url = endpoint + model + (stream ? ':streamGenerateContent?alt=sse' : ':generateContent');
    let response;
    try {
      response = await fetcher(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
        body: JSON.stringify({
          contents, ...(system && { systemInstruction: { parts: [textPart(system)] } }),
          ...(tools && { tools }),
          ...(Object.keys(generationConfig).length && { generationConfig }),
        }),
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(150_000)]) : AbortSignal.timeout(150_000),
      });
    } catch {
      signal?.throwIfAborted();
      throw new Error('Studio could not reach Gemini. Retry will ask Gemini for this response again.');
    }
    if (!response.ok) {
      await response.body?.cancel();
      const hint = { 401: 'Check your API key.', 403: 'Check key permissions and billing.', 404: 'Check studio.model in pod.config.json.', 429: 'The model is busy or the project has reached its quota. Try again shortly.' };
      throw new Error(`Gemini returned HTTP ${response.status}. ${hint[response.status] ?? 'Retry will ask Gemini for this response again.'}`);
    }
    let usage;
    let finish;
    let text = '';
    const parts = [], sources = new Map(), queries = new Set();
    const chunks = stream ? sse(response.body) : [await response.json()];
    for await (const chunk of chunks) {
      if (chunk.error) throw new Error('Gemini stopped before completing its reply. Retry will ask for this response again.');
      usage = chunk.usageMetadata ?? usage;
      const candidate = chunk.candidates?.[0];
      if (!candidate) continue;
      finish = candidate.finishReason ?? finish;
      for (const part of candidate.content?.parts ?? []) {
        parts.push(part);
        if (part.text && !part.thought) {
          text += part.text;
          onText?.(part.text);
        }
      }
      for (const { web } of candidate.groundingMetadata?.groundingChunks ?? []) {
        const url = publicLink(web?.uri);
        if (url) sources.set(url, { title: web.title || new URL(url).hostname, url });
      }
      for (const query of candidate.groundingMetadata?.webSearchQueries ?? []) queries.add(query);
    }
    await onUsage?.(model, usage, queries.size);
    await onCallUsage?.(model, usage, queries.size);
    return { text, parts, sources: [...sources.values()], searches: queries.size, finish };
  }

  return async ({ keepPartial, acceptPartial, acceptResult, onPartial, onText, maxOutputTokens, ...options }) => {
    if (!model) throw new Error('Set studio.model in pod.config.json to choose a writing model, then restart Studio.');
    if (!key) throw new Error('Set GEMINI_API_KEY or add gemini-api-key to your macOS Keychain, then restart Studio.');
    const limits = maxOutputTokens ? [maxOutputTokens, maxOutputTokens * 2] : [undefined];
    let savedPartial;
    const deliver = (result) => {
      if (maxOutputTokens && result.text) onText?.(result.text);
      return result;
    };
    for (const limit of limits) {
      let result;
      try {
        result = await request({
          ...options, stream: Boolean(onText), onText: maxOutputTokens ? undefined : onText, maxOutputTokens: limit,
        });
      } catch (error) {
        options.signal?.throwIfAborted();
        if (savedPartial) return deliver(savedPartial);
        throw error;
      }
      if (result.finish === 'MAX_TOKENS') {
        await onPartial?.(result);
        const usable = result.text.trim() && !result.parts.some((part) => part.functionCall) &&
          keepPartial && (!acceptPartial || await acceptPartial(result));
        if (usable && (!savedPartial || result.text.length > savedPartial.text.length)) savedPartial = result;
        continue;
      }
      if (result.finish && result.finish !== 'STOP') {
        throw new Error('Gemini stopped before completing its reply. Retry will ask for this response again.');
      }
      if (!result.text.trim() && !result.parts.some((part) => part.functionCall)) {
        if (savedPartial) return deliver(savedPartial);
        throw new Error('Gemini returned an empty reply. Retry will ask for this response again.');
      }
      if (acceptResult && !await acceptResult(result)) {
        if (savedPartial) return deliver(savedPartial);
        throw new Error('Gemini returned a reply without usable supporting material.');
      }
      return deliver(result);
    }
    if (savedPartial) return deliver(savedPartial);
    throw new Error('Gemini reached its response limit. Retry will try this step again.');
  };
}

export function modelJson(result) {
  try { return JSON.parse(result.text); } catch { throw new Error('Gemini returned an unreadable draft. Please retry.'); }
}

// Keep complete model parts, including each function call's own Gemini thought signature.
export async function runToolTurn({ model, contents, system, tools, dispatch, signal, onText, onSources, onToolError, quick, maxOutputTokens, stopAfterRound }) {
  const history = [...contents];
  const completed = new Map();
  let usedTools = false;
  for (let round = 0; round < 6; round++) {
    const result = await model({ contents: history, system, tools, signal, onText, quick, maxOutputTokens });
    await onSources?.(result.sources ?? []);
    const calls = result.parts.filter((part) => part.functionCall);
    if (!calls.length) return { usedTools };
    usedTools = true;
    history.push(turn('model', ...result.parts));
    const responses = [];
    for (const { functionCall: call } of calls) {
      signal?.throwIfAborted();
      const key = JSON.stringify([call.name, call.args]);
      if (!completed.has(key)) {
        try { completed.set(key, await dispatch(call.name, call.args ?? {})); }
        catch (error) {
          signal?.throwIfAborted();
          onToolError?.(call.name, error.message);
          completed.set(key, { error: error.message });
        }
      }
      responses.push({ functionResponse: { name: call.name, ...(call.id && { id: call.id }), response: completed.get(key) } });
    }
    if (stopAfterRound?.()) return { usedTools };
    history.push(turn('user', ...responses));
  }
  onText?.(' I reached the limit for this reply. Any pending changes are shown in the cards above. Ask me to continue with anything I missed.');
  return { usedTools };
}
