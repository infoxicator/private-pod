const currentRate = {
  'gemini-4-neon': [3, 15, 0.15],
  'gemini-2.5-flash-preview-tts': [0.5, 10, 0.5],
  'gemini-2.5-pro-preview-tts': [1, 20, 1],
};
const searchRate = 0.014;

export function searchLimit(config) {
  const value = config.studio?.maxSearchQueries;
  return Number.isInteger(value) ? Math.max(0, Math.min(20, value)) : 6;
}
export const introductoryTts = (model, date = Date.now()) => model === 'gemini-3.8-flash-tts' && date < Date.UTC(2027, 0, 1);

export function tokenPrice(config, row) {
  const rates = config.studio?.prices?.[row.model] ?? (row.model === 'gemini-3.8-flash-tts'
    ? (row.introductoryTts ? [0.5, 9, 0.5] : [1, 18, 1]) : currentRate[row.model]);
  if (!Array.isArray(rates) || rates.length !== 3 || rates.some((n) => !Number.isFinite(n) || n < 0)) return null;
  return ((row.input - row.cached) * rates[0] + row.output * rates[1] + row.cached * rates[2]) / 1_000_000;
}

export function usageCost(config, rows = []) {
  const searches = rows.reduce((sum, row) => sum + row.searches, 0);
  const tokens = rows.reduce((sum, row) => sum + (tokenPrice(config, row) ?? 0), 0);
  return { tokens, searches, searchUsd: searches * searchRate, usd: tokens + searches * searchRate,
    unknownRate: rows.some((row) => tokenPrice(config, row) === null && (row.input || row.output)) };
}

// Typical output includes both the visible answer and the model's thinking tokens.
export const typicalTokens = { research: 2050, background: 1800, planning: 2000, booking: 1200 };
export const tokenGuard = (expected) => Math.max(8000, Math.ceil(expected * 4 / 1000) * 1000);

export function scriptBudget(minutes) {
  const words = Math.max(105, Math.round((minutes * 60 - 14) * 2.4));
  return { words, expected: Math.ceil(words * 2.4 + 1120) };
}

export function rewriteBudget(budget, affectedWords) {
  return Math.min(budget.expected, Math.max(900, Math.ceil(affectedWords * 2.4 + 650)));
}

export function planCost(config, minutes, mock, maxSearches = searchLimit(config), background = false) {
  if (mock) return { usd: 0, withRepairUsd: 0, searches: maxSearches };
  const model = config.studio?.model || 'gemini-4-neon';
  const ttsModel = config.ttsModel;
  const budget = scriptBudget(minutes);
  const rows = [
    { model, input: 3300 + minutes * 360 + (background ? 2200 : 0), output: budget.expected + (maxSearches ? typicalTokens.research : 0) + (background ? typicalTokens.background : 0), cached: 0, searches: maxSearches },
    { model: ttsModel, introductoryTts: introductoryTts(ttsModel),
      input: Math.ceil(minutes * 240), output: minutes * 60 * 25, cached: 0, searches: 0 },
  ];
  const base = usageCost(config, rows);
  const repair = usageCost(config, [...rows,
    { model, input: 2200, output: rewriteBudget(budget, budget.words), cached: 0, searches: 0 }]);
  return { ...base, withRepairUsd: repair.usd };
}
