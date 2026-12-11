// Controlled filesystem access. Every write the pipeline performs goes through here.
//  - only paths under explicitly approved directories (default: data/, output/, tmp/)
//  - no absolute paths, drive letters, UNC paths, "..", NUL bytes, or reserved Windows names
//  - symlink escapes are detected via realpath of the nearest existing ancestor
//  - only approved file extensions can be written
import fs from 'node:fs';
import path from 'node:path';

const DEFAULT_EXT = ['.json', '.txt', '.md', '.mp4', '.wav', '.mp3', '.png', '.jpg', '.jpeg', '.srt', '.vtt', '.log', '.ass'];
const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

export class PathError extends Error { constructor(m) { super(m); this.name = 'PathError'; } }

export function createFsGuard({ root = process.cwd(), allowedDirs = ['data', 'output', 'tmp'], allowedExt = DEFAULT_EXT } = {}) {
  const rootAbs = fs.realpathSync(path.resolve(root));
  const allowedAbs = allowedDirs.map((d) => path.join(rootAbs, d));

  function nearestRealAncestor(p) {
    let cur = p;
    while (!fs.existsSync(cur)) {
      const parent = path.dirname(cur);
      if (parent === cur) break;
      cur = parent;
    }
    return fs.realpathSync(cur);
  }

  /** Resolve a project-relative path, or throw PathError. */
  function resolve(rel) {
    if (typeof rel !== 'string' || !rel.trim()) throw new PathError('Empty path.');
    if (rel.includes('\0')) throw new PathError('Path contains a NUL byte.');
    if (path.isAbsolute(rel) || /^[a-zA-Z]:/.test(rel) || rel.startsWith('\\\\') || rel.startsWith('//')) {
      throw new PathError(`Absolute paths are not allowed: ${rel}`);
    }
    const parts = rel.split(/[\\/]+/).filter(Boolean);
    if (parts.some((p) => p === '..')) throw new PathError(`Path traversal is not allowed: ${rel}`);
    if (parts.some((p) => RESERVED.test(p) || /[<>:"|?*]/.test(p))) throw new PathError(`Unsafe path segment in: ${rel}`);
    const abs = path.resolve(rootAbs, ...parts);
    const inside = allowedAbs.find((a) => abs === a || abs.startsWith(a + path.sep));
    if (!inside) throw new PathError(`Writes are restricted to: ${allowedDirs.join(', ')}/ (got ${rel})`);
    const real = nearestRealAncestor(abs);
    if (!(real === rootAbs || real.startsWith(rootAbs + path.sep))) throw new PathError(`Path escapes the project via a link: ${rel}`);
    const realAllowed = allowedAbs.some((a) => real === a || real.startsWith(a + path.sep) || a.startsWith(real + path.sep) || a === real);
    if (!realAllowed) throw new PathError(`Path resolves outside approved directories: ${rel}`);
    return abs;
  }

  function checkExt(abs) {
    const ext = path.extname(abs).toLowerCase();
    if (!allowedExt.includes(ext)) throw new PathError(`File type "${ext || '(none)'}" is not approved for writing.`);
  }

  return {
    root: rootAbs,
    resolve,
    mkdirp(rel) { const a = resolve(rel); fs.mkdirSync(a, { recursive: true }); return a; },
    exists(rel) { return fs.existsSync(resolve(rel)); },
    readText(rel) { return fs.readFileSync(resolve(rel), 'utf8'); },
    readJson(rel, fallback) {
      const a = resolve(rel);
      if (!fs.existsSync(a)) { if (fallback !== undefined) return structuredClone(fallback); throw new PathError(`Missing file: ${rel}`); }
      return JSON.parse(fs.readFileSync(a, 'utf8'));
    },
    /** Atomic write: temp file + rename, so a crash never leaves half-written state. */
    writeFile(rel, data) {
      const a = resolve(rel); checkExt(a);
      fs.mkdirSync(path.dirname(a), { recursive: true });
      const tmp = `${a}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, data);
      fs.renameSync(tmp, a);
      return a;
    },
    writeJson(rel, obj) { return this.writeFile(rel, JSON.stringify(obj, null, 2) + '\n'); },
    copyIn(srcAbs, rel) { // copy an externally produced file (e.g. renderer output) into an approved dir
      const a = resolve(rel); checkExt(a);
      fs.mkdirSync(path.dirname(a), { recursive: true });
      fs.copyFileSync(srcAbs, a); return a;
    },
    list(rel) { const a = resolve(rel); return fs.existsSync(a) ? fs.readdirSync(a) : []; },
  };
}
