import { randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

export const HARNESS_ID_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;
export const MAX_FILE_BYTES = 8192;
export const MAX_SUBROOTS = 16;
export const MAX_SUBROOT_UTF8_BYTES = 256;
export const LEDGER_TARGET_MAX = 32;
export const LOCK_TIMEOUT_MS = 1500;
export const LOCK_STALE_MS = 5000;
export const KNOWN_HARNESSES = Object.freeze(['agy', 'codex', 'deepseek', 'opencode']);
export const MCP_APP_MIME = 'text/html;profile=mcp-app';

const REVISION_RE = /^[0-9a-f]{32}$/;
const RESERVED_WIN_NAME_RE = /^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/i;
const SENSITIVE_EXACT = new Set(
  ('.git .svn .hg .aws .azure .gcloud .config .kube .ssh .gnupg .docker ' +
   '.codex .dsh .gemini node_modules .venv venv __pycache__ .pytest_cache private-evidence ' +
   '.vh3-state credentials credentials.json .npmrc .pypirc .netrc .git-credentials login-information.txt').split(' ')
);

export function gateError(code, message = code) {
  return Object.assign(new Error(message), { code });
}

export function isSensitiveSegment(name) {
  if (typeof name !== 'string' || !name.length) return true;
  const lower = name.toLowerCase();
  if (SENSITIVE_EXACT.has(lower) || name.startsWith('.')) return true;
  if (/^\.env(?:\.|$)|^id_(rsa|dsa|ecdsa|ed25519)(?:\.|$)|\.(pem|pfx|p12|key|credential\.xml|kdbx)$/i.test(name)) return true;
  if (/^(secrets?|tokens?|passwords?|auth|login-information|credentials?|id_rsa|id_ed25519|private[-_]?key|(?:api|access|refresh)[-_]?(?:key|token))(\.|$)|\.(jks|keystore|p8|ppk|der|crt|cer)$/i.test(name)) return true;
  if (/^(?:mcp_config\.json|private[-_]evidence)$|(?:^|[-_.])(?:backups?|live[-_]candidate)$/i.test(name)) return true;
  return false;
}

export function parseHarnessArg(argv = []) {
  let harnessId = null;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--enable-mcp-app' || arg.startsWith('--enable-mcp-app=')) {
      throw gateError('INVALID_HARNESS_FLAG', 'UI capability bypass flags are not permitted');
    }
    if (arg === '--harness') {
      const value = argv[++i];
      if (!value || !HARNESS_ID_RE.test(value) || harnessId !== null) {
        throw gateError('INVALID_HARNESS_ID');
      }
      harnessId = value;
    } else if (arg.startsWith('--harness=')) {
      const value = arg.slice('--harness='.length);
      if (!value || !HARNESS_ID_RE.test(value) || harnessId !== null) {
        throw gateError('INVALID_HARNESS_ID');
      }
      harnessId = value;
    }
  }
  return harnessId;
}

export function isUiCapableClient(capabilities) {
  const ext = capabilities?.extensions?.['io.modelcontextprotocol/ui'];
  return !!ext && Array.isArray(ext.mimeTypes) && ext.mimeTypes.includes(MCP_APP_MIME);
}

