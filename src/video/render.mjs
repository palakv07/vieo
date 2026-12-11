// Deterministic renderer: scene spec (+ optional narration audio) -> 1080x1920 MP4 using ffmpeg only.
import fs from 'node:fs';
import path from 'node:path';
import { ffmpeg, probe, findFont } from './ffmpeg.mjs';
import { synthesize, resolveTtsProvider } from './tts.mjs';
import { styleFor, layoutText, validateSpec } from './spec.mjs';
import { wordCount } from '../util/text.mjs';

const q = (s) => `'${String(s).replace(/'/g, "'\\''")}'`;

function sceneFilters(sc, spec, idx, total, dur, work) {
  const st = styleFor(spec.style);
  const W = spec.width, H = spec.height;
  const parts = [];
  let n = 0;
  const draw = (text, size, y, color) => {
    const f = `t${idx}_${n++}.txt`;
    fs.writeFileSync(path.join(work, f), text, 'utf8');
    // Anchor to the baseline: drawtext's own y is the top of THIS string's glyphs, so lines without
    // ascenders ("copper.") would otherwise drift upward relative to their neighbours.
    return `drawtext=fontfile=font.ttf:textfile=${f}:fontsize=${size}:fontcolor=${color}:x=(w-text_w)/2:y=${y + Math.round(size * 0.85)}-ascent:borderw=3:bordercolor=black@0.55`;
  };
  const block = (text, base, color, centerY) => {
    const { lines, size } = layoutText(text, W, base * (sc.fontScale || 1));
    const lh = Math.round(size * 1.28);
    const top = Math.round(centerY - (lines.length * lh) / 2);
    lines.forEach((l, i) => parts.push(draw(l, size, top + i * lh, color)));
    return { top, bottom: top + lines.length * lh, size };
  };
  if (st.bars) parts.push(`drawbox=x=0:y=0:w=iw:h=18:color=${st.accent}:t=fill`, `drawbox=x=0:y=ih-18:w=iw:h=18:color=${st.accent}:t=fill`);
  if (st.label) parts.push(draw(`PART ${idx + 1} / ${total}`, 44, 150, st.accent));
  if (sc.kind === 'number' && sc.bigText) {
    const big = block(sc.bigText, 190, st.accent, H * 0.36);
    block(sc.text, 60, st.fg, Math.max(big.bottom + 220, H * 0.58));
  } else {
    block(sc.text, 74, sc.kind === 'question' ? st.accent : st.fg, H * 0.5);
  }
  parts.push(`fade=t=in:st=0:d=0.25`);
  return parts.join(',');
}

/**
 * @param spec      validated scene spec
 * @param opts.workDir   absolute scratch directory (inside the approved tmp/ tree)
 * @param opts.outFile   absolute output path
 * @param opts.video     project video config
 * @returns { file, durationSec, scenes:[{start,end,duration}], narrated }
 */
