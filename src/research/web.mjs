// Free web research primitives: fetch pages, extract text, search without any paid API.
// Everything returned carries a real URL that was actually retrieved; nothing is invented.
import { normalize } from '../util/text.mjs';

const UA = 'Mozilla/5.0 (compatible; vieo-research/0.1; +local-tool)';
const STOP = new Set('the a an and or of to in on for with is are was were be been it its this that as at by from not but if then than so such which who whom their his her they we you i he she them our your can could would should may might will do does did has have had into over about after before between also more most other some any'.split(' '));

export function decodeEntities(s) {
  return s.replace(/&(#x?[0-9a-f]+|amp|lt|gt|quot|apos|nbsp|mdash|ndash|hellip|rsquo|lsquo|rdquo|ldquo);/gi, (m, e) => {
    const t = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', mdash: '—', ndash: '–', hellip: '…', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“' }[e.toLowerCase()];
    if (t) return t;
    const code = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : m;
  });
}

export function htmlToText(html) {
  let h = html.replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|svg|nav|header|footer|aside|form|iframe)\b[\s\S]*?<\/\1>/gi, ' ');
  const main = h.match(/<(article|main)\b[^>]*>([\s\S]*?)<\/\1>/i);
  if (main && main[2].length > 800) h = main[2];
  h = h.replace(/<\/(p|div|li|h[1-6]|tr|br|section)>/gi, '\n').replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, ' ');
  return decodeEntities(h).replace(/[ \t\f\v\u00a0]+/g, ' ').replace(/\s*\n\s*/g, '\n').replace(/\n{2,}/g, '\n').trim();
}

export function extractTitle(html) {
  const m = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  return m ? decodeEntities(m[1]).replace(/\s+/g, ' ').trim() : '';
}

/** Reject non-http(s) URLs and obvious local/private targets (URLs come from search results). */
export function assertPublicHttpUrl(u) {
  let url;
  try { url = new URL(u); } catch { throw new Error(`Invalid URL: ${u}`); }
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error(`Only http(s) URLs are allowed: ${u}`);
  const h = url.hostname.toLowerCase();
  if (h === 'localhost' || h.endsWith('.local') || h.endsWith('.internal') ||
      /^(127\.|10\.|192\.168\.|169\.254\.|0\.)/.test(h) || /^172\.(1[6-9]|2\d|3[01])\./.test(h) || h === '[::1]' || h.startsWith('[fc') || h.startsWith('[fd')) {
    throw new Error(`Refusing to fetch a local/private address: ${u}`);
  }
  return url;
}

export async function fetchPage(url, { fetchImpl = fetch, timeoutMs = 20000, maxChars = 60000 } = {}) {
  assertPublicHttpUrl(url);
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, { headers: { 'user-agent': UA, accept: 'text/html,text/plain;q=0.9,*/*;q=0.1' }, signal: ctrl.signal, redirect: 'follow' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const type = res.headers.get('content-type') || '';
    if (!/text\/(html|plain)|application\/xhtml/.test(type)) throw new Error(`Unsupported content type "${type}"`);
    const raw = (await res.text()).slice(0, 2_000_000);
    const text = /text\/plain/.test(type) ? raw : htmlToText(raw);
    if (text.length < 200) throw new Error('Page has too little readable text (possibly JavaScript-only or blocked)');
    return { url, finalUrl: res.url || url, title: extractTitle(raw) || url, text: text.slice(0, maxChars), fetchedAt: new Date().toISOString() };
  } catch (e) {
    throw new Error(e.name === 'AbortError' ? `Timed out after ${timeoutMs} ms` : e.message);
  } finally { clearTimeout(t); }
}

// ---- search (free, key-less) ------------------------------------------------

