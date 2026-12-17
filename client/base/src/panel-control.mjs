import { execFile } from 'node:child_process';
import {
  KNOWN_HARNESSES, MAX_FILE_BYTES, MAX_SUBROOTS, MAX_SUBROOT_UTF8_BYTES,
  describeSubroots, gateError, readGateState, updateGateState
} from './harness-gate.mjs';

const platforms = ['linux', 'windows'];
let launching;
export function openOwner() {
  if (process.platform !== 'win32') throw gateError('WINDOWS_REQUIRED');
  if (launching) return launching;
  // The non-elevated helper owns deduplication across processes. Never pass MCP input or domain credentials.
  const env = {};
  for (const key of ['SystemRoot','SystemDrive','WINDIR','USERPROFILE','LOCALAPPDATA','APPDATA','TEMP','TMP','ProgramFiles']) {
    if (process.env[key]) env[key] = process.env[key];
  }
  launching = new Promise((resolve, reject) => {
    execFile('C:\\Program Files\\PowerShell\\7\\pwsh.exe',
      ['-NoLogo','-NoProfile','-NonInteractive','-STA','-File',
        'C:\\Program Files\\VirtualHypoV3-Dev\\A1\\Controller\\deploy\\open-owner.ps1'],
      { windowsHide: true, env, maxBuffer: 4096 }, (error, out) => {
        const code = out?.trim();
        if (error || !['BUSY','FOCUSED','EXISTS','OPENED','STARTING','CANCELLED'].includes(code)) {
          reject(gateError('OWNER_LAUNCH_FAILED'));
        } else resolve(code);
      });
  }).finally(() => { launching = undefined; });
  return launching;
}

// The host supplies identity once. Requests have no harness, directory root, command or task selector.
export function createPanel({ harnessId, readOwnerPolicy, baseDir, launch = openOwner }) {
  const bound = KNOWN_HARNESSES.includes(harnessId);
  const gate = role => ({ role, harnessId, readOwnerPolicy, baseDir, formalDev: true });
  function snapshot() {
    const roles = {};
    let policy;
    try { policy = readOwnerPolicy(); } catch { policy = null; }
    for (const role of platforms) {
      const s = readGateState({ ...gate(role), harnessId: bound ? harnessId : null, readOwnerPolicy: () => policy });
      const status = s.missingId ? 'MISSING_ID' : s.blockCode === 'HARNESS_GATE_UNAVAILABLE' ? 'UNAVAILABLE'
        : !s.persisted ? 'UNINITIALIZED_PAUSED' : s.enabled ? 'ENABLED' : 'PAUSED';
      roles[role] = {
        status, enabled: s.enabled, revision: s.revision,
        subroots: describeSubroots(s.subroots, policy),
        effective: !!policy?.enabled && s.enabled && !s.blockCode
      };
    }
    return {
      version: 2, harness: bound ? harnessId : null, dispatchable: false,
      global: { status: !policy ? 'UNAVAILABLE' : policy.enabled ? 'ENABLED' : 'DISABLED',
        rootPath: policy?.root ?? null, excludeCount: policy?.exclude?.length ?? null },
      limits: { subroots: MAX_SUBROOTS, bytes: MAX_SUBROOT_UTF8_BYTES, file: MAX_FILE_BYTES }, roles
    };
  }
  async function invoke(action, args = {}) {
    const fields = { state: [], toggle: ['role','enabled','revision'],
      subroots: ['role','subroots','revision','confirmInherit'], open_owner: [] };
    if (typeof action !== 'string' || !Object.hasOwn(fields, action) || !args ||
        typeof args !== 'object' || Array.isArray(args) || Object.keys(args).some(k => !fields[action].includes(k))) {
      throw gateError('INVALID_FIELDS');
    }
    if (action === 'state') return snapshot();
    if (!bound) throw gateError('HARNESS_ID_REQUIRED');
    if (action === 'open_owner') return { ...snapshot(), ownerWindow: await launch() };
    const { role, enabled, revision, subroots, confirmInherit } = args;
    if (!platforms.includes(role)) throw gateError('INVALID_PLATFORM');
    if (action === 'toggle' && typeof enabled !== 'boolean') throw gateError('INVALID_FIELDS');
    if (action === 'subroots' && !Array.isArray(subroots)) throw gateError('INVALID_SUBROOT');
    await updateGateState({
      ...gate(role), expectedRevision: revision,
      allowUnconditionalPause: action === 'toggle' && !enabled,
      mutate: cur => {
        if (action === 'toggle' && !enabled) return { ...cur, enabled: false };
        if (!cur.policy) throw gateError('OWNER_CONTROL_UNAVAILABLE');
        if (!cur.policy.enabled) throw gateError('OWNER_DISABLED');
        if (action === 'toggle') return { ...cur, enabled };
        // updateGateState has already checked the captured revision under the existing lock.
        if (cur.subroots.length && !subroots.length && confirmInherit !== true) {
          throw gateError('CONFIRM_INHERIT_REQUIRED');
        }
        return { ...cur, subroots };
      }
    });
    return snapshot();
  }
  return { snapshot, invoke };
}
