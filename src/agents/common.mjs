import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { render } from '../util/text.mjs';

const PROMPT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../prompts');
export const SYSTEM = 'You are a careful assistant inside an automated video-production pipeline. Follow the output format exactly. Never invent sources, URLs, statistics, quotes or facts; when unsure, say so within the allowed fields.';

const cache = new Map();
export function prompt(name, vars) {
  if (!cache.has(name)) cache.set(name, fs.readFileSync(path.join(PROMPT_DIR, `${name}.md`), 'utf8'));
  return render(cache.get(name), vars);
}

/** Structured call that records which provider answered, for the run log. */
export async function ask(ctx, run, step, args) {
  const r = await ctx.router.generateStructured({ system: SYSTEM, ...args });
  (run.log ??= []).push({ at: new Date().toISOString(), step, provider: r.provider, model: r.model, tokens: r.usage?.totalTokens ?? null });
  return r.data;
}

export const numbered = (arr) => arr.map((t, i) => `${i}: ${t}`).join('\n');
export const bullets = (arr, empty = '(none)') => (arr.length ? arr.map((x) => `- ${x}`).join('\n') : empty);
export const clip = (s, n) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