export function defaultBaseDir() {
  const base = process.platform === 'win32'
    ? (process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'))
    : (process.env.XDG_STATE_HOME || path.join(os.homedir(), '.local', 'state'));
  return path.join(base, 'VirtualHypoV3-Harness');
}

export function gatePaths(harnessId, role, baseDir = defaultBaseDir()) {
  if (!HARNESS_ID_RE.test(harnessId ?? '')) throw gateError('INVALID_HARNESS_ID');
  if (!['linux', 'windows'].includes(role)) throw gateError('INVALID_PLATFORM');
  const rootDir = path.resolve(baseDir);
  const harnessDir = path.join(rootDir, harnessId);
  return {
    rootDir,
    harnessDir,
    file: path.join(harnessDir, `${role}.json`),
    lock: path.join(harnessDir, `${role}.lock`)
  };
}

function assertCleanPath(p, kind) {
  const resolved = path.resolve(p);
  const st = fs.lstatSync(resolved, { throwIfNoEntry: false });
  if (!st) return null;
  if (st.isSymbolicLink()) throw gateError('HARNESS_GATE_UNAVAILABLE', `Unsafe link: ${resolved}`);
  if (kind === 'dir' && !st.isDirectory()) throw gateError('HARNESS_GATE_UNAVAILABLE', `Expected directory: ${resolved}`);
  if (kind === 'file' && (!st.isFile() || st.nlink !== 1)) {
    throw gateError('HARNESS_GATE_UNAVAILABLE', `Unsafe file object: ${resolved}`);
  }
  const real = fs.realpathSync.native(resolved);
  if (real.toLowerCase() !== resolved.toLowerCase()) {
    throw gateError('HARNESS_GATE_UNAVAILABLE', `Reparse point in path: ${resolved}`);
  }
  return st;
}

export function assertNoReparseChain(baseDir, targetPath, expectFile = false) {
  const root = path.resolve(baseDir);
  const target = path.resolve(targetPath);
  const ancestors = [];
  for (let p = path.dirname(root); p !== path.dirname(p); p = path.dirname(p)) ancestors.unshift(p);
  for (const p of ancestors) assertCleanPath(p, 'dir');

  const rel = path.relative(root, target);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    throw gateError('HARNESS_GATE_UNAVAILABLE', 'Target outside harness base directory');
  }
  const segments = rel.split(path.sep);
  let cur = root;
  const rootStat = assertCleanPath(cur, 'dir');
  if (!rootStat && expectFile) return null;

  for (let i = 0; i < segments.length; i++) {
    cur = path.join(cur, segments[i]);
    const isLast = i === segments.length - 1;
    const st = assertCleanPath(cur, isLast && expectFile ? 'file' : 'dir');
    if (!st) {
      if (expectFile) return null;
      break;
    }
    if (isLast && expectFile) return st;
  }
  return null;
}

export function normalizeRelativeSubroot(input) {
  if (typeof input !== 'string') throw gateError('INVALID_SUBROOT');
  const trimmed = input.trim().replaceAll('\\', '/').replace(/\/+$/, '');
  if (!trimmed || Buffer.byteLength(trimmed, 'utf8') > MAX_SUBROOT_UTF8_BYTES) {
    throw gateError('INVALID_SUBROOT');
  }
  if (/^[a-zA-Z]:/.test(trimmed) || trimmed.startsWith('/') || /[\x00-\x1f<>:"|?*]/.test(trimmed)) {
    throw gateError('INVALID_SUBROOT');
  }
  const parts = trimmed.split('/');
  for (const part of parts) {
    if (!part || part === '.' || part === '..' || /[. ]$/.test(part) ||
        RESERVED_WIN_NAME_RE.test(part) || isSensitiveSegment(part)) {
      throw gateError('INVALID_SUBROOT');
    }
  }
  return parts.join('/');
}

function validateSubrootList(list) {
  if (!Array.isArray(list) || list.length > MAX_SUBROOTS) throw gateError('INVALID_SUBROOT');
  const seen = new Set();
  const normalized = [];
  for (const item of list) {
    const rel = normalizeRelativeSubroot(item);
    const key = rel.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      normalized.push(rel);
    }
  }
  return normalized;
}

function hitsGlobalExclusion(rel, globalExclude = []) {
  const relLower = rel.toLowerCase();
  return globalExclude.some(raw => {
    const ex = String(raw).replaceAll('\\', '/').replace(/^\/+|\/+$/g, '').toLowerCase();
    return ex && (relLower === ex || relLower.startsWith(ex + '/') || ex.startsWith(relLower + '/'));
  });
}

function resolveExistingSubrootDir(ownerReal, rel) {
  const parts = rel.split('/');
  let cur = ownerReal;
  for (const part of parts) {
    cur = path.join(cur, part);
    const st = fs.lstatSync(cur, { throwIfNoEntry: false });
    if (!st || st.isSymbolicLink() || !st.isDirectory()) return null;
    const real = fs.realpathSync.native(cur);
    if (real.toLowerCase() !== cur.toLowerCase()) return null;
    cur = real;
  }
  return cur;
}

