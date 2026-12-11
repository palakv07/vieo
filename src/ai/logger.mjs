import { redact, envSecrets } from './errors.mjs';

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40, silent: 99 };

/** Logger that redacts secrets from every line. Writes to stderr so stdout stays clean for data. */
export function createLogger({ level = process.env.LOG_LEVEL || 'info', sink = (l) => process.stderr.write(l + '\n'), secrets } = {}) {
  const min = LEVELS[level] ?? LEVELS.info;
  const make = (name) => (...args) => {
    if (LEVELS[name] < min) return;
    const text = args.map((a) => (typeof a === 'string' ? a : a instanceof Error ? a.stack || a.message : JSON.stringify(a))).join(' ');
    sink(`[${name}] ${redact(text, secrets ?? envSecrets())}`);
  };
  return { debug: make('debug'), info: make('info'), warn: make('warn'), error: make('error') };
}

export const silentLogger = { debug() {}, info() {}, warn() {}, error() {} };
