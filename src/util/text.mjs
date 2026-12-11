export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const wordCount = (s) => (String(s).trim().match(/\S+/g) ?? []).length;
export const normalize = (s) => String(s).toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
export const slug = (s) => normalize(s).replace(/\s+/g, '-').slice(0, 60) || 'untitled';

export function jaccard(a, b) {
  const A = new Set(normalize(a).split(' ').filter(Boolean)), B = new Set(normalize(b).split(' ').filter(Boolean));
  if (!A.size || !B.size) return 0;
  let inter = 0; for (const x of A) if (B.has(x)) inter++;
  return inter / (A.size + B.size - inter);
}

export function median(nums) {
  const a = nums.filter(Number.isFinite).sort((x, y) => x - y);
  if (!a.length) return 0;
  const m = a.length >> 1;
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
}

/** "1.2M views", "15K", "3,421 views", "2 lakh" -> number. Returns null if unparsable. */
export function parseCount(text) {
  if (text == null) return null;
  const m = String(text).replace(/,/g, '').match(/([\d.]+)\s*([kmb]|lakh|crore)?/i);
  if (!m) return null;
  const n = parseFloat(m[1]);
  if (!Number.isFinite(n)) return null;
  const mult = { k: 1e3, m: 1e6, b: 1e9, lakh: 1e5, crore: 1e7 }[(m[2] || '').toLowerCase()] ?? 1;
  return Math.round(n * mult);
}

/** Greedy word wrap by character count. */
export function wrapText(text, maxChars) {
  const words = String(text).split(/\s+/).filter(Boolean);
  const lines = []; let cur = '';
  for (const w of words) {
    if (cur && (cur + ' ' + w).length > maxChars) { lines.push(cur); cur = w; }
    else cur = cur ? cur + ' ' + w : w;
  }
  if (cur) lines.push(cur);
  return lines;
}

export const todayId = (d = new Date()) => d.toISOString().slice(0, 10);

/** Render a {{var}} template; unknown variables are an error so prompts never ship with holes. */
export function render(template, vars) {
  return template.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (_, k) => {
    if (!(k in vars)) throw new Error(`Prompt variable "${k}" was not provided.`);
    const v = vars[k];
    return typeof v === 'string' ? v : JSON.stringify(v, null, 2);
  });
}
