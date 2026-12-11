import test from 'node:test';
import assert from 'node:assert/strict';
import { loadAiConfig, parseDotenv, assertFreeModelId } from '../src/ai/config.mjs';
import { parseJsonResponse, extractJsonBlock } from '../src/ai/response-parser.mjs';
import { validate } from '../src/ai/schema-validator.mjs';
import { redact } from '../src/ai/errors.mjs';

test('config: defaults to gemini primary + openrouter fallback', () => {
  const c = loadAiConfig({ GEMINI_API_KEY: 'x' });
  assert.equal(c.primary, 'gemini'); assert.equal(c.fallback, 'openrouter');
  assert.equal(c.maxRetries, 2); assert.equal(c.timeoutMs, 90000);
});
test('config: paid models can never be enabled', () => {
  assert.throws(() => loadAiConfig({ AI_ALLOW_PAID_MODELS: 'true' }), /must be "false"/);
  assert.throws(() => loadAiConfig({ AI_ALLOW_PAID_MODELS: '1' }), /must be "false"/);
});
test('config: OpenRouter model must carry the :free suffix', () => {
  assert.throws(() => loadAiConfig({ OPENROUTER_MODEL: 'openai/gpt-4o' }), /not an explicitly free model/);
  assert.throws(() => loadAiConfig({ OPENROUTER_MODEL: 'meta/ok:free,openai/gpt-4o' }), /not an explicitly free model/);
  assert.throws(() => loadAiConfig({ OPENROUTER_VISION_MODEL: 'google/gemini-pro' }), /not an explicitly free model/);
  assert.doesNotThrow(() => loadAiConfig({ OPENROUTER_MODEL: 'meta/a:free, vendor/b:free' }));
  assert.throws(() => assertFreeModelId('free'), /not an explicitly free/);
  assert.throws(() => assertFreeModelId('vendor/model:free:extended'), /not an explicitly free/);
});
test('config: validates providers, numbers', () => {
  assert.throws(() => loadAiConfig({ AI_PRIMARY_PROVIDER: 'not-a-provider' }), /AI_PRIMARY_PROVIDER/);
  assert.throws(() => loadAiConfig({ AI_FALLBACK_PROVIDER: 'gemini' }), /must differ/);
  assert.throws(() => loadAiConfig({ AI_MAX_RETRIES: '99' }), /AI_MAX_RETRIES/);
  assert.throws(() => loadAiConfig({ AI_REQUEST_TIMEOUT_MS: 'abc' }), /AI_REQUEST_TIMEOUT_MS/);
  assert.equal(loadAiConfig({ AI_FALLBACK_PROVIDER: 'none' }).fallback, null);
});
test('dotenv parser handles quotes, comments, blanks', () => {
  const p = parseDotenv('# c\nA=1\nB="two words"\nC=x # trailing\n\nD=\n');
  assert.deepEqual(p, { A: '1', B: 'two words', C: 'x', D: '' });
});

test('parser: plain, fenced, prose-wrapped, trailing commas', () => {
  assert.deepEqual(parseJsonResponse('{"a":1}'), { a: 1 });
  assert.deepEqual(parseJsonResponse('```json\n{"a":[1,2]}\n```'), { a: [1, 2] });
  assert.deepEqual(parseJsonResponse('Sure! Here you go:\n{"a":"x}y"} hope it helps'), { a: 'x}y' });
  assert.deepEqual(parseJsonResponse('{"a":[1,2,],}'), { a: [1, 2] });
  assert.deepEqual(parseJsonResponse('[{"k":1}]'), [{ k: 1 }]);
});
test('parser: malformed and truncated output raise invalid_response', () => {
  assert.throws(() => parseJsonResponse('not json at all'), (e) => e.kind === 'invalid_response');
  assert.throws(() => parseJsonResponse('{"a":"unterminated'), (e) => e.kind === 'invalid_response' && /truncated/.test(e.message));
  assert.throws(() => parseJsonResponse(''), (e) => e.kind === 'invalid_response');
  assert.equal(extractJsonBlock('no braces'), null);
});

test('validator: types, required, enum, ranges, nested arrays', () => {
  const schema = { type: 'object', required: ['n', 'tags'], additionalProperties: false, properties: {
    n: { type: 'integer', minimum: 1, maximum: 5 }, tags: { type: 'array', minItems: 1, items: { type: 'string', maxLength: 3 } },
    kind: { type: 'string', enum: ['a', 'b'] } } };
  assert.equal(validate(schema, { n: 2, tags: ['ab'], kind: 'a' }).ok, true);
  const bad = validate(schema, { n: 9, tags: ['abcd'], kind: 'z', extra: 1 });
  assert.equal(bad.ok, false);
  assert.ok(bad.errors.length >= 4, bad.errors.join('|'));
  assert.equal(validate(schema, { n: 1 }).ok, false);
  assert.equal(validate({ type: 'string', nullable: true }, null).ok, true);
});

test('redact removes keys and tokens', () => {
  const s = redact('url?key=AIzaSyABCDEFGHIJKLMNOPQRSTUV123 Bearer abcdefghijkl sk-or-v1-abcdefghijk my-secret-value', ['my-secret-value']);
  assert.ok(!/AIza|abcdefghijkl|sk-or|my-secret/.test(s), s);
});