export function validateSubrootsAgainstOwner(subroots, ownerPolicyValue) {
  const normalized = validateSubrootList(subroots);
  if (!ownerPolicyValue || !ownerPolicyValue.root) throw gateError('OWNER_CONTROL_UNAVAILABLE');
  const ownerBase = path.resolve(ownerPolicyValue.root);
  const ownerStat = fs.lstatSync(ownerBase, { throwIfNoEntry: false });
  if (!ownerStat || ownerStat.isSymbolicLink() || !ownerStat.isDirectory()) {
    throw gateError('OWNER_CONTROL_UNAVAILABLE');
  }
  const ownerReal = fs.realpathSync.native(ownerBase);
  for (const rel of normalized) {
    if (hitsGlobalExclusion(rel, ownerPolicyValue.exclude ?? [])) {
      throw gateError('OWNER_EXCLUDED', `Excluded by owner policy: ${rel}`);
    }
    const dir = resolveExistingSubrootDir(ownerReal, rel);
    if (!dir) throw gateError('HARNESS_SUBROOT_MISSING', `Subroot does not exist or is unsafe: ${rel}`);
  }
  return normalized;
}

function isPidDead(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return true;
  if (pid === process.pid) return false;
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return error?.code === 'ESRCH';
  }
}

function readPolicySafe(readOwnerPolicy) {
  if (typeof readOwnerPolicy !== 'function') return null;
  try {
    return readOwnerPolicy();
  } catch {
    return null;
  }
}

export function readGateState({ harnessId, role, formalDev = true, baseDir = defaultBaseDir(), readOwnerPolicy }) {
  const policy = readPolicySafe(readOwnerPolicy);
  if (!harnessId) {
    if (formalDev) {
      return {
        harness: null,
        role,
        formalDev: true,
        persisted: false,
        missingId: true,
        enabled: false,
        subroots: [],
        revision: null,
        updatedAt: null,
        blockCode: 'HARNESS_ID_REQUIRED',
        policy
      };
    }
    return {
      harness: null,
      role,
      formalDev: false,
      persisted: false,
      missingId: false,
      enabled: true,
      subroots: [],
      revision: null,
      updatedAt: null,
      blockCode: null,
      policy
    };
  }

  let paths;
  try {
    paths = gatePaths(harnessId, role, baseDir);
  } catch (error) {
    return {
      harness: harnessId,
      role,
      formalDev,
      persisted: false,
      missingId: false,
      enabled: false,
      subroots: [],
      revision: null,
      updatedAt: null,
      blockCode: 'HARNESS_GATE_UNAVAILABLE',
      error: error.code ?? error.message,
      policy
    };
  }

  try {
    const stat = assertNoReparseChain(paths.rootDir, paths.file, true);
    if (!stat) {
      return {
        harness: harnessId,
        role,
        formalDev,
        persisted: false,
        missingId: false,
        enabled: false,
        subroots: [],
        revision: null,
        updatedAt: null,
        blockCode: 'HARNESS_PAUSED',
        policy
      };
    }
    if (stat.size < 2 || stat.size > MAX_FILE_BYTES) {
      throw gateError('HARNESS_GATE_UNAVAILABLE', 'Gate file size out of range');
    }
    const raw = fs.readFileSync(paths.file, 'utf8');
    const doc = JSON.parse(raw);
    if (
      !doc || typeof doc !== 'object' || Array.isArray(doc) ||
      doc.version !== 1 || doc.harness !== harnessId || doc.role !== role ||
      typeof doc.enabled !== 'boolean' || !REVISION_RE.test(doc.revision) ||
      typeof doc.updatedAt !== 'string'
    ) {
      throw gateError('HARNESS_GATE_UNAVAILABLE', 'Invalid gate document shape');
    }
    const subroots = validateSubrootList(doc.subroots);
    return {
      harness: harnessId,
      role,
      formalDev,
      persisted: true,
      missingId: false,
      enabled: doc.enabled,
      subroots,
      revision: doc.revision,
      updatedAt: doc.updatedAt,
      blockCode: doc.enabled ? null : 'HARNESS_PAUSED',
      policy
    };
  } catch (error) {
    return {
      harness: harnessId,
      role,
      formalDev,
      persisted: false,
      missingId: false,
      enabled: false,
      subroots: [],
      revision: null,
      updatedAt: null,
      blockCode: 'HARNESS_GATE_UNAVAILABLE',
      error: error.code ?? error.message,
      policy
    };
  }
}

