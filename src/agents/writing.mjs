// Stages 4-6: script (grounded in fetched sources), fact check, style rotation.
import { buildSourcePack, searchWeb, fetchPage, rankPassages } from '../research/web.mjs';
import { prompt, ask, numbered, bullets, clip } from './common.mjs';
import { scriptSchema, claimsSchema, judgeSchema } from './schemas.mjs';
import { wordCount, normalize } from '../util/text.mjs';

export class NeedsReviewError extends Error { constructor(m) { super(m); this.name = 'NeedsReviewError'; } }

// ---------- script -----------------------------------------------------------

function sourcesForPrompt(sources, topic) {
  if (!sources.length) return '(No sources could be retrieved. Write only widely known, uncontroversial statements and avoid specific numbers, dates and records.)';
  let budget = 14000; const out = [];
  for (const s of sources) {
    const best = rankPassages(s.text, topic, { limit: 3, size: 600 }).map((p) => p.passage);
    const body = (best.length ? best : [s.text.slice(0, 700)]).join(' … ');
    const block = `[${s.id}] ${s.title} (${s.url})\n${clip(body, 1800)}`;
    if (block.length > budget) break;
    budget -= block.length; out.push(block);
  }
  return out.join('\n\n');
}

export function checkScriptShape(script, rules) {
  const lines = script.lines.map((l) => l.text);
  const words = wordCount(lines.join(' '));
  if (lines.length < rules.minLines || lines.length > rules.maxLines) return `has ${lines.length} lines; need ${rules.minLines}-${rules.maxLines}`;
  if (words < rules.minWords || words > rules.maxWords) return `has ${words} words; need ${rules.minWords}-${rules.maxWords}`;
  return null;
}

async function writeScript(ctx, run, feedback = '') {
  const s = ctx.cfg.script; const st = run.data.strategy;
  const out = await ask(ctx, run, 'script', {
    prompt: prompt('script', {
      voice: ctx.cfg.channel.voice, topic: st.topic, angle: st.angle, hook: st.hook || '(none)', guide: s.guide,
      lessons: bullets(ctx.store.lessons.get().map((l) => l.rule)),
      minLines: s.minLines, maxLines: s.maxLines, minWords: s.minWords, maxWords: s.maxWords,
      sources: sourcesForPrompt(run.data.sources ?? [], `${st.topic} ${st.angle}`), feedback,
    }),
    schema: scriptSchema, temperature: 0.8, maxOutputTokens: 4000, check: (d) => checkScriptShape(d, s),
  });
  const known = new Set((run.data.sources ?? []).map((x) => x.id));
  out.lines = out.lines.map((l) => ({ text: l.text.trim(), sources: (l.sources ?? []).filter((id) => known.has(id)) }));
  run.data.script = out;
  return out;
}

export async function scriptStep(ctx, run) {
  const st = run.data.strategy;
  if (!st) throw new Error('No strategy found; run the "strategy" step first.');
  const pack = await buildSourcePack(st.searchQueries, { fetchImpl: ctx.fetchImpl, logger: ctx.logger });
  run.data.sources = pack.sources.map((s) => ({ ...s, text: s.text.slice(0, 20000) }));
  run.data.sourceFailures = [...pack.failures.map((f) => `${f.url}: ${f.error}`), ...pack.searchErrors];
  if (!pack.sources.length) ctx.logger.warn('No web sources could be retrieved for this topic; the fact check will report claims as unverified.');
  const script = await writeScript(ctx, run);
  return `${script.lines.length} lines, ${wordCount(script.lines.map((l) => l.text).join(' '))} words, ${pack.sources.length} sources`;
}

// ---------- fact check ---------------------------------------------------------

function quoteInText(quote, text) {
  const q = normalize(quote);
  return q.length >= 12 && normalize(text).includes(q);
}

/**
 * Check a script against retrieved sources.
 * Guarantees: evidence URLs come from fetched pages (the model only picks a source id); every quote is
 * verified to occur in that page's text; claims without verifiable evidence are never marked supported.
 */
