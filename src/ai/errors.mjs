// Typed errors for the AI layer. `kind` drives retry and fallback decisions.

export const KINDS = Object.freeze({
  CONFIG: 'config',            // missing/invalid configuration: never retried, never falls back
  BAD_REQUEST: 'bad_request',  // malformed request (HTTP 400/404/422): never retried, never falls back
  AUTH: 'auth',                // invalid key / permission: never retried, never falls back
  RATE_LIMIT: 'rate_limit',    // transient 429: retried with backoff, then falls back
  QUOTA: 'quota',              // free quota exhausted / payment required: no retry, falls back
  TIMEOUT: 'timeout',          // retried, then falls back
  NETWORK: 'network',          // retried, then falls back
  SERVER: 'server',            // HTTP 5xx: retried, then falls back
  INVALID_RESPONSE: 'invalid_response', // unparsable / schema-violating output: falls back
  BLOCKED: 'blocked',          // safety filter blocked the content: falls back
  UNSUPPORTED: 'unsupported',  // provider/model lacks the capability (e.g. vision): falls back
});

const RETRYABLE = new Set([KINDS.RATE_LIMIT, KINDS.TIMEOUT, KINDS.NETWORK, KINDS.SERVER]);
const FALLBACK = new Set([
  KINDS.RATE_LIMIT, KINDS.QUOTA, KINDS.TIMEOUT, KINDS.NETWORK, KINDS.SERVER,
  KINDS.INVALID_RESPONSE, KINDS.BLOCKED, KINDS.UNSUPPORTED,
]);

export class AiError extends Error {
  constructor(kind, message, { provider, model, status, retryAfterMs, cause } = {}) {
    super(message);
    this.name = 'AiError';
    this.kind = kind;
    this.provider = provider;
    this.model = model;
    this.status = status;
    this.retryAfterMs = retryAfterMs;
    if (cause) this.cause = cause;
  }
  get retryable() { return RETRYABLE.has(this.kind); }
  get fallbackEligible() { return FALLBACK.has(this.kind); }
}

export class ConfigError extends AiError {
  constructor(message) { super(KINDS.CONFIG, message); this.name = 'ConfigError'; }
}

export class AllProvidersFailedError extends Error {
  constructor(attempts) {
    const lines = attempts.map((a) => `  - ${a.provider}${a.model ? ` (${a.model})` : ''}: [${a.kind}] ${a.message}`);
    super(`All configured AI providers failed:\n${lines.join('\n')}`);
    this.name = 'AllProvidersFailedError';
    this.attempts = attempts;
  }
  /** True when every failure was a quota/rate-limit problem, so the caller can say "free quota exhausted". */
  get quotaExhausted() {
    return this.attempts.length > 0 &&
      this.attempts.every((a) => a.kind === KINDS.QUOTA || a.kind === KINDS.RATE_LIMIT);
  }
}

// ---- secret redaction -------------------------------------------------------
const PATTERNS = [
  /AIza[0-9A-Za-z_\-]{20,}/g,                 // Google API keys
  /sk-or-[A-Za-z0-9_\-]{10,}/g,               // OpenRouter keys
  /Bearer\s+[A-Za-z0-9._~+\/=\-]{8,}/gi,      // bearer tokens
  /([?&](?:key|api_key|access_token|client_secret|refresh_token)=)[^&\s"']+/gi,
  /\b\d{6,}:[A-Za-z0-9_\-]{30,}\b/g,          // Telegram bot tokens
  /ya29\.[0-9A-Za-z_\-]{20,}/g,               // Google OAuth access tokens
  /1\/\/[0-9A-Za-z_\-]{20,}/g,                // Google OAuth refresh tokens
];

export function redact(text, extraSecrets = []) {
  let out = String(text ?? '');
  for (const s of extraSecrets) {
    if (s && s.length >= 6) out = out.split(s).join('[REDACTED]');
  }
  for (const p of PATTERNS) {
    out = out.replace(p, (m, g1) => (g1 ? `${g1}[REDACTED]` : '[REDACTED]'));
  }
  return out;
}

/** Secrets currently present in process.env, for redaction of logs. */
export function envSecrets(env = process.env) {
  return ['GEMINI_API_KEY', 'OPENROUTER_API_KEY', 'YOUTUBE_API_KEY', 'YOUTUBE_CLIENT_SECRET',
    'YOUTUBE_REFRESH_TOKEN', 'TELEGRAM_BOT_TOKEN'].map((k) => env[k]).filter(Boolean);
}
