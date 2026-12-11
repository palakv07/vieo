// Test helpers: scripted fetch mock. Tests never touch the network or real keys.
export function jsonRes(status, body, headers = {}) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
}

/** handler(url, init, callIndex) -> Response | Error. Records every call in .calls */
export function mockFetch(handler) {
  const calls = [];
  const fn = async (url, init = {}) => {
    const call = { url: String(url), init, body: init.body ? safeParse(init.body) : undefined, headers: init.headers ?? {} };
    calls.push(call);
    const out = await handler(call.url, init, calls.length - 1, call);
    if (out instanceof Error) throw out;
    return out;
  };
  fn.calls = calls;
  return fn;
}
function safeParse(s) { try { return JSON.parse(s); } catch { return s; } }

export const geminiOk = (text, usage = {}) => jsonRes(200, {
  candidates: [{ content: { parts: [{ text }] }, finishReason: 'STOP' }],
  usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5, totalTokenCount: 15, ...usage },
});
export const orOk = (text, model = 'meta/test-model:free') => jsonRes(200, {
  model, choices: [{ message: { content: text }, finish_reason: 'stop' }], usage: { prompt_tokens: 7, completion_tokens: 3, total_tokens: 10 },
});

export const FREE_MODEL = 'meta/test-model:free';
export const orCatalog = (extra = []) => jsonRes(200, { data: [
  { id: FREE_MODEL, pricing: { prompt: '0', completion: '0' }, context_length: 32000,
    supported_parameters: ['response_format'], architecture: { input_modalities: ['text'] } },
  { id: 'vendor/vision:free', pricing: { prompt: '0', completion: '0' },
    supported_parameters: [], architecture: { input_modalities: ['text', 'image'] } },
  { id: 'vendor/paid-model', pricing: { prompt: '0.001', completion: '0.002' }, supported_parameters: ['response_format'], architecture: { input_modalities: ['text'] } },
  { id: 'vendor/mislabeled:free', pricing: { prompt: '0.5', completion: '0.5' }, supported_parameters: [], architecture: { input_modalities: ['text'] } },
  ...extra,
] });

export const noSleep = async () => {};
export const baseEnv = (over = {}) => ({
  GEMINI_API_KEY: 'test-gemini-key-not-real-000000000', GEMINI_MODEL: 'gemini-test',
  OPENROUTER_API_KEY: 'sk-or-v1-fakefakefakefake', OPENROUTER_MODEL: FREE_MODEL, ...over,
});