export async function factCheckScript(ctx, run, { lines, sources: initial = [], strictNumbers = false }) {
  const pool = initial.map((s) => ({ ...s }));
  const retrievalErrors = [];
  const { claims } = await ask(ctx, run, 'factcheck-claims', {
    prompt: prompt('claims', { script: numbered(lines), max: 12 }), schema: claimsSchema, temperature: 0.1,
  });
  if (!claims.length) return { passed: true, claims: [], results: [], counts: { supported: 0, contradicted: 0, unsupported: 0, unverified: 0 }, sources: pool.map(({ text, ...r }) => r), retrievalErrors, note: 'No checkable factual claims were found.' };

  // Extra retrieval per claim (bounded): search, then download pages not already in the pool.
  const have = new Set(pool.map((s) => s.url));
  for (const c of claims.slice(0, 8)) {
    const { results, errors } = await searchWeb(c.searchQuery, { fetchImpl: ctx.fetchImpl });
    retrievalErrors.push(...errors.map((e) => `${c.searchQuery}: ${e}`));
    let added = 0;
    for (const r of results) {
      if (added >= 2 || have.has(r.url)) continue;
      try {
        const p = await fetchPage(r.url, { fetchImpl: ctx.fetchImpl });
        have.add(r.url); added++;
        pool.push({ id: `S${pool.length + 1}`, query: c.searchQuery, url: p.finalUrl, title: p.title, text: p.text.slice(0, 20000), fetchedAt: p.fetchedAt });
      } catch (e) { retrievalErrors.push(`${r.url}: ${e.message}`); }
    }
  }
  const byId = new Map(pool.map((s) => [s.id, s]));

  const withPassages = []; const unverified = [];
  for (const c of claims) {
    const hits = pool.flatMap((s) => rankPassages(s.text, `${c.claim} ${c.searchQuery}`, { limit: 2, size: 500 }).map((p) => ({ ...p, sourceId: s.id })))
      .sort((a, b) => b.score - a.score).slice(0, 4);
    (hits.length ? withPassages : unverified).push({ c, hits });
  }

  const judged = new Map();
  if (withPassages.length) {
    const items = withPassages.map(({ c, hits }) => `Claim ${c.id}: ${c.claim}\nPassages:\n${hits.map((h) => `  [${h.sourceId}] "${h.passage}"`).join('\n')}`).join('\n\n');
    const { verdicts } = await ask(ctx, run, 'factcheck-judge', { prompt: prompt('judge', { items }), schema: judgeSchema, temperature: 0, maxOutputTokens: 6000 });
    for (const v of verdicts) judged.set(v.claimId, v);
  }

  const results = claims.map((c) => {
    const base = { id: c.id, lineIndex: c.lineIndex, claim: c.claim };
    const hasDigits = /\d/.test(c.claim);
    const unv = (why) => ({ ...base, verdict: 'unverified', severity: strictNumbers && hasDigits ? 'major' : 'minor', evidence: [], correction: '', notes: why });
    if (unverified.some((u) => u.c.id === c.id)) return unv('No retrievable source text relevant to this claim.');
    const v = judged.get(c.id);
    if (!v) return unv('The model returned no verdict for this claim.');
    const evidence = (v.evidence ?? []).flatMap((e) => {
      const src = byId.get(e.sourceId);
      return src && quoteInText(e.quote, src.text) ? [{ sourceId: src.id, url: src.url, title: src.title, quote: e.quote }] : [];
    });
    const dropped = (v.evidence ?? []).length - evidence.length;
    const note = dropped ? `${dropped} cited quote(s) could not be found in the fetched page and were discarded.` : '';
    if ((v.verdict === 'supported' || v.verdict === 'contradicted') && !evidence.length) return unv(`Model said "${v.verdict}" but gave no verifiable evidence. ${note}`);
    if (v.verdict === 'supported') return { ...base, verdict: 'supported', severity: 'none', evidence, correction: '', notes: note };
    if (v.verdict === 'contradicted') return { ...base, verdict: 'contradicted', severity: 'major', evidence, correction: v.correction ?? '', notes: note };
    return { ...base, verdict: 'unsupported', severity: v.severity === 'major' ? 'major' : 'minor', evidence, correction: v.correction ?? '', notes: note };
  });

  const counts = { supported: 0, contradicted: 0, unsupported: 0, unverified: 0 };
  results.forEach((r) => counts[r.verdict]++);
  return {
    passed: !results.some((r) => r.severity === 'major'), claims, results, counts,
    sources: pool.map(({ text, ...rest }) => rest), retrievalErrors,
  };
}

const feedbackFor = (fc) => 'The previous draft failed fact-checking. Fix these problems and keep everything else:\n' +
  fc.results.filter((r) => r.severity === 'major').map((r) => `- Line ${r.lineIndex}: "${r.claim}" -> ${r.verdict}. ${r.correction ? `Grounded correction: ${r.correction}.` : 'Remove or rephrase the claim so it matches the sources.'}`).join('\n');

export async function factcheckStep(ctx, run, { accept = false } = {}) {
  const max = ctx.cfg.script.maxRewrites;
  let rewrites = 0, fc;
  for (;;) {
    const lines = run.data.script.lines.map((l) => l.text);
    fc = await factCheckScript(ctx, run, { lines, sources: run.data.sources ?? [], strictNumbers: !!ctx.cfg.script.strictNumbers });
    run.data.factcheck = { ...fc, rewrites, checkedAt: new Date().toISOString() };
    if (fc.passed) break;
    if (rewrites >= max) break;
    rewrites++;
    ctx.logger.info(`Fact check found major problems; rewriting (${rewrites}/${max}).`);
    await writeScript(ctx, run, feedbackFor(fc));
  }
  if (!fc.passed && !accept) {
    run.data.factcheck.status = 'needs_review';
    throw new NeedsReviewError(`Fact check still reports major problems after ${rewrites} rewrite(s). Review data/runs/${run.id}.json (data.factcheck), edit the script, then run: node vieo.mjs step factcheck --accept`);
  }
  run.data.factcheck.status = fc.passed ? 'passed' : 'accepted_by_user';
  const c = fc.counts;
  return `${fc.passed ? 'passed' : 'ACCEPTED WITH MAJOR FLAGS'}: ${c.supported} supported, ${c.contradicted} contradicted, ${c.unsupported} unsupported, ${c.unverified} unverified (${rewrites} rewrite(s))`;
}

// ---------- style ------------------------------------------------------------------

export async function styleStep(ctx, run) {
  const used = ctx.store.contentMap.get().map((c) => c.style).filter(Boolean);
  const styles = ctx.cfg.styles;
  const count = (s) => used.filter((u) => u === s).length;
  const chosen = [...styles].sort((a, b) => count(a) - count(b) || styles.indexOf(a) - styles.indexOf(b))[0];
  run.data.style = chosen;
  return `style: ${chosen}`;
}
