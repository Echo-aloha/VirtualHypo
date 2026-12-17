import { randomUUID } from 'node:crypto';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import * as access from './src/access.mjs';
const { projectCall, call, nodes, submit, lookup, windowsSessionControl } = access;
import {
  checkAdmission,
  checkSubroots,
  createInstanceTracker,
  gateError,
  parseHarnessArg,
  readGateState
} from './src/harness-gate.mjs';

const serviceConfig = await import('./src/service-config.mjs');
const { scopeFromEnv, ownerPolicy } = serviceConfig;
const scope = scopeFromEnv();
const windows = scope === 'windows-dev';
const development = windows || scope === 'linux-dev';
const scoped = development || ['a2', 'e1'].includes(scope);
const formalDev = development && !process.env.VH3_TEST_TRANSPORT;
const role = windows ? 'windows' : 'linux';
const harnessId = parseHarnessArg(process.argv.slice(2));
const tracker = createInstanceTracker(role);
// Never accept this process-local control identity from tool arguments or return it to the panel.
const sessionActor = randomUUID();

const server = new McpServer({ name: 'virtualhypo-v3-candidate', version: '3.0.0-dev' });
const platform = z.enum(['linux', 'windows']);
const ref = { platform, id: z.string().uuid() };

function readCurrentGate() {
  return readGateState({
    harnessId,
    role,
    formalDev,
    readOwnerPolicy: ownerPolicy
  });
}

function errorReply(e) {
  return {
    isError: true,
    content: [{
      type: 'text',
      text: JSON.stringify({
        code: e.code ?? e.name,
        message: e.message,
        diagnostic: e.diagnostic,
        dispatchable: false
      })
    }]
  };
}

function sanitizeResponse(result) {
  const value = windows && result && !Array.isArray(result) ? { ...result } : result;
  if (!Array.isArray(value) && value && typeof value === 'object') {
    for (const field of ['stdout', 'stderr']) {
      if (typeof value[field] === 'string' && value[field].length > 4096) {
        value[field] = value[field].slice(0, 4096);
        value[field + 'PreviewTruncated'] = true;
      }
    }
    if (windows && value.cleanupReceipt) {
      const {
        receiptVersion, receiptId, cleanupOpId, targetBinding, source, success, error,
        processesZero, workspaceRemoved, taskContentsCleared, workVolumeRetained, protectedRootVerified
      } = value.cleanupReceipt;
      value.cleanupReceipt = {
        jobId: targetBinding?.jobId,
        receiptVersion,
        receiptId,
        cleanupOpId,
        source,
        success,
        error,
        processesZero,
        workspaceRemoved,
        taskContentsCleared,
        workVolumeRetained,
        protectedRootVerified
      };
    } else if ('cleanupReceipt' in value && value.cleanupReceipt) {
      value.cleanupReceipt = {
        jobId: value.cleanupReceipt.jobId,
        reasonCode: value.cleanupReceipt.reasonCode
      };
    }
  }
  return value;
}

function expose(name, description, schema, fn, config = {}) {
  return server.registerTool(name, { description, inputSchema: z.object(schema).strict(), ...config }, async args => {
    try {
      const value = sanitizeResponse(await fn(args));
      return { content: [{ type: 'text', text: JSON.stringify(value) }] };
    } catch (e) {
      return errorReply(e);
    }
  });
}

expose(
  'review_environment_status',
  'Query V3 controller status.',
  scoped ? { platform: platform.optional() } : {},
  args => {
    if (development) {
      const gate = readCurrentGate();
      if (formalDev && (!gate.policy || !gate.policy.enabled)) {
        return {
          platform: role,
          scope,
          harness: gate.harness,
          state: 'BLOCKED',
          currentBlock: !gate.policy ? 'OWNER_CONTROL_UNAVAILABLE' : 'OWNER_DISABLED',
          identity: 'LOCAL_POLICY',
          acceptsDevelopmentJobs: false,
          dispatchable: false
        };
      }
      if (gate.missingId || gate.blockCode === 'HARNESS_GATE_UNAVAILABLE' || !gate.enabled) {
        return {
          platform: role,
          scope,
          harness: gate.harness,
          state: gate.blockCode === 'HARNESS_ID_REQUIRED' || gate.blockCode === 'HARNESS_GATE_UNAVAILABLE' ? 'BLOCKED' : 'PAUSED',
          currentBlock: gate.blockCode,
          identity: 'LOCAL_POLICY',
          acceptsDevelopmentJobs: false,
          dispatchable: false
        };
      }
    }
    return scoped && args?.platform ? call(args.platform, 'nodeStatus') : nodes();
  }
);

