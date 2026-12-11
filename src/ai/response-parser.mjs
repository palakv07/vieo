// Turns model text into JSON, tolerating code fences, chatter around the JSON, and trailing commas.
import { AiError, KINDS } from './errors.mjs';

function stripFences(text) {
  const m = text.match(/```(?:json|JSON)?\s*\n?([\s\S]*?)```/);
  return m ? m[1] : text;
}

/** Find the first balanced {...} or [...] block, respecting strings. */
export function extractJsonBlock(text) {
  const start = text.search(/[\[{]/);
  if (start < 0) return null;
  const open = text[start];
  const close = open === '{' ? '}' : ']';
  let depth = 0, inStr = false, esc = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') inStr = true;
    else if (ch === open) depth++;
    else if (ch === close && --depth === 0) return text.slice(start, i + 1);
  }
  return null; // unbalanced: likely truncated output
}

export function parseJsonResponse(raw, ctx = {}) {
  if (typeof raw !== 'string' || !raw.trim()) {
    throw new AiError(KINDS.INVALID_RESPONSE, 'Model returned an empty response.', ctx);
  }
  const candidates = [raw.trim(), stripFences(raw).trim()];
  const block = extractJsonBlock(stripFences(raw));
  if (block) candidates.push(block);
  let lastErr;
  for (const c of candidates) {
    for (const attempt of [c, c.replace(/,\s*([}\]])/g, '$1')]) {
      try { return JSON.parse(attempt); } catch (e) { lastErr = e; }
    }
  }
  const truncated = !block && /[\[{]/.test(raw);
  throw new AiError(
    KINDS.INVALID_RESPONSE,
    `Model output was not valid JSON${truncated ? ' (looks truncated)' : ''}: ${lastErr?.message ?? 'parse error'}`,
    ctx);
}