async function acquireLock(rootDir, lockPath) {
  const deadline = Date.now() + LOCK_TIMEOUT_MS;
  const lockDir = path.dirname(lockPath);
  while (true) {
    assertNoReparseChain(rootDir, lockDir, false);
    try {
      const fd = fs.openSync(lockPath, 'wx', 0o600);
      let wrote = false;
      try {
        fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, at: Date.now() }), 'utf8');
        fs.fsyncSync(fd);
        wrote = true;
      } finally {
        fs.closeSync(fd);
        if (!wrote) {
          try { fs.unlinkSync(lockPath); } catch {}
        }
      }
      return;
    } catch (error) {
      if (error?.code === 'EPERM' && process.platform === 'win32') {
        // Windows NTFS unlinkSync leaves a brief DELETE_PENDING window where openSync('wx') raises EPERM.
        if (Date.now() >= deadline) throw error;
        await delay(20 + Math.floor(Math.random() * 21));
        continue;
      }
      if (error?.code !== 'EEXIST') throw error;
      try {
        const st = fs.lstatSync(lockPath, { throwIfNoEntry: false });
        if (st) {
          if (st.isSymbolicLink() || !st.isFile() || st.nlink !== 1 || st.size > 512) {
            throw gateError('HARNESS_GATE_UNAVAILABLE', 'Unsafe lock file');
          }
          const raw = fs.readFileSync(lockPath, 'utf8');
          let stale = false;
          try {
            const info = JSON.parse(raw);
            if (info && typeof info === 'object' && Number.isInteger(info.pid) && info.pid > 0 && Number.isInteger(info.at) && info.at > 0) {
              stale = Date.now() - info.at > LOCK_STALE_MS && isPidDead(info.pid);
            } else {
              stale = Date.now() - st.mtimeMs > LOCK_STALE_MS;
            }
          } catch {
            // Empty or corrupt lock file: only recover after LOCK_STALE_MS to avoid racing a writer mid-creation.
            stale = Date.now() - st.mtimeMs > LOCK_STALE_MS;
          }
          if (stale) {
            try { fs.unlinkSync(lockPath); } catch (unlinkErr) { if (unlinkErr?.code !== 'ENOENT') throw unlinkErr; }
            continue;
          }
        }
      } catch (inspectError) {
        if (inspectError?.code === 'HARNESS_GATE_UNAVAILABLE') throw inspectError;
      }
      if (Date.now() >= deadline) throw gateError('HARNESS_GATE_BUSY', 'Timed out waiting for gate lock');
      await delay(20 + Math.floor(Math.random() * 21));
    }
  }
}

