// Scene specification: the ONLY thing AI produces for video. Rendering is deterministic code.
import { SCENE_KINDS } from '../agents/schemas.mjs';
import { wrapText } from '../util/text.mjs';

export const MAX_ON_SCREEN = 90;

export function buildFallbackSpec({ title, lines, style, video, coverLineIndex = 0 }) {
  return {
    title, style, width: video.width, height: video.height, fps: video.fps, coverLineIndex,
    scenes: lines.map((narration, i) => ({ lineIndex: i, narration, text: narration.slice(0, MAX_ON_SCREEN), kind: 'statement', bigText: '', fontScale: 1 })),
  };
}

/** Merge AI scene suggestions into a spec. The narration always stays exactly the script line. */
export function mergeSceneSuggestions(spec, suggestions) {
  const byIdx = new Map(suggestions.map((s) => [s.lineIndex, s]));
  spec.scenes = spec.scenes.map((sc) => {
    const s = byIdx.get(sc.lineIndex);
    if (!s) return sc;
    const kind = SCENE_KINDS.includes(s.kind) ? s.kind : 'statement';
    const big = kind === 'number' && s.bigText && sc.narration.toLowerCase().includes(s.bigText.toLowerCase().replace(/[^\w%.]/g, '').slice(0, 6)) ? s.bigText.slice(0, 14) : '';
    return { ...sc, text: (s.text || sc.text).slice(0, MAX_ON_SCREEN), kind: big ? 'number' : kind === 'number' ? 'statement' : kind, bigText: big };
  });
  return spec;
}

const CLAMP = { fontScale: (v) => Math.min(1.2, Math.max(0.6, Number(v))) };

/**
 * Apply whitelisted patches. Returns { spec, applied, rejected }.
 * Unknown fields, out-of-range scenes and invalid values are rejected, never applied.
 */
export function applyPatches(spec, patches, allowed) {
  const next = structuredClone(spec); const applied = []; const rejected = [];
  for (const p of patches ?? []) {
    const sc = next.scenes[p.sceneIndex];
    const fail = (why) => rejected.push({ ...p, why });
    if (!sc) { fail('scene does not exist'); continue; }
    if (!allowed.includes(p.field)) { fail('field not allowed here'); continue; }
    let v = p.value;
    switch (p.field) {
      case 'fontScale': v = CLAMP.fontScale(v); if (!Number.isFinite(v)) { fail('not a number'); continue; } break;
      case 'kind': if (!SCENE_KINDS.includes(v)) { fail('invalid kind'); continue; } break;
      case 'text': case 'bigText': case 'narration':
        if (typeof v !== 'string') { fail('not a string'); continue; }
        v = v.replace(/[\u0000-\u001f]/g, ' ').trim();
        if (p.field === 'text' && (!v || v.length > MAX_ON_SCREEN + 20)) { fail('text empty or too long'); continue; }
        if (p.field === 'narration' && (!v || v.length > 400)) { fail('narration empty or too long'); continue; }
        if (p.field === 'bigText' && v.length > 14) { fail('bigText too long'); continue; }
        break;
      default: fail('unknown field'); continue;
    }
    sc[p.field] = v; applied.push(p);
  }
  return { spec: next, applied, rejected };
}

export function validateSpec(spec) {
  const errs = [];
  if (!spec?.scenes?.length) errs.push('no scenes');
  for (const [i, s] of (spec?.scenes ?? []).entries()) {
    if (!s.narration?.trim()) errs.push(`scene ${i}: empty narration`);
    if (!s.text?.trim()) errs.push(`scene ${i}: empty text`);
  }
  return errs;
}

export const STYLES = {
  'clean-dark': { bg: '0x0f172a', fg: 'white', accent: '0x38bdf8', bars: false, label: false },
  neon: { bg: '0x0a0014', fg: 'white', accent: '0xff2bd6', bars: true, label: false },
  chapters: { bg: '0x111827', fg: 'white', accent: '0xfbbf24', bars: false, label: true },
};
export const styleFor = (name) => STYLES[name] ?? STYLES['clean-dark'];

/** Layout: wrapped lines + font size so that text always fits the frame width. */
export function layoutText(text, width, baseSize) {
  let size = baseSize;
  for (let i = 0; i < 40; i++) {
    const maxChars = Math.max(6, Math.floor((width * 0.84) / (size * 0.58)));
    const lines = wrapText(text, maxChars);
    const widest = Math.max(...lines.map((l) => l.length), 1);
    if (widest * size * 0.58 <= width * 0.9 && lines.length <= 9) return { lines, size: Math.round(size) };
    size *= 0.92;
  }
  return { lines: wrapText(text, 12), size: Math.round(size) };
}
