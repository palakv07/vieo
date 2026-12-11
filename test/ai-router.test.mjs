import test from 'node:test';
import assert from 'node:assert/strict';
import { createRouter } from '../src/ai/router.mjs';
import { loadAiConfig } from '../src/ai/config.mjs';
import { AllProvidersFailedError, AiError } from '../src/ai/errors.mjs';
import { mockFetch, jsonRes, geminiOk, orOk, orCatalog, noSleep, baseEnv, FREE_MODEL } from '../testkit/helpers.mjs';

const isGemini = (u) => u.includes('generativelanguage');
const isOrCatalog = (u) => u.endsWith('/models') && u.includes('openrouter');
const isOrChat = (u) => u.includes('/chat/completions');
const mk = (handler, env = baseEnv(), extra = {}) => {
  const fetchImpl = mockFetch(handler);
  const router = createRouter({ env, fetchImpl, sleep: noSleep, random: () => 0.5, ...extra });
  return { router, fetchImpl };
};
const count = (f, pred) => f.calls.filter((c) => pred(c.url)).length;

test('gemini success: key is sent in header, never in URL; usage reported', async () => {
  const { router, fetchImpl } = mk(() => geminiOk('hello'));
  const r = await router.generateText({ system: 'be brief', prompt: 'hi' });
  assert.equal(r.text, 'hello'); assert.equal(r.provider, 'gemini');
  const c = fetchImpl.calls[0];
  assert.ok(!c.url.includes('AIza'), 'key leaked into URL');
  assert.equal(c.headers['x-goog-api-key'], baseEnv().GEMINI_API_KEY);
  assert.deepEqual(c.body.systemInstruction.parts, [{ text: 'be brief' }]);
  assert.equal(router.getUsage().gemini.totalTokens, 15);
});

test('429 rate limit: retried exactly AI_MAX_RETRIES times, then falls back to OpenRouter', async () => {
  const { router, fetchImpl } = mk((u) => isGemini(u) ? jsonRes(429, { error: { message: 'slow down' } })
    : isOrCatalog(u) ? orCatalog() : orOk('from-fallback'));
  const r = await router.generateText({ prompt: 'x' });
  assert.equal(r.provider, 'openrouter'); assert.equal(r.text, 'from-fallback');
  assert.equal(count(fetchImpl, isGemini), 3, '1 try + 2 retries, not more');
});

test('5xx and timeouts are transient and fall back; network errors too', async () => {
  for (const mkErr of [() => jsonRes(503, { error: { message: 'down' } }), () => new TypeError('fetch failed')]) {
    const { router } = mk((u) => isGemini(u) ? mkErr() : isOrCatalog(u) ? orCatalog() : orOk('ok'));
    assert.equal((await router.generateText({ prompt: 'x' })).provider, 'openrouter');
  }
});

test('timeout: hanging request is aborted and reported as timeout', async () => {
  const cfg = { ...loadAiConfig(baseEnv({ AI_MAX_RETRIES: '0', AI_FALLBACK_PROVIDER: 'none' })), timeoutMs: 40 };
  const fetchImpl = mockFetch((u, init) => new Promise((_, rej) => init.signal.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'AbortError' })))));
  const router = createRouter({ config: cfg, fetchImpl, sleep: noSleep });
  await assert.rejects(router.generateText({ prompt: 'x' }), (e) => e instanceof AllProvidersFailedError && e.attempts[0].kind === 'timeout');
});

test('auth, bad request and config errors do NOT fall back and are not retried', async () => {
  for (const [status, body, kind] of [
    [400, { error: { message: 'API key not valid. Please pass a valid API key.', status: 'INVALID_ARGUMENT', details: [{ reason: 'API_KEY_INVALID' }] } }, 'auth'],
    [403, { error: { message: 'denied' } }, 'auth'],
    [400, { error: { message: 'bad field' } }, 'bad_request'],
    [404, { error: { message: 'model not found' } }, 'bad_request'],
  ]) {
    const { router, fetchImpl } = mk((u) => isGemini(u) ? jsonRes(status, body) : orOk('should-not-be-called'));
    await assert.rejects(router.generateText({ prompt: 'x' }), (e) => e instanceof AiError && e.kind === kind, `${status}/${kind}`);
    assert.equal(count(fetchImpl, isGemini), 1, 'no retries');
    assert.equal(count(fetchImpl, isOrChat), 0, 'no fallback');
  }
});

test('daily quota exhaustion falls back immediately without retrying', async () => {
  const { router, fetchImpl } = mk((u) => isGemini(u) ? jsonRes(429, { error: { message: 'Quota exceeded: GenerateRequestsPerDayPerProjectPerModel-FreeTier' } })
    : isOrCatalog(u) ? orCatalog() : orOk('fb'));
  const r = await router.generateText({ prompt: 'x' });
  assert.equal(r.provider, 'openrouter');
  assert.equal(count(fetchImpl, isGemini), 1);
});

