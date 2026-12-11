// Provider router: Gemini first, OpenRouter (free models only) as fallback.
//
// Policy
//  - Transient errors (429 rate limit, timeout, network, 5xx) are retried on the SAME provider with
//    bounded exponential backoff (AI_MAX_RETRIES), then the router falls through to the next provider.
//  - Quota exhaustion, blocked content, unsupported capability and invalid model output fall through
//    immediately (retrying cannot help).
//  - Configuration, authentication and malformed-request errors STOP the whole call with a clear error:
//    a fallback would hide a problem the user must fix.
//  - Paid models are never reachable: the OpenRouter adapter refuses any id that is not ":free".
import { AiError, ConfigError, AllProvidersFailedError, KINDS } from './errors.mjs';
import { loadAiConfig } from './config.mjs';
import { GeminiProvider } from './gemini.mjs';
import { OpenRouterProvider } from './openrouter.mjs';
import { parseJsonResponse } from './response-parser.mjs';
import { validate } from './schema-validator.mjs';
import { silentLogger } from './logger.mjs';

const MAX_BACKOFF_MS = 15000;
const BASE_BACKOFF_MS = 1000;

export function createRouter({
  env = process.env, config = loadAiConfig(env), fetchImpl = fetch,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)), random = Math.random, logger = silentLogger,
  maxRepairs = 1,
} = {}) {
  const providers = {
    gemini: new GeminiProvider({ ...config.gemini, timeoutMs: config.timeoutMs, fetchImpl }),
    openrouter: new OpenRouterProvider({ ...config.openrouter, timeoutMs: config.timeoutMs, fetchImpl }),
  };
  const chain = [config.primary, config.fallback].filter(Boolean).map((n) => providers[n]);
  const usage = {};
  const bump = (p, patch) => {
    const u = (usage[p] ??= { calls: 0, failures: 0, promptTokens: 0, outputTokens: 0, totalTokens: 0 });
    for (const [k, v] of Object.entries(patch)) u[k] += v ?? 0;
  };

  async function callWithRetries(provider, model, req, attempts) {
    let lastErr;
    for (let i = 0; i <= config.maxRetries; i++) {
      try {
        const res = await provider.complete({ ...req, model });
        bump(provider.name, { calls: 1, ...res.usage });
        return res;
      } catch (e) {
        const err = e instanceof AiError ? e : new AiError(KINDS.NETWORK, String(e?.message || e), { provider: provider.name, model });
        lastErr = err;
        bump(provider.name, { failures: 1 });
        logger.warn(`${provider.name}/${model} attempt ${i + 1} failed: [${err.kind}] ${err.message}`);
        if (!err.retryable || i === config.maxRetries) break;
        if (err.retryAfterMs !== undefined && err.retryAfterMs > MAX_BACKOFF_MS) {
          logger.warn(`${provider.name}: server asked to wait ${Math.round(err.retryAfterMs / 1000)}s; not waiting, moving on.`);
          break;
        }
        const wait = Math.min(err.retryAfterMs ?? BASE_BACKOFF_MS * 2 ** i * (0.75 + random() * 0.5), MAX_BACKOFF_MS);
        await sleep(wait);
      }
    }
    attempts.push({ provider: provider.name, model, kind: lastErr.kind, message: lastErr.message, status: lastErr.status });
    throw lastErr;
  }

  /**
   * Core driver. `finish(res, provider, model)` may throw an AiError(INVALID_RESPONSE) to reject a result,
   * letting the router move on to the next model/provider.
   */
  async function run({ capability, req, finish }) {
    const attempts = [];
    const usable = chain.filter((p) => p.isConfigured());
    if (!usable.length) {
      throw new ConfigError(
        `No AI provider is configured. Set GEMINI_API_KEY (primary) and/or OPENROUTER_API_KEY + OPENROUTER_MODEL (fallback, ":free" models only) in .env.`);
    }
    for (const p of chain) {
      if (!p.isConfigured()) {
        logger.warn(`${p.name} is not configured; skipping.`);
        continue;
      }
      const models = p.modelsFor(capability);
      if (!models.length) {
        attempts.push({ provider: p.name, kind: KINDS.UNSUPPORTED, message: `No ${capability}-capable model configured for ${p.name}.` });
        continue;
      }
      for (const model of models) {
        try {
          if (capability === 'vision' && p.name === 'openrouter' && !(await p.supports(model, 'vision'))) {
            throw new AiError(KINDS.UNSUPPORTED, `OpenRouter model "${model}" is not confirmed to support image input.`, { provider: p.name, model });
          }
          const wantJson = req.json && (p.name !== 'openrouter' || (await p.supports(model, 'json')));
          const res = await callWithRetries(p, model, { ...req, json: wantJson }, attempts);
          return await finish(res, p, model, attempts);
        } catch (e) {
          if (!(e instanceof AiError)) throw e;
          if (!attempts.some((a) => a.provider === e.provider && a.message === e.message)) {
            attempts.push({ provider: p.name, model, kind: e.kind, message: e.message, status: e.status });
          }
          if (!e.fallbackEligible) throw e; // config/auth/bad_request: stop and report
          logger.warn(`Falling through from ${p.name}/${model} after [${e.kind}].`);
        }
      }
    }
    throw new AllProvidersFailedError(attempts);
  }

  function meta(res, p) { return { provider: p.name, model: res.model, usage: res.usage, truncated: !!res.truncated }; }

  return {
    config,
    providers,

    async generateText({ system, prompt, temperature, maxOutputTokens } = {}) {
      return run({
        capability: 'text', req: { system, prompt, temperature, maxOutputTokens, json: false },
        finish: async (res, p) => ({ text: res.text, ...meta(res, p) }),
      });
    },

    /** Returns { data, provider, model, usage }. `schema` is validated locally for every provider. */
    async generateStructured({ system, prompt, schema, temperature, maxOutputTokens, check } = {}) {
      const schemaNote = schema
        ? `\n\nRespond with ONLY a JSON value (no markdown fences, no commentary) matching this JSON Schema:\n${JSON.stringify(schema)}`
        : '\n\nRespond with ONLY valid JSON (no markdown fences, no commentary).';
      return run({
        capability: 'text', req: { system, prompt: prompt + schemaNote, temperature, maxOutputTokens, json: true },
        finish: (res, p, model, attempts) => parseValidateRepair({ res, p, model, schema, check, attempts, req: { system, prompt: prompt + schemaNote, temperature, maxOutputTokens } }),
      });
    },

    /** images: [{ mimeType, data(base64) }]. With `schema`, returns { data, ... } else { text, ... }. */
    async analyzeImage({ system, prompt, images, schema, temperature, maxOutputTokens } = {}) {
      if (!images?.length) throw new AiError(KINDS.BAD_REQUEST, 'analyzeImage needs at least one image.');
      const full = schema ? `${prompt}\n\nRespond with ONLY JSON matching this JSON Schema:\n${JSON.stringify(schema)}` : prompt;
      return run({
        capability: 'vision', req: { system, prompt: full, images, temperature, maxOutputTokens, json: !!schema },
        finish: async (res, p, model, attempts) => schema
          ? parseValidateRepair({ res, p, model, schema, attempts, req: { system, prompt: full, images, temperature, maxOutputTokens }, noRepair: true })
          : { text: res.text, ...meta(res, p) },
      });
    },

    /** Whether any configured provider can analyse images (without making a request). */
    async canAnalyzeImages() {
      for (const p of chain) {
        if (!p.isConfigured()) continue;
        for (const m of p.modelsFor('vision')) {
          if (p.name === 'openrouter' ? await p.supports(m, 'vision') : true) return true;
        }
      }
      return false;
    },

    getUsage: () => structuredClone(usage),
  };

  async function parseValidateRepair({ res, p, model, schema, check, attempts, req, noRepair }) {
    let current = res;
    let problem;
    for (let r = 0; r <= (noRepair ? 0 : maxRepairs); r++) {
      try {
        const data = parseJsonResponse(current.text, { provider: p.name, model });
        if (schema) {
          const v = validate(schema, data);
          if (!v.ok) throw new AiError(KINDS.INVALID_RESPONSE, `Output violated the schema: ${v.errors.slice(0, 5).join('; ')}`, { provider: p.name, model });
        }
        if (check) {
          const msg = check(data);
          if (msg) throw new AiError(KINDS.INVALID_RESPONSE, `Output rejected: ${msg}`, { provider: p.name, model });
        }
        return { data, ...meta(current, p) };
      } catch (e) {
        if (!(e instanceof AiError) || e.kind !== KINDS.INVALID_RESPONSE) throw e;
        problem = e;
        logger.warn(`${p.name}/${model}: ${e.message}${r < maxRepairs && !noRepair ? ' (asking for a corrected answer)' : ''}`);
        if (r === (noRepair ? 0 : maxRepairs)) break;
        const fix = `Your previous answer was rejected: ${e.message}\n\nPrevious answer:\n${current.text.slice(0, 6000)}\n\nReturn a corrected answer that follows the original instructions exactly. Output ONLY the JSON.`;
        current = await callWithRetries(p, model, { ...req, prompt: `${req.prompt}\n\n---\n${fix}`, json: true }, attempts);
      }
    }
    throw problem;
  }
}
