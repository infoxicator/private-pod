// Gemini applies maxOutputTokens to thinking and the visible answer together.
export function fakeGemini(request, {
  value, text = typeof value === 'string' ? value : JSON.stringify(value),
  thinking = 956, answer = 1083, prompt = 500, grounding, stream = false, functionCall,
} = {}) {
  const cap = request.generationConfig?.maxOutputTokens ?? Infinity;
  const thoughtTokensCount = Math.min(thinking, cap);
  const candidatesTokenCount = Math.min(answer, Math.max(0, cap - thoughtTokensCount));
  const cut = thinking + answer > cap;
  const visible = cut ? text?.slice(0, Math.floor(text?.length * candidatesTokenCount / answer)) : text;
  const parts = [visible && { text: visible }, functionCall && !cut && { functionCall }].filter(Boolean);
  const response = {
    candidates: [{ content: { parts }, finishReason: cut ? 'MAX_TOKENS' : 'STOP',
      ...(grounding && { groundingMetadata: grounding }) }],
    usageMetadata: { promptTokenCount: prompt, thoughtsTokenCount: thoughtTokensCount, candidatesTokenCount },
  };
  return stream ? new Response('data: ' + JSON.stringify(response) + '\n\n') : Response.json(response);
}