export async function updateGateState({
  harnessId,
  role,
  baseDir = defaultBaseDir(),
  readOwnerPolicy,
  expectedRevision,
  allowUnconditionalPause = false,
  mutate
}) {
  if (!harnessId) throw gateError('HARNESS_ID_REQUIRED');
  const paths = gatePaths(harnessId, role, baseDir);
  assertNoReparseChain(paths.rootDir, paths.harnessDir, false);
  fs.mkdirSync(paths.harnessDir, { recursive: true });
  assertNoReparseChain(paths.rootDir, paths.harnessDir, false);

  await acquireLock(paths.rootDir, paths.lock);
  let tempPath = null;
  try {
    const current = readGateState({ harnessId, role, formalDev: true, baseDir, readOwnerPolicy });
    if (current.blockCode === 'HARNESS_GATE_UNAVAILABLE') {
      throw gateError('HARNESS_GATE_UNAVAILABLE', current.error);
    }
    if (!allowUnconditionalPause) {
      if (expectedRevision === undefined || expectedRevision !== current.revision) {
        throw gateError('HARNESS_REVISION_CONFLICT', 'Gate state changed externally; refresh and retry');
      }
    }

    const next = mutate({
      enabled: current.enabled,
      subroots: [...current.subroots],
      revision: current.revision,
      persisted: current.persisted,
      policy: current.policy
    });

    const nextEnabled = Boolean(next.enabled);
    if (nextEnabled && !current.enabled) {
      if (!current.policy) throw gateError('OWNER_CONTROL_UNAVAILABLE');
      if (!current.policy.enabled) throw gateError('OWNER_DISABLED');
    }

    const nextSubroots = validateSubrootList(next.subroots ?? []);
    const prevKeys = new Set(current.subroots.map(s => s.toLowerCase()));
    const addedSubroots = nextSubroots.filter(s => !prevKeys.has(s.toLowerCase()));
    if (addedSubroots.length > 0) {
      validateSubrootsAgainstOwner(addedSubroots, current.policy);
    }

    const newRevision = randomBytes(16).toString('hex');
    const doc = {
      version: 1,
      harness: harnessId,
      role,
      enabled: nextEnabled,
      subroots: nextSubroots,
      revision: newRevision,
      updatedAt: new Date().toISOString()
    };
    const payload = JSON.stringify(doc, null, 2) + '\n';
    if (Buffer.byteLength(payload, 'utf8') > MAX_FILE_BYTES) {
      throw gateError('HARNESS_GATE_SIZE_LIMIT', 'Gate configuration exceeds 8 KiB');
    }

    tempPath = path.join(paths.harnessDir, `${role}.${newRevision}.tmp`);
    const fd = fs.openSync(tempPath, 'wx', 0o600);
    try {
      fs.writeFileSync(fd, payload, 'utf8');
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tempPath, paths.file);
    tempPath = null;

    const readback = readGateState({ harnessId, role, formalDev: true, baseDir, readOwnerPolicy });
    if (readback.revision !== newRevision || readback.enabled !== nextEnabled) {
      throw gateError('HARNESS_GATE_UNAVAILABLE', 'Gate readback mismatch');
    }
    return readback;
  } finally {
    if (tempPath) {
      try { fs.unlinkSync(tempPath); } catch {}
    }
    try { fs.unlinkSync(paths.lock); } catch {}
  }
}

export function describeSubroots(subroots, policy) {
  if (!policy?.root) return subroots.map(rel => ({ path: rel, valid: false, reason: 'OWNER_CONTROL_UNAVAILABLE' }));
  let ownerReal;
  try {
    const ownerBase = path.resolve(policy.root);
    const st = fs.lstatSync(ownerBase, { throwIfNoEntry: false });
    if (!st || st.isSymbolicLink() || !st.isDirectory()) throw new Error('BAD_ROOT');
    ownerReal = fs.realpathSync.native(ownerBase);
  } catch {
    return subroots.map(rel => ({ path: rel, valid: false, reason: 'OWNER_CONTROL_UNAVAILABLE' }));
  }
  return subroots.map(rel => {
    if (hitsGlobalExclusion(rel, policy.exclude ?? [])) {
      return { path: rel, valid: false, reason: 'OWNER_EXCLUDED' };
    }
    const dir = resolveExistingSubrootDir(ownerReal, rel);
    return dir ? { path: rel, valid: true } : { path: rel, valid: false, reason: 'HARNESS_SUBROOT_MISSING' };
  });
}

function normalizeDrive(p) {
  return process.platform === 'win32' && /^[a-z]:[\\/]/.test(p) ? p[0].toUpperCase() + p.slice(1) : p;
}