if (windows) {
  expose(
    'windows_harness_session',
    'Prepare, keep, release or reset a Windows Harness session. Set the configured domain credential on the client.',
    { action: z.enum(['prepare', 'keep', 'release', 'reset']), sessionId: z.string().regex(/^[0-9a-f]{32}$/).optional() },
    async ({ action, sessionId }) => {
      const gate = readCurrentGate();
      if (action === 'prepare' && sessionId !== undefined) throw gateError('WINDOWS_SESSION_STALE');
      if (action !== 'prepare' && !tracker.isOwnedWindowsSession(sessionId)) {
        throw gateError('HARNESS_SESSION_NOT_OWNED');
      }
      if (action !== 'release') checkAdmission(gate);
      const res = await windowsSessionControl(action, sessionId, sessionActor);
      if (!/^[0-9a-f]{32}$/.test(res?.sessionId ?? '') ||
          (action !== 'prepare' && res.sessionId !== sessionId)) throw gateError('WINDOWS_SESSION_STALE');
      tracker.trackWindowsSession(action, res, sessionId);
      return res;
    }
  );
}

expose(
  'submit_review',
  windows
    ? 'Submit an offline Windows development project with a unique idempotencyKey. Use dev for PowerShell, CMD, Python or Node.js, and build for .NET, C or C++. Use project=true to include the project tree. Production dispatch is closed.'
    : 'Use a unique idempotencyKey and offline Linux. Project languages python/node/bash require dev, c/cpp/make require build. Omit both fields for Python. Collect before idle shutdown. Use get_review_result with projectDirectory to save .vh locally. Set project=true for up to 512 files, 8 MiB input and 4 MiB output. Production dispatch is closed.',
  {
    platform: development ? z.literal(windows ? 'windows' : 'linux') : platform,
    language: z.enum(windows ? ['powershell', 'cmd', 'python', 'node', 'dotnet', 'c', 'cpp'] : ['python', 'node', 'bash', 'c', 'cpp', 'make']).optional(),
    resourceProfile: z.enum(['dev', 'build']).optional(),
    project: z.boolean().optional(),
    include: z.array(z.string()).max(512).optional(),
    source: z.string(),
    entrypoint: z.string(),
    arguments: z.array(z.string()).optional(),
    artifacts: z.array(z.string()).max(16).optional(),
    timeoutSeconds: z.number().int().min(1).max(900).optional(),
    idempotencyKey: development ? z.string().regex(/^[a-z0-9._:-]{1,128}$/i) : z.string().optional()
  },
  async args => {
    if (development) {
      const gate = readCurrentGate();
      checkAdmission(gate);
      checkSubroots(args.source, gate.policy, gate.subroots);
    }
    const result = await submit(args, sessionActor);
    // Idempotent begin can return a prior job without performing an upload in this process.
    if (development && result?.transfer) tracker.recordSubmit(args, result);
    return result;
  }
);

expose(
  'get_review_result',
  'Read a submitted job. Optional absolute projectDirectory saves receipt, logs and verified artifacts under .vh before ACK.',
  { ...ref, projectDirectory: z.string().min(1).optional() },
  async ({ platform: targetPlatform, id, projectDirectory }) => {
    const job = await lookup(targetPlatform, id, 'result', projectDirectory);
    if (development && tracker.hasJob(id)) tracker.updateJob(id, job);
    return job;
  }
);

expose(
  'cancel_review',
  'Request cancellation of an owned job.',
  ref,
  async ({ platform: targetPlatform, id }) => {
    if (windows && !tracker.hasJob(id)) throw gateError('JOB_NOT_OWNED_BY_INSTANCE');
    const job = await lookup(targetPlatform, id, 'cancel');
    if (development && tracker.hasJob(id)) tracker.updateJob(id, job);
    return job;
  }
);

if (development) {
  expose(
    'project_storage',
    'Capacity and preview. Guest sample is dated or null.',
    { after: z.number().int().nonnegative().optional() },
    a => projectCall({ ...a, action: 'storage' })
  );
  expose(
    'abandon_project_delivery',
    'Permanently discard uncollected files of your safely closed temporary job.',
    { id: z.string().uuid() },
    async a => {
      const res = await projectCall({ ...a, action: 'abandon' });
      if (tracker.hasJob(a.id)) tracker.markDelivery(a.id, res?.state ?? 'ABANDONED');
      return res;
    }
  );
  expose(
    'confirm_project_delivery',
    'After saving and hashing every external artifact, release this completed project. The files cannot be downloaded again.',
    {
      id: z.string().uuid(),
      resultDigest: z.string().regex(/^[a-f0-9]{64}$/),
      receiptDigest: z.string().regex(/^[a-f0-9]{64}$/),
      delivered: z.array(z.object({
        path: z.string().max(120),
        size: z.number().int().nonnegative(),
        sha256: z.string().regex(/^[a-f0-9]{64}$/)
      })).max(8)
    },
    async a => {
      const res = await projectCall({ ...a, action: 'release' });
      if (tracker.hasJob(a.id)) tracker.markDelivery(a.id, res?.state ?? 'RELEASED');
      return res;
    }
  );
  expose(
    'project_upload_status',
    'Read an owned project upload cursor.',
    { uploadId: z.string().uuid() },
    ({ uploadId }) => projectCall({ action: 'status', uploadId })
  );
  expose(
    'project_artifact',
    'Read metadata or one 24 KiB chunk at an aligned offset. No host path.',
    { id: z.string().uuid(), name: z.string(), offset: z.number().int().nonnegative().optional() },
    a => projectCall({ ...a, action: a.offset === undefined ? 'stat' : 'get' })
  );
}

await server.connect(new StdioServerTransport());