export async function renderVideo(spec, { workDir, outFile, video, env = process.env, logger }) {
  const errs = validateSpec(spec);
  if (errs.length) throw new Error(`Invalid scene spec: ${errs.join('; ')}`);
  fs.mkdirSync(workDir, { recursive: true });
  fs.copyFileSync(findFont(env, video.fontFile), path.join(workDir, 'font.ttf'));
  const cacheDir = path.join(workDir, '..', 'tts-cache'); fs.mkdirSync(cacheDir, { recursive: true });
  const provider = resolveTtsProvider(video.tts);
  const st = styleFor(spec.style);
  const timings = []; let t = 0;
  const clips = [];

  for (const [i, sc] of spec.scenes.entries()) {
    let audio = null;
    if (provider !== 'none') audio = await synthesize({ text: sc.narration, provider, voice: video.voice, cacheDir, tmpDir: workDir });
    let dur;
    if (audio) { dur = (await probe(audio)).duration + 0.35; }
    else dur = Math.max(2.2, wordCount(sc.narration) / video.wordsPerSecond + 0.5);
    dur = Math.round(dur * 100) / 100;

    const vf = sceneFilters(sc, spec, i, spec.scenes.length, dur, workDir);
    const clip = `clip${i}.mp4`;
    const args = ['-f', 'lavfi', '-i', `color=c=${st.bg}:s=${spec.width}x${spec.height}:r=${spec.fps}:d=${dur}`];
    if (audio) args.push('-i', audio); else args.push('-f', 'lavfi', '-i', `anullsrc=r=44100:cl=stereo`);
    args.push('-vf', vf, '-af', audio ? 'apad,aresample=44100' : 'aresample=44100', '-t', String(dur),
      '-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', '-r', String(spec.fps), '-c:a', 'aac', '-ar', '44100', '-ac', '2', '-b:a', '160k', clip);
    await ffmpeg(args, { cwd: workDir });
    clips.push(clip);
    timings.push({ start: +t.toFixed(2), end: +(t + dur).toFixed(2), duration: dur }); t += dur;
    logger?.debug?.(`scene ${i + 1}/${spec.scenes.length} rendered (${dur}s)`);
  }

  fs.writeFileSync(path.join(workDir, 'list.txt'), clips.map((c) => `file ${q(c)}`).join('\n') + '\n');
  const joined = 'joined.mp4';
  await ffmpeg(['-f', 'concat', '-safe', '0', '-i', 'list.txt', '-c', 'copy', joined], { cwd: workDir });

  if (video.musicFile) {
    if (!fs.existsSync(video.musicFile)) throw new Error(`video.musicFile not found: ${video.musicFile}`);
    fs.copyFileSync(video.musicFile, path.join(workDir, 'music.bin'));
    await ffmpeg(['-i', joined, '-stream_loop', '-1', '-i', 'music.bin', '-filter_complex',
      `[1:a]volume=${video.musicVolume}[m];[0:a][m]amix=inputs=2:duration=first:dropout_transition=0[mx];[mx]volume=2[a]`,
      '-map', '0:v', '-map', '[a]', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '160k', '-shortest', 'final.mp4'], { cwd: workDir });
    fs.copyFileSync(path.join(workDir, 'final.mp4'), outFile);
  } else fs.copyFileSync(path.join(workDir, joined), outFile);

  const info = await probe(outFile);
  return { file: outFile, durationSec: +info.duration.toFixed(2), width: info.width, height: info.height, hasAudio: info.hasAudio, scenes: timings, narrated: provider !== 'none' };
}

/** Deterministic sanity checks on a rendered file. Returns a list of problems (empty = fine). */
export async function verifyRender(result, spec) {
  const p = []; const info = await probe(result.file);
  if (!info.hasVideo) p.push('no video stream');
  if (info.width !== spec.width || info.height !== spec.height) p.push(`unexpected size ${info.width}x${info.height}`);
  if (!info.hasAudio) p.push('no audio stream');
  if (info.duration < 5) p.push(`very short (${info.duration.toFixed(1)}s)`);
  if (info.duration > 180) p.push(`longer than 180s (${info.duration.toFixed(0)}s) - will not be a Short`);
  return p;
}

export async function extractFrame(videoFile, tSec, outFile) {
  await ffmpeg(['-ss', String(tSec), '-i', videoFile, '-frames:v', '1', '-q:v', '2', outFile]);
  return outFile;
}

/** One JPEG with a labelled thumbnail per scene (taken at each scene's midpoint). */
export async function makeContactSheet(videoFile, timings, workDir, outFile, env = process.env, fontFile = '') {
  fs.mkdirSync(workDir, { recursive: true });
  fs.copyFileSync(findFont(env, fontFile), path.join(workDir, 'font.ttf'));
  const frames = [];
  for (const [i, tm] of timings.entries()) {
    fs.writeFileSync(path.join(workDir, `lbl${i}.txt`), String(i), 'utf8');
    const f = `cs${String(i).padStart(3, '0')}.png`;
    await ffmpeg(['-ss', String((tm.start + tm.end) / 2), '-i', videoFile, '-frames:v', '1', '-vf',
      `scale=270:-2,drawtext=fontfile=font.ttf:textfile=lbl${i}.txt:fontsize=30:fontcolor=yellow:box=1:boxcolor=black@0.7:x=6:y=6`, f], { cwd: workDir });
    frames.push(f);
  }
  const cols = Math.min(6, frames.length), rows = Math.ceil(frames.length / cols);
  await ffmpeg(['-framerate', '1', '-i', 'cs%03d.png', '-vf', `tile=${cols}x${rows}:padding=6:color=black`, '-frames:v', '1', '-q:v', '3', 'sheet.jpg'], { cwd: workDir });
  fs.copyFileSync(path.join(workDir, 'sheet.jpg'), outFile);
  return outFile;
}
