import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';

export const hash = bytes => createHash('sha256').update(bytes).digest('hex');
export const roles = ['linux', 'windows'];
const extensions = {linux: ['.py', '.js', '.sh'], windows: ['.py', '.js', '.ps1']};
const maxInput = 32 * 1024 * 1024;
const excluded = new Set(('.git .svn .hg .aws .azure .gcloud .config .kube .ssh .gnupg .docker ' +
  '.codex .dsh .gemini node_modules .venv venv __pycache__ .pytest_cache private-evidence ' +
  '.vh3-state credentials credentials.json .npmrc .pypirc .netrc .git-credentials login-information.txt').split(' '));

export function relative(name) {
  if (typeof name !== 'string' || !name.length || name.length > 240 ||
      /[\\:\x00-\x1f<>"|?*]/.test(name) || name.split('/').some(p =>
        !p || p === '.' || p === '..' || /[. ]$/.test(p) ||
        /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/i.test(p))) {
    throw new Error('INVALID_RELATIVE_PATH');
  }
  return name;
}

export function skip(name) {
  return excluded.has(name.toLowerCase()) || /^\.env(?:\.|$)|^id_(rsa|dsa|ecdsa|ed25519)(?:\.|$)|\.(pem|pfx|p12|key|credential\.xml|kdbx)$/i.test(name);
}

export function spec(input,toolProject=false) {
  const {platform, entrypoint, arguments: args = [], artifacts = [], timeoutSeconds = 300,
    idempotencyKey = null} = input;
  if (Object.keys(input).some(k => !['platform','source','entrypoint','arguments','artifacts','timeoutSeconds','idempotencyKey'].includes(k))) {
    throw new Error('UNKNOWN_SUBMIT_FIELD');
  }
  if (!roles.includes(platform) || !(toolProject && relative(entrypoint)) && !extensions[platform].includes(path.posix.extname(relative(entrypoint)))) {
    throw new Error('UNSUPPORTED_PLATFORM_OR_ENTRY');
  }
  if (!Number.isInteger(timeoutSeconds) || timeoutSeconds < 1 || timeoutSeconds > 900 ||
      !Array.isArray(args) || args.length > 128 || args.some(a => typeof a !== 'string' || a.length > 4096 || a.includes('\0'))) {
    throw new Error('INVALID_ARGUMENTS_OR_TIMEOUT');
  }
  if (!Array.isArray(artifacts) || artifacts.length > 16 ||
      new Set(artifacts.map(a => relative(a).toLowerCase())).size !== artifacts.length ||
      artifacts.some(a => a.split('/').some(skip))) throw new Error('INVALID_ARTIFACTS');
  if (idempotencyKey !== null && (typeof idempotencyKey !== 'string' || !/^[a-z0-9._:-]{1,128}$/i.test(idempotencyKey))) {
    throw new Error('INVALID_IDEMPOTENCY_KEY');
  }
  return {platform, entrypoint, arguments: args, artifacts, timeoutSeconds, idempotencyKey};
}

// Capture as the submitting user. The worker never receives a host source path.
export async function capture(source, entrypoint, policy={}) {
  if (typeof source !== 'string' || !path.isAbsolute(source)) throw new Error('ABSOLUTE_SOURCE_REQUIRED');
  const root = path.resolve(source);
  if (root === path.parse(root).root || root.split(path.sep).some(skip)) throw new Error('UNSAFE_SOURCE_ROOT');
  for (let dir = root; dir !== path.dirname(dir); dir = path.dirname(dir)) {
    if (!(await fs.lstat(dir)).isDirectory()) throw new Error('SOURCE_DIRECTORY_OR_LINK');
  }
  const files = [];
  const seen = new Set();
  let total = 0;
  async function walk(dir, prefix) {
    for (const name of (await fs.readdir(dir)).sort()) {
      if (skip(name)) {
        if(policy.strict)throw new Error('EXCLUDED_INPUT');
        continue;
      }
      const rel = relative(prefix + name);
      const key = rel.normalize('NFC').toLowerCase();
      if (seen.has(key)) throw new Error('PATH_COLLISION');
      seen.add(key);
      if (seen.size > 16000) throw new Error('TOO_MANY_ENTRIES');
      const full = path.join(dir, name);
      const st = await fs.lstat(full, {bigint: true});
      if (st.isDirectory()) { await walk(full, rel + '/'); continue; }
      if (!st.isFile() || st.nlink !== 1n || st.size > BigInt(Math.min(policy.maxFile??maxInput,(policy.maxTotal??maxInput)-total)) || files.length >= (policy.maxFiles??4000)) {
        throw new Error('UNSAFE_FILE_OR_SNAPSHOT_LIMIT');
      }
      const file = await fs.open(full, 'r');
      try {
        const same = s => s.isFile() && s.dev === st.dev && s.ino === st.ino && s.nlink === 1n &&
          s.size === st.size && s.mtimeNs === st.mtimeNs && s.ctimeNs === st.ctimeNs;
        if (!same(await file.stat({bigint: true})) || path.relative(root, await fs.realpath(full)) !== path.relative(root, full)) {
          throw new Error('SOURCE_CHANGED');
        }
        const data = Buffer.alloc(Number(st.size));
        for (let offset = 0; offset < data.length;) {
          const {bytesRead} = await file.read(data, offset, data.length - offset, offset);
          if (!bytesRead) throw new Error('SOURCE_CHANGED');
          offset += bytesRead;
        }
        if (!same(await file.stat({bigint: true})) || !same(await fs.lstat(full, {bigint: true}))) throw new Error('SOURCE_CHANGED');
        files.push({path: rel, sha256: hash(data), content: data.toString('base64')});
        total += data.length;
      } finally { await file.close(); }
    }
  }
  await walk(root, '');
  if (!files.some(f => f.path === entrypoint)) throw new Error('ENTRYPOINT_NOT_CAPTURED');
  return files;
}

// Recheck the wire representation on the receiving side, including case collisions
// between directories and a file used as a parent. Never interpret an incoming host path.
export function verifySnapshot(files, entrypoint) {
  if (!Array.isArray(files) || files.length > 4000) throw new Error('SNAPSHOT_LIMIT');
  const names = new Map();
  let total = 0;
  for (const f of files) {
    const parts = relative(f.path).split('/');
    if (parts.some(skip) || typeof f.content !== 'string' || f.content.length > 4 * Math.ceil((maxInput - total) / 3)) {
      throw new Error('INVALID_SNAPSHOT');
    }
    for (let i = 1; i <= parts.length; ++i) {
      const rel = parts.slice(0, i).join('/');
      const key = rel.normalize('NFC').toLowerCase();
      const directory = i < parts.length;
      const previous = names.get(key);
      if (previous && (!directory || !previous.directory || previous.rel !== rel)) throw new Error('PATH_COLLISION');
      names.set(key, {rel, directory});
    }
    const bytes = Buffer.from(f.content, 'base64');
    total += bytes.length;
    if (total > maxInput || bytes.toString('base64') !== f.content || hash(bytes) !== f.sha256) throw new Error('SNAPSHOT_INTEGRITY');
  }
  if (!files.some(f => f.path === entrypoint)) throw new Error('ENTRYPOINT_NOT_CAPTURED');
}