export function checkSubroots(source, policy, subroots) {
  if (!subroots || subroots.length === 0) return;
  if (!policy?.root) throw gateError('OWNER_CONTROL_UNAVAILABLE');
  if (typeof source !== 'string' || !path.isAbsolute(source) || /^[\\/]{2}/.test(source) || source.split(/[\\/]/).includes('..')) {
    throw gateError('SOURCE_REQUIRED');
  }
  let ownerReal;
  try {
    ownerReal = fs.realpathSync.native(path.resolve(policy.root));
  } catch {
    throw gateError('OWNER_CONTROL_UNAVAILABLE');
  }
  const allowedDirs = [];
  for (const rel of subroots) {
    if (hitsGlobalExclusion(rel, policy.exclude ?? [])) continue;
    const dir = resolveExistingSubrootDir(ownerReal, rel);
    if (dir) allowedDirs.push(normalizeDrive(dir));
  }
  if (!allowedDirs.length) {
    throw gateError('HARNESS_OUTSIDE_SCOPE', 'No valid allowed subroot matches current owner workspace');
  }
  const resolvedSource = normalizeDrive(path.resolve(source));
  const matched = allowedDirs.some(dir => resolvedSource === dir || resolvedSource.startsWith(dir + path.sep));
  if (!matched) {
    throw gateError('HARNESS_OUTSIDE_SCOPE', 'Project source is outside harness allowed subroots');
  }
}

export function checkAdmission(state) {
  if (state.formalDev) {
    if (!state.policy) throw gateError('OWNER_CONTROL_UNAVAILABLE');
    if (!state.policy.enabled) throw gateError('OWNER_DISABLED');
  }
  if (state.missingId) throw gateError('HARNESS_ID_REQUIRED', 'Missing --harness <id> argument');
  if (state.blockCode === 'HARNESS_GATE_UNAVAILABLE') {
    throw gateError('HARNESS_GATE_UNAVAILABLE', state.error ?? 'HARNESS_GATE_UNAVAILABLE');
  }
  if (!state.enabled) throw gateError('HARNESS_PAUSED');
}

export function createInstanceTracker(role) {
  const instanceId = randomUUID();
  const entries = [];
  const byId = new Map();
  const ownedWindowsSessions = new Set();

  function isProtected(entry) {
    if (entry.phase !== 'CLOSED') return true;
    const cleanupDone = entry.cleanup === 'CONFIRMED' || (entry.verdict === 'CANCELLED' && entry.cleanup === 'NOT_REQUIRED');
    if (!cleanupDone) return true;
    if (entry.verdict !== 'CANCELLED' && !['RELEASED', 'EXPIRED', 'ABANDONED'].includes(entry.delivery)) {
      return true;
    }
    return false;
  }

  function prune() {
    while (entries.length > LEDGER_TARGET_MAX) {
      const idx = entries.findIndex(e => !isProtected(e));
      if (idx === -1) break;
      const [removed] = entries.splice(idx, 1);
      byId.delete(removed.jobId);
    }
  }

  function recordSubmit(_input, result) {
    const jobId = result?.jobId;
    if (!jobId) return;
    const existing = byId.get(jobId);
    if (existing) {
      updateJob(jobId, result);
      return;
    }
    const entry = {
      jobId,
      phase: result?.phase ?? 'QUEUED',
      verdict: result?.verdict ?? null,
      cleanup: result?.cleanup ?? (result?.cleanupSucceeded === true ? 'CONFIRMED' : null),
      delivery: result?.delivery?.state ?? null
    };
    entries.push(entry);
    byId.set(jobId, entry);
    prune();
  }

  function updateJob(jobId, job) {
    const entry = byId.get(jobId);
    if (!entry || !job || typeof job !== 'object') return;
    if (typeof job.phase === 'string') entry.phase = job.phase;
    if ('verdict' in job) entry.verdict = job.verdict ?? null;
    if (typeof job.cleanup === 'string') entry.cleanup = job.cleanup;
    else if (job.cleanupSucceeded === true) entry.cleanup = 'CONFIRMED';
    else if (job.cleanupSucceeded === false) entry.cleanup = 'FAILED';
    if (job.delivery?.state) entry.delivery = job.delivery.state;
    prune();
  }

  function markDelivery(jobId, state) {
    const entry = byId.get(jobId);
    if (!entry) return;
    entry.delivery = state;
    prune();
  }

  function trackWindowsSession(action, result, requestedSessionId) {
    if (role !== 'windows') return;
    if (action === 'prepare') {
      const sid = result?.sessionId;
      if (result?.state === 'OPEN' && typeof sid === 'string' && /^[0-9a-f]{32}$/.test(sid)) {
        ownedWindowsSessions.clear();
        ownedWindowsSessions.add(sid);
      }
    } else if (action === 'release' || action === 'reset') {
      const sid = result?.sessionId ?? requestedSessionId;
      if (typeof sid === 'string' && sid.length) ownedWindowsSessions.delete(sid);
    }
  }

  return {
    instanceId,
    role,
    recordSubmit,
    updateJob,
    markDelivery,
    hasJob: jobId => byId.has(jobId),
    trackWindowsSession,
    isOwnedWindowsSession: sid => typeof sid === 'string' && ownedWindowsSessions.has(sid),
    ownedSessionCount: () => ownedWindowsSessions.size
  };
}