test('both providers fail: AllProvidersFailedError lists attempts, flags quota, leaks no keys', async () => {
  const env = baseEnv();
  const { router } = mk((u) => isGemini(u) ? jsonRes(429, { error: { message: `Quota exceeded for key ${env.GEMINI_API_KEY} PerDay` } })
    : isOrCatalog(u) ? orCatalog() : jsonRes(402, { error: { message: `Insufficient credits ${env.OPENROUTER_API_KEY}` } }), env);
  await assert.rejects(router.generateText({ prompt: 'x' }), (e) => {
    assert.ok(e instanceof AllProvidersFailedError);
    assert.equal(e.attempts.length, 2); assert.ok(e.quotaExhausted);
    assert.ok(!e.message.includes(env.GEMINI_API_KEY) && !e.message.includes(env.OPENROUTER_API_KEY), 'secret leaked: ' + e.message);
    assert.match(e.message, /never uses paid models/);
    return true;
  });
});

test('server-requested long wait is not honoured (no unbounded sleeping)', async () => {
  let slept = 0;
  const fetchImpl = mockFetch((u) => isGemini(u) ? jsonRes(429, { error: { message: 'rate' } }, { 'retry-after': '3600' }) : isOrCatalog(u) ? orCatalog() : orOk('ok'));
  const router = createRouter({ env: baseEnv(), fetchImpl, sleep: async (ms) => { slept += ms; } });
  assert.equal((await router.generateText({ prompt: 'x' })).provider, 'openrouter');
  assert.equal(slept, 0);
});

test('structured: fenced JSON is accepted; malformed JSON triggers one repair call on same model', async () => {
  let n = 0;
  const { router, fetchImpl } = mk(() => geminiOk(n++ === 0 ? '{"a": oops' : '```json\n{"a": 1}\n```'));
  const r = await router.generateStructured({ prompt: 'p', schema: { type: 'object', required: ['a'], properties: { a: { type: 'integer' } } } });
  assert.deepEqual(r.data, { a: 1 });
  assert.equal(fetchImpl.calls.length, 2);
  assert.match(fetchImpl.calls[1].body.contents[0].parts[0].text, /previous answer was rejected/);
});

test('structured: schema-violating output after repair falls back to OpenRouter', async () => {
  const { router } = mk((u) => isGemini(u) ? geminiOk('{"a":"not-an-int"}') : isOrCatalog(u) ? orCatalog() : orOk('{"a": 7}'));
  const r = await router.generateStructured({ prompt: 'p', schema: { type: 'object', required: ['a'], properties: { a: { type: 'integer' } } } });
  assert.equal(r.provider, 'openrouter'); assert.deepEqual(r.data, { a: 7 });
});

test('structured: custom check() rejection is treated like invalid output', async () => {
  const { router } = mk((u) => isGemini(u) ? geminiOk('{"words":3}') : isOrCatalog(u) ? orCatalog() : orOk('{"words":200}'));
  const r = await router.generateStructured({ prompt: 'p', check: (d) => (d.words < 100 ? 'too short' : null) });
  assert.equal(r.provider, 'openrouter');
});

test('structured: all malformed everywhere -> AllProvidersFailedError(invalid_response)', async () => {
  const { router } = mk((u) => isGemini(u) ? geminiOk('nope') : isOrCatalog(u) ? orCatalog() : orOk('still nope'));
  await assert.rejects(router.generateStructured({ prompt: 'p' }), (e) => e instanceof AllProvidersFailedError && e.attempts.every((a) => a.kind === 'invalid_response'));
});

test('OpenRouter: response_format sent only when the model advertises support', async () => {
  const onlyOr = baseEnv({ AI_PRIMARY_PROVIDER: 'openrouter', AI_FALLBACK_PROVIDER: 'none' });
  // supported
  let { router, fetchImpl } = mk((u) => isOrCatalog(u) ? orCatalog() : orOk('{"a":1}'), onlyOr);
  await router.generateStructured({ prompt: 'p' });
  assert.deepEqual(fetchImpl.calls.find((c) => isOrChat(c.url)).body.response_format, { type: 'json_object' });
  // unsupported model
  ({ router, fetchImpl } = mk((u) => isOrCatalog(u) ? orCatalog() : orOk('{"a":1}'), { ...onlyOr, OPENROUTER_MODEL: 'vendor/vision:free' }));
  await router.generateStructured({ prompt: 'p' });
  assert.equal(fetchImpl.calls.find((c) => isOrChat(c.url)).body.response_format, undefined);
});

test('free-only: a ":free" id whose published pricing is non-zero is refused; request never sent', async () => {
  const env = baseEnv({ AI_PRIMARY_PROVIDER: 'openrouter', AI_FALLBACK_PROVIDER: 'none', OPENROUTER_MODEL: 'vendor/mislabeled:free' });
  const { router, fetchImpl } = mk((u) => isOrCatalog(u) ? orCatalog() : orOk('x'), env);
  await assert.rejects(router.generateText({ prompt: 'x' }), (e) => e.kind === 'config' && /not free/.test(e.message));
  assert.equal(count(fetchImpl, isOrChat), 0);
});

