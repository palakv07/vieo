// OpenRouter adapter (documented chat-completions API). Free models only.
import { AiError, KINDS, redact } from './errors.mjs';
import { httpRequest, parseRetryAfter, imageToInline } from './provider.mjs';
import { assertFreeModelId } from './config.mjs';

export class OpenRouterProvider {
  constructor({ apiKey, models, visionModel, baseUrl, siteUrl, appName, timeoutMs, fetchImpl = fetch }) {
    this.name = 'openrouter';
    Object.assign(this, { apiKey, models, visionModel, baseUrl, siteUrl, appName, timeoutMs, fetchImpl });
    this.models.forEach(assertFreeModelId);
    if (this.visionModel) assertFreeModelId(this.visionModel);
    this._catalog = null;
  }

  isConfigured() { return Boolean(this.apiKey) && this.models.length > 0; }
  modelsFor(capability) {
    if (capability === 'vision') return this.visionModel ? [this.visionModel] : [];
    return this.models;
  }

  /** Public model catalog (cached). Returns Map id -> entry, or null if it cannot be fetched. */
  async catalog() {
    if (this._catalog) return this._catalog;
    try {
      const r = await httpRequest({
        url: `${this.baseUrl}/models`, method: 'GET', timeoutMs: this.timeoutMs,
        fetchImpl: this.fetchImpl, provider: this.name, secrets: [this.apiKey],
      });
      if (!r.ok || !Array.isArray(r.json?.data)) return null;
      this._catalog = new Map(r.json.data.map((m) => [m.id, m]));
      return this._catalog;
    } catch { return null; }
  }

  static isZeroPrice(p) {
    if (!p) return false;
    return ['prompt', 'completion', 'request', 'image'].every((k) => p[k] === undefined || Number(p[k]) === 0);
  }

  /** Verify a model id exists, is free by its published pricing, and report capabilities. */
  async describeModel(id) {
    assertFreeModelId(id);
    const cat = await this.catalog();
    if (!cat) return { id, known: false, free: true /* by id suffix only */, json: false, images: false };
    const m = cat.get(id);
    if (!m) return { id, known: true, exists: false, free: false, json: false, images: false };
    const params = m.supported_parameters ?? [];
    return {
      id, known: true, exists: true,
      free: OpenRouterProvider.isZeroPrice(m.pricing),
      json: params.includes('response_format') || params.includes('structured_outputs'),
      images: (m.architecture?.input_modalities ?? []).includes('image'),
      contextLength: m.context_length ?? null,
    };
  }

  async supports(model, capability) {
    const d = await this.describeModel(model);
    if (d.known && (!d.exists || !d.free)) return false;
    if (capability === 'vision') return d.images === true; // never assume vision
    if (capability === 'json') return d.json === true;     // never assume JSON mode
    return true;
  }

  async listFreeModels() {
    const cat = await this.catalog();
    if (!cat) throw new AiError(KINDS.NETWORK, 'Could not fetch the OpenRouter model catalog.', { provider: this.name });
    return [...cat.values()]
      .filter((m) => m.id.endsWith(':free') && OpenRouterProvider.isZeroPrice(m.pricing))
      .map((m) => ({
        id: m.id, contextLength: m.context_length,
        json: (m.supported_parameters ?? []).some((p) => p === 'response_format' || p === 'structured_outputs'),
        images: (m.architecture?.input_modalities ?? []).includes('image'),
      }));
  }

