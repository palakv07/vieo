// Google Gemini adapter (official Generative Language REST API, v1beta).
import { AiError, KINDS, redact } from './errors.mjs';
import { httpRequest, parseRetryAfter, imageToInline } from './provider.mjs';

const NON_VISION = /(embedding|tts|imagen|veo|gemma|aqa)/i;
const NON_TEXT = /(embedding|tts|imagen|veo|aqa)/i;

export class GeminiProvider {
  constructor({ apiKey, model, baseUrl, timeoutMs, fetchImpl = fetch }) {
    this.name = 'gemini';
    Object.assign(this, { apiKey, model, baseUrl, timeoutMs, fetchImpl });
  }

  isConfigured() { return Boolean(this.apiKey); }
  modelsFor(capability) {
    if (capability === 'vision' && NON_VISION.test(this.model)) return [];
    if (NON_TEXT.test(this.model)) return [];
    return [this.model];
  }
  async supports() { return true; }

  /** Lists models available to this key (used by `vieo models`). */
  async listModels() {
    const r = await httpRequest({
      url: `${this.baseUrl}/models?pageSize=200`, method: 'GET',
      headers: { 'x-goog-api-key': this.apiKey }, timeoutMs: this.timeoutMs,
      fetchImpl: this.fetchImpl, provider: this.name, secrets: [this.apiKey],
    });
    if (!r.ok) throw this.#mapError(r, undefined);
    return (r.json?.models ?? [])
      .filter((m) => (m.supportedGenerationMethods ?? []).includes('generateContent'))
      .map((m) => ({ id: m.name.replace(/^models\//, ''), displayName: m.displayName, inputTokenLimit: m.inputTokenLimit }));
  }

  async complete({ model = this.model, system, prompt, images = [], json = false, temperature, maxOutputTokens }) {
    if (!this.apiKey) throw new AiError(KINDS.CONFIG, 'GEMINI_API_KEY is not set.', { provider: this.name });
    const parts = [{ text: prompt }, ...images.map(imageToInline).map((i) => ({ inlineData: { mimeType: i.mimeType, data: i.data } }))];
    const generationConfig = {};
    if (temperature !== undefined) generationConfig.temperature = temperature;
    if (maxOutputTokens) generationConfig.maxOutputTokens = maxOutputTokens;
    if (json) generationConfig.responseMimeType = 'application/json';
    const body = { contents: [{ role: 'user', parts }], generationConfig };
    if (system) body.systemInstruction = { parts: [{ text: system }] };

    const r = await httpRequest({
      // The key travels in a header, never in the URL, so it cannot leak through logged URLs.
      url: `${this.baseUrl}/models/${encodeURIComponent(model)}:generateContent`,
      headers: { 'x-goog-api-key': this.apiKey }, body, timeoutMs: this.timeoutMs,
      fetchImpl: this.fetchImpl, provider: this.name, model, secrets: [this.apiKey],
    });
    if (!r.ok) throw this.#mapError(r, model);
    return this.#readResponse(r.json, model);
  }

  #readResponse(j, model) {
    const ctx = { provider: this.name, model };
    if (!j) throw new AiError(KINDS.INVALID_RESPONSE, 'Gemini returned a non-JSON body.', ctx);
    if (j.promptFeedback?.blockReason) {
      throw new AiError(KINDS.BLOCKED, `Prompt blocked by Gemini safety filters (${j.promptFeedback.blockReason}).`, ctx);
    }
    const cand = j.candidates?.[0];
    if (!cand) throw new AiError(KINDS.INVALID_RESPONSE, 'Gemini returned no candidates.', ctx);
    const text = (cand.content?.parts ?? []).map((p) => p.text ?? '').join('');
    if (!text && ['SAFETY', 'RECITATION', 'BLOCKLIST', 'PROHIBITED_CONTENT'].includes(cand.finishReason)) {
      throw new AiError(KINDS.BLOCKED, `Response blocked by Gemini (${cand.finishReason}).`, ctx);
    }
    if (!text) throw new AiError(KINDS.INVALID_RESPONSE, `Gemini returned empty text (finishReason=${cand.finishReason ?? 'unknown'}).`, ctx);
    const u = j.usageMetadata ?? {};
    return {
      text, model,
      truncated: cand.finishReason === 'MAX_TOKENS',
      usage: { promptTokens: u.promptTokenCount ?? null, outputTokens: u.candidatesTokenCount ?? null, totalTokens: u.totalTokenCount ?? null },
    };
  }

  #mapError(r, model) {
    const ctx = { provider: this.name, model, status: r.status };
    const apiMsg = redact(r.json?.error?.message ?? r.text?.slice(0, 300) ?? '', [this.apiKey]);
    const msg = `Gemini HTTP ${r.status}: ${apiMsg}`;
    if (r.status === 400 && /api key not valid|API_KEY_INVALID/i.test(r.text)) return new AiError(KINDS.AUTH, `${msg} (check GEMINI_API_KEY)`, ctx);
    if (r.status === 400 && /image|modalit|mime/i.test(apiMsg)) return new AiError(KINDS.UNSUPPORTED, `${msg} (model may not accept images)`, ctx);
    if (r.status === 400 || r.status === 422) return new AiError(KINDS.BAD_REQUEST, msg, ctx);
    if (r.status === 401 || r.status === 403) return new AiError(KINDS.AUTH, `${msg} (check key permissions / region availability)`, ctx);
    if (r.status === 404) return new AiError(KINDS.BAD_REQUEST, `${msg} (model "${model}" not found; run "node vieo.mjs models")`, ctx);
    if (r.status === 429) {
      const delayStr = JSON.stringify(r.json?.error?.details ?? '').match(/"retryDelay":"([\d.]+)s"/)?.[1];
      const retryAfterMs = parseRetryAfter(r.headers) ?? (delayStr ? Number(delayStr) * 1000 : undefined);
      const daily = /per ?day|daily|PerDay/i.test(r.text);
      if (daily || /quota/i.test(apiMsg) && retryAfterMs === undefined) {
        return new AiError(KINDS.QUOTA, `${msg} (free-tier quota exhausted; wait for reset or use the fallback provider)`, { ...ctx, retryAfterMs });
      }
      return new AiError(KINDS.RATE_LIMIT, msg, { ...ctx, retryAfterMs });
    }
    if (r.status === 408 || r.status === 504) return new AiError(KINDS.TIMEOUT, msg, ctx);
    if (r.status >= 500) return new AiError(KINDS.SERVER, msg, { ...ctx, retryAfterMs: parseRetryAfter(r.headers) });
    return new AiError(KINDS.BAD_REQUEST, msg, ctx);
  }
}
