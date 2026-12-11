// Shared HTTP plumbing for provider adapters: timeouts, network errors, redaction.
import { AiError, KINDS, redact } from './errors.mjs';

export async function httpRequest({ url, method = 'POST', headers = {}, body, timeoutMs, fetchImpl = fetch, provider, model, secrets = [] }) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  let res;
  try {
    res = await fetchImpl(url, {
      method,
      headers: { 'content-type': 'application/json', ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: ctrl.signal,
    });
  } catch (e) {
    clearTimeout(timer);
    if (e?.name === 'AbortError' || ctrl.signal.aborted) {
      throw new AiError(KINDS.TIMEOUT, `Request timed out after ${timeoutMs} ms.`, { provider, model });
    }
    throw new AiError(KINDS.NETWORK, `Network error: ${redact(e?.cause?.message || e?.message || e, secrets)}`, { provider, model, cause: e });
  }
  let text;
  try { text = await res.text(); }
  catch (e) {
    clearTimeout(timer);
    if (ctrl.signal.aborted) throw new AiError(KINDS.TIMEOUT, `Response body timed out after ${timeoutMs} ms.`, { provider, model });
    throw new AiError(KINDS.NETWORK, `Failed reading response: ${redact(e?.message, secrets)}`, { provider, model });
  }
  clearTimeout(timer);
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* non-JSON body */ }
  return { status: res.status, ok: res.ok, headers: res.headers, text, json };
}

export function parseRetryAfter(headers) {
  const v = headers?.get?.('retry-after');
  if (!v) return undefined;
  const secs = Number(v);
  if (Number.isFinite(secs)) return Math.max(0, secs * 1000);
  const when = Date.parse(v);
  return Number.isNaN(when) ? undefined : Math.max(0, when - Date.now());
}

export function imageToInline(img) {
  // img: { mimeType, data } where data is base64
  if (!img?.mimeType?.startsWith('image/') || typeof img.data !== 'string' || !img.data) {
    throw new AiError(KINDS.BAD_REQUEST, 'Image input needs { mimeType: "image/*", data: <base64> }.');
  }
  return img;
}