  async complete({ model, system, prompt, images = [], json = false, temperature, maxOutputTokens }) {
    if (!this.apiKey) throw new AiError(KINDS.CONFIG, 'OPENROUTER_API_KEY is not set.', { provider: this.name });
    assertFreeModelId(model); // hard guard immediately before every request
    const desc = await this.describeModel(model);
    if (desc.known && !desc.exists) throw new AiError(KINDS.BAD_REQUEST, `OpenRouter model "${model}" does not exist in the catalog.`, { provider: this.name, model });
    if (desc.known && !desc.free) throw new AiError(KINDS.CONFIG, `OpenRouter model "${model}" is not free according to its published pricing; refusing to use it.`, { provider: this.name, model });
    if (images.length && !desc.images) throw new AiError(KINDS.UNSUPPORTED, `Model "${model}" is not confirmed to accept image input.`, { provider: this.name, model });

    const userContent = images.length
      ? [{ type: 'text', text: prompt }, ...images.map(imageToInline).map((i) => ({ type: 'image_url', image_url: { url: `data:${i.mimeType};base64,${i.data}` } }))]
      : prompt;
    const body = {
      model,
      messages: [...(system ? [{ role: 'system', content: system }] : []), { role: 'user', content: userContent }],
    };
    if (temperature !== undefined) body.temperature = temperature;
    if (maxOutputTokens) body.max_tokens = maxOutputTokens;
    if (json && desc.json) body.response_format = { type: 'json_object' }; // only when the model advertises it

    const headers = { authorization: `Bearer ${this.apiKey}`, 'x-title': this.appName };
    if (this.siteUrl) headers['http-referer'] = this.siteUrl;
    const r = await httpRequest({
      url: `${this.baseUrl}/chat/completions`, headers, body, timeoutMs: this.timeoutMs,
      fetchImpl: this.fetchImpl, provider: this.name, model, secrets: [this.apiKey],
    });
    if (!r.ok) throw this.#mapError(r.status, r.json?.error, r, model);
    if (r.json?.error) throw this.#mapError(Number(r.json.error.code) || 502, r.json.error, r, model);

    const ctx = { provider: this.name, model };
    const returned = r.json?.model;
    if (returned && returned !== model && !String(returned).endsWith(':free')) {
      throw new AiError(KINDS.CONFIG, `OpenRouter answered with non-free model "${returned}" instead of "${model}"; discarding the result.`, ctx);
    }
    const choice = r.json?.choices?.[0];
    if (!choice) throw new AiError(KINDS.INVALID_RESPONSE, 'OpenRouter returned no choices.', ctx);
    if (choice.finish_reason === 'error') throw new AiError(KINDS.SERVER, 'Upstream provider reported an error mid-generation.', ctx);
    const content = choice.message?.content;
    const text = Array.isArray(content) ? content.map((p) => p.text ?? '').join('') : content;
    if (!text) throw new AiError(KINDS.INVALID_RESPONSE, 'OpenRouter returned empty content.', ctx);
    const u = r.json.usage ?? {};
    return {
      text, model, truncated: choice.finish_reason === 'length',
      usage: { promptTokens: u.prompt_tokens ?? null, outputTokens: u.completion_tokens ?? null, totalTokens: u.total_tokens ?? null },
    };
  }

  #mapError(status, err, r, model) {
    const ctx = { provider: this.name, model, status };
    const apiMsg = redact(err?.message ?? r.text?.slice(0, 300) ?? '', [this.apiKey]);
    const msg = `OpenRouter HTTP ${status}: ${apiMsg}`;
    if (status === 401) return new AiError(KINDS.AUTH, `${msg} (check OPENROUTER_API_KEY)`, ctx);
    if (status === 402) return new AiError(KINDS.QUOTA, `${msg} (this tool never uses paid models; the free allowance is exhausted)`, ctx);
    if (status === 403) return new AiError(/moderation|flagged/i.test(apiMsg) ? KINDS.BLOCKED : KINDS.AUTH, msg, ctx);
    if (status === 408) return new AiError(KINDS.TIMEOUT, msg, ctx);
    if (status === 429) {
      const retryAfterMs = parseRetryAfter(r.headers);
      if (/per-day|daily|free-models-per-day/i.test(r.text ?? '')) return new AiError(KINDS.QUOTA, `${msg} (daily free-model limit reached)`, { ...ctx, retryAfterMs });
      return new AiError(KINDS.RATE_LIMIT, msg, { ...ctx, retryAfterMs });
    }
    if (status === 400 || status === 404 || status === 422) return new AiError(KINDS.BAD_REQUEST, msg, ctx);
    if (status >= 500) return new AiError(KINDS.SERVER, msg, ctx);
    return new AiError(KINDS.BAD_REQUEST, msg, ctx);
  }
}