export async function runCliGateCommand({ argv, role, baseDir = defaultBaseDir(), readOwnerPolicy }) {
  const [harnessId, platform, subcommand, extra] = argv;
  if (!HARNESS_ID_RE.test(harnessId ?? '')) throw gateError('INVALID_HARNESS_ID');
  if (platform !== role && !['linux', 'windows'].includes(platform)) throw gateError('INVALID_PLATFORM');
  const targetRole = platform;
  if (!['status', 'pause', 'resume', 'allow-add', 'allow-remove', 'allow-clear'].includes(subcommand)) {
    throw gateError('INVALID_GATE_COMMAND');
  }
  if (subcommand === 'status') {
    const state = readGateState({ harnessId, role: targetRole, formalDev: true, baseDir, readOwnerPolicy });
    return {
      harness: harnessId,
      platform: targetRole,
      globalEnabled: state.policy?.enabled === true,
      persisted: state.persisted,
      enabled: state.enabled,
      effectiveEnabled: state.policy?.enabled === true && state.enabled,
      subroots: state.subroots,
      revision: state.revision,
      blockCode: !state.policy ? 'OWNER_CONTROL_UNAVAILABLE' : !state.policy.enabled ? 'OWNER_DISABLED' : state.blockCode,
      updatedAt: state.updatedAt
    };
  }
  if (subcommand === 'pause') {
    return await updateGateState({
      harnessId,
      role: targetRole,
      baseDir,
      readOwnerPolicy,
      allowUnconditionalPause: true,
      mutate: cur => ({ ...cur, enabled: false, subrootsChanged: false })
    });
  }
  if (subcommand === 'resume') {
    const current = readGateState({ harnessId, role: targetRole, formalDev: true, baseDir, readOwnerPolicy });
    if (current.blockCode === 'HARNESS_GATE_UNAVAILABLE') {
      throw gateError('HARNESS_GATE_UNAVAILABLE', current.error);
    }
    return await updateGateState({
      harnessId,
      role: targetRole,
      baseDir,
      readOwnerPolicy,
      expectedRevision: current.revision,
      mutate: cur => ({ ...cur, enabled: true, subrootsChanged: false })
    });
  }
  if (subcommand === 'allow-add') {
    const rel = normalizeRelativeSubroot(extra);
    const current = readGateState({ harnessId, role: targetRole, formalDev: true, baseDir, readOwnerPolicy });
    return await updateGateState({
      harnessId,
      role: targetRole,
      baseDir,
      readOwnerPolicy,
      expectedRevision: current.revision,
      mutate: cur => ({ ...cur, subroots: [...cur.subroots, rel] })
    });
  }
  if (subcommand === 'allow-remove') {
    const rel = normalizeRelativeSubroot(extra).toLowerCase();
    const current = readGateState({ harnessId, role: targetRole, formalDev: true, baseDir, readOwnerPolicy });
    return await updateGateState({
      harnessId,
      role: targetRole,
      baseDir,
      readOwnerPolicy,
      expectedRevision: current.revision,
      mutate: cur => ({
        ...cur,
        subroots: cur.subroots.filter(s => s.toLowerCase() !== rel)
      })
    });
  }
  const current = readGateState({ harnessId, role: targetRole, formalDev: true, baseDir, readOwnerPolicy });
  return await updateGateState({
    harnessId,
    role: targetRole,
    baseDir,
    readOwnerPolicy,
    expectedRevision: current.revision,
    mutate: cur => ({ ...cur, subroots: [] })
  });
}