export function parseDuckDuckGo(html) {
  const out = [];
  const re = /<a[^>]+class="[^"]*result__a[^"]*"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>[\s\S]*?(?:<a[^>]+class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/a>)?/gi;
  let m;
  while ((m = re.exec(html)) && out.length < 12) {
    let href = decodeEntities(m[1]);
    if (href.startsWith('//')) href = 'https:' + href;
    try {
      const u = new URL(href);
      if (u.hostname.endsWith('duckduckgo.com') && u.searchParams.get('uddg')) href = u.searchParams.get('uddg');
    } catch { continue; }
    if (!/^https?:\/\//.test(href) || /duckduckgo\.com\/y\.js/.test(href)) continue; // skip ads
    out.push({ title: decodeEntities(m[2].replace(/<[^>]+>/g, '')).trim(), url: href, snippet: decodeEntities((m[3] || '').replace(/<[^>]+>/g, '')).trim(), source: 'duckduckgo' });
  }
  return out;
}

async function searchDuckDuckGo(q, { fetchImpl, timeoutMs }) {
  const ctrl = new AbortController(); const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetchImpl(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(q)}`, { headers: { 'user-agent': UA }, signal: ctrl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const html = await res.text();
    const results = parseDuckDuckGo(html);
    if (!results.length) throw new Error('no results parsed (rate-limited, CAPTCHA, or layout changed)');
    return results;
  } finally { clearTimeout(t); }
}

async function searchWikipedia(q, { fetchImpl, timeoutMs }) {
  const ctrl = new AbortController(); const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const url = `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(q)}&srlimit=5&format=json&origin=*`;
    const res = await fetchImpl(url, { headers: { 'user-agent': UA }, signal: ctrl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const j = await res.json();
    return (j.query?.search ?? []).map((r) => ({
      title: r.title, url: `https://en.wikipedia.org/wiki/${encodeURIComponent(r.title.replace(/ /g, '_'))}`,
      snippet: decodeEntities((r.snippet || '').replace(/<[^>]+>/g, '')), source: 'wikipedia',
    }));
  } finally { clearTimeout(t); }
}

/** Search with every free backend; returns { results, errors }. Never throws for backend failures. */
export async function searchWeb(query, { fetchImpl = fetch, timeoutMs = 15000, limit = 8 } = {}) {
  const results = []; const errors = [];
  for (const [name, fn] of [['duckduckgo', searchDuckDuckGo], ['wikipedia', searchWikipedia]]) {
    try { results.push(...await fn(query, { fetchImpl, timeoutMs })); }
    catch (e) { errors.push(`${name}: ${e.message}`); }
  }
  const seen = new Set();
  const dedup = results.filter((r) => { const k = r.url.replace(/[#?].*$/, '').replace(/\/$/, ''); if (seen.has(k)) return false; seen.add(k); return true; });
  return { results: dedup.slice(0, limit), errors };
}

// ---- passages ---------------------------------------------------------------

export function tokens(s) { return normalize(s).split(' ').filter((w) => w.length > 2 && !STOP.has(w)); }

/** Split text into ~size-char passages on sentence boundaries. */
export function splitPassages(text, size = 500) {
  const sentences = text.replace(/\n+/g, ' ').split(/(?<=[.!?])\s+/);
  const out = []; let cur = '';
  for (const s of sentences) {
    if (cur && cur.length + s.length > size) { out.push(cur.trim()); cur = ''; }
    cur += s + ' ';
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

export function rankPassages(text, query, { limit = 3, size = 500 } = {}) {
  const q = new Set(tokens(query));
  if (!q.size) return [];
  return splitPassages(text, size)
    .map((p) => { const pt = new Set(tokens(p)); let hit = 0; for (const w of q) if (pt.has(w)) hit++; return { passage: p, score: hit / q.size }; })
    .filter((x) => x.score > 0.2).sort((a, b) => b.score - a.score).slice(0, limit);
}

/**
 * Search and download pages for a set of queries. Returns a source pack whose entries are only
 * pages that were really fetched; failures are listed separately and never turned into sources.
 */
export async function buildSourcePack(queries, { fetchImpl = fetch, maxPages = 6, perQuery = 3, logger } = {}) {
  const sources = []; const failures = []; const searchErrors = []; const seen = new Set();
  for (const q of queries) {
    const { results, errors } = await searchWeb(q, { fetchImpl });
    searchErrors.push(...errors.map((e) => `${q}: ${e}`));
    let taken = 0;
    for (const r of results) {
      if (sources.length >= maxPages || taken >= perQuery) break;
      if (seen.has(r.url)) continue; seen.add(r.url);
      try {
        const page = await fetchPage(r.url, { fetchImpl });
        sources.push({ id: `S${sources.length + 1}`, query: q, url: page.finalUrl, title: page.title, snippet: r.snippet, text: page.text, fetchedAt: page.fetchedAt });
        taken++;
      } catch (e) { failures.push({ url: r.url, error: e.message }); logger?.debug?.(`fetch failed ${r.url}: ${e.message}`); }
    }
  }
  return { sources, failures, searchErrors };
}