test('free-only: a non-free model in the answer is discarded', async () => {
  const env = baseEnv({ AI_PRIMARY_PROVIDER: 'openrouter', AI_FALLBACK_PROVIDER: 'none' });
  const { router } = mk((u) => isOrCatalog(u) ? orCatalog() : orOk('hi', 'vendor/paid-model'), env);
  await assert.rejects(router.generateText({ prompt: 'x' }), (e) => e.kind === 'config' && /non-free/.test(e.message));
});

test('free-only: nonexistent model reported clearly', async () => {
  const env = baseEnv({ AI_PRIMARY_PROVIDER: 'openrouter', AI_FALLBACK_PROVIDER: 'none', OPENROUTER_MODEL: 'vendor/gone:free' });
  const { router } = mk((u) => isOrCatalog(u) ? orCatalog() : orOk('x'), env);
  await assert.rejects(router.generateText({ prompt: 'x' }), (e) => e.kind === 'bad_request' && /does not exist/.test(e.message));
});

test('multiple free models are tried in order on quota/rate errors', async () => {
  const env = baseEnv({ AI_PRIMARY_PROVIDER: 'openrouter', AI_FALLBACK_PROVIDER: 'none', OPENROUTER_MODEL: `${FREE_MODEL},vendor/vision:free`, AI_MAX_RETRIES: '0' });
  const { router, fetchImpl } = mk((u, i, n, c) => isOrCatalog(u) ? orCatalog() : c.body.model === FREE_MODEL ? jsonRes(429, { error: { message: 'x' } }) : orOk('second', 'vendor/vision:free'), env);
  const r = await router.generateText({ prompt: 'x' });
  assert.equal(r.model, 'vendor/vision:free');
});

test('vision: Gemini used when it supports images', async () => {
  const { router, fetchImpl } = mk(() => geminiOk('{"ok":true}'));
  const img = { mimeType: 'image/jpeg', data: 'QUJD' };
  const r = await router.analyzeImage({ prompt: 'look', images: [img], schema: { type: 'object', required: ['ok'], properties: { ok: { type: 'boolean' } } } });
  assert.deepEqual(r.data, { ok: true });
  assert.deepEqual(fetchImpl.calls[0].body.contents[0].parts[1], { inlineData: { mimeType: 'image/jpeg', data: 'QUJD' } });
});

test('vision: OpenRouter is used only for models whose catalog entry lists image input', async () => {
  const env = baseEnv({ AI_PRIMARY_PROVIDER: 'openrouter', AI_FALLBACK_PROVIDER: 'none', OPENROUTER_VISION_MODEL: FREE_MODEL });
  let { router } = mk((u) => isOrCatalog(u) ? orCatalog() : orOk('x'), env);
  await assert.rejects(router.analyzeImage({ prompt: 'p', images: [{ mimeType: 'image/png', data: 'QQ==' }] }), (e) => e instanceof AllProvidersFailedError && e.attempts[0].kind === 'unsupported');
  assert.equal(await router.canAnalyzeImages(), false);

  ({ router } = mk((u) => isOrCatalog(u) ? orCatalog() : orOk('a chart'), { ...env, OPENROUTER_VISION_MODEL: 'vendor/vision:free' }));
  assert.equal(await router.canAnalyzeImages(), true);
  assert.equal((await router.analyzeImage({ prompt: 'p', images: [{ mimeType: 'image/png', data: 'QQ==' }] })).text, 'a chart');
});

test('vision: never assumed when the catalog cannot be fetched', async () => {
  const env = baseEnv({ AI_PRIMARY_PROVIDER: 'openrouter', AI_FALLBACK_PROVIDER: 'none', OPENROUTER_VISION_MODEL: 'vendor/vision:free' });
  const { router } = mk((u) => isOrCatalog(u) ? jsonRes(500, {}) : orOk('x'), env);
  assert.equal(await router.canAnalyzeImages(), false);
});

test('missing keys: clear ConfigError; one provider missing -> uses the other', async () => {
  const none = mk(() => geminiOk('x'), {});
  await assert.rejects(none.router.generateText({ prompt: 'x' }), (e) => e.kind === 'config' && /GEMINI_API_KEY/.test(e.message));
  const orOnly = mk((u) => isOrCatalog(u) ? orCatalog() : orOk('via-or'), baseEnv({ GEMINI_API_KEY: '' }));
  assert.equal((await orOnly.router.generateText({ prompt: 'x' })).provider, 'openrouter');
  const gemOnly = mk(() => geminiOk('via-gemini'), baseEnv({ OPENROUTER_API_KEY: '', OPENROUTER_MODEL: '' }));
  assert.equal((await gemOnly.router.generateText({ prompt: 'x' })).provider, 'gemini');
});

test('blocked prompt falls back; truncated output flagged', async () => {
  const { router } = mk((u) => isGemini(u) ? jsonRes(200, { promptFeedback: { blockReason: 'SAFETY' } }) : isOrCatalog(u) ? orCatalog() : orOk('ok'));
  assert.equal((await router.generateText({ prompt: 'x' })).provider, 'openrouter');
  const t = mk(() => jsonRes(200, { candidates: [{ content: { parts: [{ text: 'cut' }] }, finishReason: 'MAX_TOKENS' }] }));
  assert.equal((await t.router.generateText({ prompt: 'x' })).truncated, true);
});
