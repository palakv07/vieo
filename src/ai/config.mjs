// Loads .env (tiny parser, no dependency) and validates AI configuration.
import fs from 'node:fs';
import path from 'node:path';
import { ConfigError } from './errors.mjs';

export function parseDotenv(text) {
  const out = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq < 1) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    } else {
      const hash = val.search(/\s#/);
      if (hash >= 0) val = val.slice(0, hash).trim();
    }
    out[key] = val;
  }
  return out;
}

/** Load `.env` into process.env without overriding variables that are already set. */
export function loadEnvFile(file = path.resolve(process.cwd(), '.env'), env = process.env) {
  if (!fs.existsSync(file)) return false;
  const parsed = parseDotenv(fs.readFileSync(file, 'utf8'));
  for (const [k, v] of Object.entries(parsed)) if (env[k] === undefined || env[k] === '') env[k] = v;
  return true;
}

const PROVIDERS = ['gemini', 'openrouter'];

function int(env, key, def, { min = 0, max = Infinity } = {}) {
  const raw = env[key];
  if (raw === undefined || raw === '') return def;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new ConfigError(`${key} must be an integer between ${min} and ${max} (got "${raw}").`);
  }
  return n;
}

export function loadAiConfig(env = process.env) {
  const primary = (env.AI_PRIMARY_PROVIDER || 'gemini').toLowerCase();
  const fallbackRaw = env.AI_FALLBACK_PROVIDER === undefined ? 'openrouter' : env.AI_FALLBACK_PROVIDER;
  const fallback = fallbackRaw.toLowerCase();

  if (!PROVIDERS.includes(primary)) throw new ConfigError(`AI_PRIMARY_PROVIDER must be one of: ${PROVIDERS.join(', ')}.`);
  if (fallback && fallback !== 'none' && !PROVIDERS.includes(fallback)) {
    throw new ConfigError(`AI_FALLBACK_PROVIDER must be one of: ${PROVIDERS.join(', ')}, or "none".`);
  }
  if (fallback === primary) throw new ConfigError('AI_FALLBACK_PROVIDER must differ from AI_PRIMARY_PROVIDER.');

  // Paid models are deliberately unsupported. The variable exists so the policy is visible and explicit.
  const allowPaid = (env.AI_ALLOW_PAID_MODELS ?? 'false').toLowerCase();
  if (allowPaid !== 'false') {
    throw new ConfigError('AI_ALLOW_PAID_MODELS must be "false". This project only supports free models.');
  }

  const openrouterModels = (env.OPENROUTER_MODEL || '').split(',').map((s) => s.trim()).filter(Boolean);
  for (const m of openrouterModels) assertFreeModelId(m);
  if (env.OPENROUTER_VISION_MODEL) assertFreeModelId(env.OPENROUTER_VISION_MODEL.trim());

  return {
    primary,
    fallback: !fallback || fallback === 'none' ? null : fallback,
    timeoutMs: int(env, 'AI_REQUEST_TIMEOUT_MS', 90000, { min: 1000, max: 600000 }),
    maxRetries: int(env, 'AI_MAX_RETRIES', 2, { min: 0, max: 5 }),
    gemini: {
      apiKey: env.GEMINI_API_KEY || '',
      model: env.GEMINI_MODEL || 'gemini-2.5-flash',
      baseUrl: env.GEMINI_BASE_URL || 'https://generativelanguage.googleapis.com/v1beta',
    },
    openrouter: {
      apiKey: env.OPENROUTER_API_KEY || '',
      models: openrouterModels,
      visionModel: (env.OPENROUTER_VISION_MODEL || '').trim() || null,
      baseUrl: env.OPENROUTER_BASE_URL || 'https://openrouter.ai/api/v1',
      siteUrl: env.OPENROUTER_SITE_URL || '',
      appName: env.OPENROUTER_APP_NAME || 'vieo',
    },
  };
}

/** A model id is accepted only if it carries OpenRouter's explicit ":free" suffix. */
export function assertFreeModelId(id) {
  if (!/^[^\s:]+\/[^\s:]+:free$/.test(id)) {
    throw new ConfigError(
      `OpenRouter model "${id}" is not an explicitly free model. Free model ids end in ":free" ` +
      `(for example "vendor/model-name:free"). Paid models are not supported.`);
  }
  return id;
}
