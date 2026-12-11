// Project configuration (vieo.config.json) merged over safe defaults.
import fs from 'node:fs';
import path from 'node:path';

export const DEFAULTS = {
  channel: { name: 'My Channel', niche: 'general knowledge', audience: 'curious viewers', voice: 'friendly, concise, plain language' },
  research: {
    mode: 'auto',              // auto | api | browser | manual
    multiplier: 3,             // an outlier has views >= multiplier x the channel's median
    maxOutliers: 15, lookbackVideos: 15, maxSearches: 4,
    searches: [], channels: [], showBrowser: false,
    manualOutliers: [],        // [{ title, url, channel, views, channelMedian }]
  },
  script: { minLines: 12, maxLines: 16, minWords: 170, maxWords: 210, maxRewrites: 2, guide: 'Open with the hook. One idea per line. Last line should flow back into the first (a loop).' },
  styles: ['clean-dark', 'neon', 'chapters'],
  video: {
    width: 1080, height: 1920, fps: 30,
    tts: 'auto',               // auto | sapi (Windows built-in voices) | none
    voice: '', musicFile: '', musicVolume: 0.12, fontFile: '',
    wordsPerSecond: 2.6, maxRepairAttempts: 2, maxFrameCheckRounds: 2,
  },
  publish: { postTime: '18:00', utcOffset: '+00:00', privacy: 'scheduled', categoryId: '28', madeForKids: false, language: 'en' },
  reply: { autoPost: false, keyword: '', guideLink: '', voice: '', maxPerTick: 20 },
  analytics: { evaluateAfterDays: 3, hitMultiplier: 3, flopMultiplier: 0.5 },
  telegram: { pollSeconds: 3, editTimeoutMinutes: 60 },
};

function merge(base, over) {
  if (Array.isArray(base) || typeof base !== 'object' || base === null) return over === undefined ? base : over;
  const out = { ...base };
  for (const [k, v] of Object.entries(over ?? {})) out[k] = k in base ? merge(base[k], v) : v;
  return out;
}

export function validateProjectConfig(c) {
  const errs = [];
  if (!(c.research.multiplier > 1)) errs.push('research.multiplier must be > 1');
  if (c.script.minLines > c.script.maxLines) errs.push('script.minLines must be <= script.maxLines');
  if (c.script.minWords > c.script.maxWords) errs.push('script.minWords must be <= script.maxWords');
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(c.publish.postTime)) errs.push('publish.postTime must be HH:MM (24h)');
  if (!/^[+-]\d\d:\d\d$/.test(c.publish.utcOffset)) errs.push('publish.utcOffset must look like +05:30');
  if (!['auto', 'api', 'browser', 'manual'].includes(c.research.mode)) errs.push('research.mode must be auto|api|browser|manual');
  if (!['auto', 'sapi', 'none'].includes(c.video.tts)) errs.push('video.tts must be auto|sapi|none');
  if (!(c.styles?.length)) errs.push('styles must list at least one style');
  if (errs.length) throw new Error('Invalid vieo.config.json:\n  - ' + errs.join('\n  - '));
  return c;
}

export function loadProjectConfig(file = path.resolve(process.cwd(), 'vieo.config.json')) {
  let user = {};
  if (fs.existsSync(file)) {
    try { user = JSON.parse(fs.readFileSync(file, 'utf8')); }
    catch (e) { throw new Error(`vieo.config.json is not valid JSON: ${e.message}`); }
  }
  return validateProjectConfig(merge(DEFAULTS, user));
}
