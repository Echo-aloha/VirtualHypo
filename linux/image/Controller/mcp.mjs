import fs from 'node:fs';
import path from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import * as access from './src/access.mjs';
const { projectCall, call, nodes, submit, lookup } = access;
import {
  MCP_APP_MIME,
  checkAdmission,
  checkSubroots,
  createInstanceTracker,
  gateError,
  isUiCapableClient,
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

function loadPanelHtml() {
  if (scope !== 'linux-dev' || !['agy','codex'].includes(harnessId)) return null;
  const htmlPath = path.join(import.meta.dirname, 'ui', 'panel.html');
  const st = fs.lstatSync(htmlPath, { throwIfNoEntry: false });
  if (!st || st.isSymbolicLink() || !st.isFile() || st.nlink !== 1 || st.size <= 0 || st.size > 1048576) {
    return null;
  }
  if (fs.realpathSync.native(htmlPath).toLowerCase() !== path.resolve(htmlPath).toLowerCase()) {
    return null;
  }
  return fs.readFileSync(htmlPath, 'utf8');
}
const panelHtml = loadPanelHtml();

function localHint() {
  try {
    checkAdmission(readCurrentGate());
    return '本地接入已启用，提交时复核。';
  } catch (error) {
    return '本地接入受限（' + (error.code ?? 'UNAVAILABLE') + '），请检查控制面板。';
  }
}

const instructions = development && localHint() +
  'VH 自身开发维护及回归禁投两端。独立宿主验证，获准后隔离、备份、直接离线替换核验。保全证据，仅明确获准验收可投最小正常任务。' +
  '个人离线开发优先 Linux，Windows 专属用 Windows。跨平台业务严格串行，前一任务交付后直接提交下一端，VH 内部判断容量与交接。遵守 WPF 总控、全局排除与局部白名单，拒绝请查面板，勿改权、手控 VM 或转宿主。' +
  '直接 submit_review，保存幂等键及返回的 jobId、uploadId。用原 id、projectDirectory 调 get_review_result(waitMs=30000)，核验清场交付。超时或未知勿重投，仅明确 continueSameKey=true 可原键原输入继续。常规调用无需 CLI、预查、会话操作、固定休眠或查内部源码与部署材料。';
const coldHint = '不能据此确认退役。正常冷态直接 submit_review，交接由宿主管理，勿反复查询。';
const queryEffect = windows ? '需控制器运行，不唤醒。' : '可能唤醒 Linux 控制器或延后退出。';
const server = new McpServer({ name: 'virtualhypo-v3-candidate', version: '3.0.0-dev' },
  development ? { instructions } : undefined);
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

function statusHint(error) {
  const d = error?.diagnostic;
  if (development && error?.code === 'SCM_NOT_RUNNING' && d?.platform === role &&
      d.stage === 'SCM_PREFLIGHT' && d.delivery === 'NONE') return coldHint;
}

function errorReply(e, name) {
  return {
    isError: true,
    content: [{
      type: 'text',
      text: JSON.stringify({
        code: e.code ?? e.name,
        message: e.message,
        diagnostic: e.diagnostic,
        ...(name === 'review_environment_status' && development ? {retirement:'UNKNOWN'} : {}),
        hint: name === 'review_environment_status' ? statusHint(e) :
          e.diagnostic?.continueSameKey === true ? '未发送本次请求。仅限相同输入及原幂等键继续。' :
          e.diagnostic?.admission ? '保留原键和上传编号，按原身份核实，勿重投。' :
          /^(OWNER_|HARNESS_|ACCESS_DENIED)/.test(e.code) ? '请用户检查控制面板，勿改权或重投。' : undefined,
        dispatchable: false
      })
    }]
  };
}

function sanitizeResponse(value) {
  if (!Array.isArray(value) && value && typeof value === 'object') {
    for (const field of ['stdout', 'stderr']) {
      if (typeof value[field] === 'string' && value[field].length > 4096) {
        value[field] = value[field].slice(0, 4096);
        value[field + 'PreviewTruncated'] = true;
      }
    }
    if ('cleanupReceipt' in value && value.cleanupReceipt) {
      value.cleanupReceipt = {
        jobId: value.cleanupReceipt.jobId,
        reasonCode: value.cleanupReceipt.reasonCode
      };
    }
  }
  return value;
}

function expose(name, description, schema, fn, config = {}) {
  return server.registerTool(name, { description, inputSchema: z.object(schema).strict(), ...config }, async (args, extra) => {
    try {
      const value = sanitizeResponse(await fn(args, extra));
      if (name === 'review_environment_status' && development) {
        for (const item of Array.isArray(value) ? value : [value]) {
          if (item.retirement === 'RETIRED' && !tracker.hasJob(item.jobId)) item.retirement = 'UNKNOWN';
          item.retirement ??= item.error ? 'UNKNOWN' :
            ['BLOCKED','PAUSED','RECOVERY_PENDING','QUARANTINED'].includes(item.state) || item.runtimeBlock ? 'BLOCKED' :
            item.state === 'RECOVERING' ? 'UNKNOWN' :
            item.idleExiting || item.currentBlock === 'IDLE_SHUTDOWN' ? 'RETIRING' :
            item.state === 'BOOTING' || item.identity === 'OS_PIPE' && item.acceptsDevelopmentJobs ? 'ACTIVE' : 'UNKNOWN';
          const hint = statusHint(item.error);
          if (hint) item.error.hint = hint;
        }
      }
      return { content: [{ type: 'text', text: JSON.stringify(value) }] };
    } catch (e) {
      return errorReply(e, name);
    }
  });
}

expose(
  'review_environment_status',
  development ? '只读不唤醒，仅诊断或切换用。dispatchable:false 指生产，开发看 acceptsDevelopmentJobs。' +
    '仅作诊断。RETIRING 表示正常退役中，BLOCKED 或无法确认业务接纳时停止。SCM_NOT_RUNNING ' + coldHint
    : 'Query V3 controller status.',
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
    if (scope === 'linux-dev') {
      if (!args?.platform) return nodes({ runningOnly: true });
      if (args.platform === 'linux') return access.runningLinuxStatus();
    }
    return scoped && args?.platform ? call(args.platform, 'nodeStatus') : nodes();
  }
);

expose(
  'submit_review',
  'VH 自身开发维护禁投，独立宿主离线修复。业务严格串行，正常冷态直接提交，同端可复用。platform=' + role +
  '，每任务唯一 idempotencyKey。source 用允许范围内独立普通绝对目录，避开 Temp。entrypoint 为相对路径。单文件默认只取入口，省略 project、include。多文件最小 include 含入口，整项目才单用 project=true。' +
  'timeoutSeconds、artifacts 按需。512 文件/8 MiB，工件 8 件/4 MiB。language/resourceProfile 成对，dev≤120s，build≤300s。' +
  (windows ? 'Python 必填 python/dev。powershell、cmd、node 用 dev，dotnet、c、cpp 用 build。工件写项目相对路径，不依赖 VH_OUT。'
           : 'python、node、bash 用 dev，c、cpp、make 用 build。仅 .py 可同时省略两项（≤60s）。工件写 VH_OUT。'),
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
  async (args, {signal}) => {
    const gate = development && readCurrentGate();
    function validate(current) {
      checkAdmission(current);
      if (current.revision !== gate.revision || current.policy?.revision !== gate.policy?.revision)
        throw gateError('HARNESS_POLICY_CHANGED');
      checkSubroots(args.source, current.policy, current.subroots);
    }
    if (development) validate(gate);
    const result = await submit(args, undefined, development ? () => validate(readCurrentGate()) : undefined, signal);
    // An idempotent replay does not transfer ownership to this instance.
    if (development && result?.transfer) tracker.recordSubmit(args, result);
    return result;
  }
);

expose(
  'get_review_result',
  '原 platform 和 id=jobId，waitMs 默认0，建议30000，上限60000。QUEUED 等未结算状态继续查原任务，不固定休眠或重投。传原绝对目录 projectDirectory 自动保存到 .vh 并校验 SHA-256。核对 CLOSED、verdict、exitCode、cleanup、cleanupSucceeded、清场回执及 delivery.state=RELEASED。',
  { ...ref, projectDirectory: z.string().min(1).optional(), waitMs: z.number().int().min(0).max(60000).optional() },
  async ({ platform: targetPlatform, id, projectDirectory, waitMs }, { signal }) => {
    const job = await lookup(targetPlatform, id, 'result', projectDirectory, {waitMs, signal});
    if (development && tracker.hasJob(id)) tracker.updateJob(id, job);
    return job;
  }
);

expose(
  'cancel_review',
  '用 platform 和 id=jobId 请求取消自己的任务。' + (windows ? '限提交实例。' : '') + queryEffect + '继续查询原任务至结算，未执行取消可无退出码。',
  ref,
  async ({ platform: targetPlatform, id }) => {
    const job = await lookup(targetPlatform, id, 'cancel');
    if (development && tracker.hasJob(id)) tracker.updateJob(id, job);
    return job;
  }
);

if (development) {
  expose(
    'project_storage',
    '按需查看容量和预览，after 可选。Guest 采样可能过期或为空。' + queryEffect + '勿用于判断退役。',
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

  // The Linux Client is the only MCP Apps entry. Native GUI adapters supply their own surface.
  if (panelHtml && scope === 'linux-dev' && ['agy','codex'].includes(harnessId)) {
    const { createPanel } = await import('./src/panel-control.mjs');
    const panel = createPanel({ harnessId, readOwnerPolicy: ownerPolicy });
    const uri = 'ui://virtualhypo/panel.html';
    const capable = () => isUiCapableClient(server.server.getClientCapabilities());
    const resource = server.registerResource('VirtualHypo', uri,
      { title: 'VirtualHypo', mimeType: MCP_APP_MIME },
      async () => {
        if (!capable()) throw gateError('UI_HOST_REQUIRED');
        return { contents: [{ uri, mimeType: MCP_APP_MIME, text: panelHtml, _meta: { ui: { prefersBorder: false } } }] };
      });
    resource.enabled = false;
    const ui = [];
    function register(name, action, shape, entry = false) {
      const meta = entry ? {
        ui: { resourceUri: uri, visibility: ['model','app'] },
        ...(harnessId === 'agy' ? {
          'com.google.antigravity/ui': { entrypoints: [{ type: 'aux_pane', title: 'VirtualHypo' }] }
        } : {})
      } : { ui: { visibility: ['app'] } };
      const tool = server.registerTool(name, {
        title: entry ? 'VirtualHypo' : name,
        description: entry ? '打开 VirtualHypo 控制面板。Show the read-only Linux and Windows access card in this conversation. Changes require user interaction.' : 'VirtualHypo panel only.',
        inputSchema: z.object(shape).strict(), _meta: meta,
        ...(entry ? { annotations: { readOnlyHint: true } } : {})
      }, async args => {
        try {
          if (!capable()) throw gateError('UI_HOST_REQUIRED');
          const data = await panel.invoke(action, args);
          return {
            content: [{ type: 'text', text: JSON.stringify({
              harness: data.harness, global: data.global.status,
              linux: data.roles.linux.status, windows: data.roles.windows.status
            }) }], structuredContent: data
          };
        } catch (error) { return errorReply(error); }
      });
      tool.enabled = false;
      ui.push(tool);
    }
    const revision = z.string().regex(/^[0-9a-f]{32}$/).nullable();
    register('vh_harness_panel','state',{},true);
    register('vh_panel_state','state',{});
    register('vh_panel_toggle','toggle',{role:platform,enabled:z.boolean(),revision});
    register('vh_panel_subroots','subroots',{role:platform,subroots:z.array(z.string()).max(16),revision,confirmInherit:z.boolean().optional()});
    register('vh_panel_open_owner','open_owner',{});
    const prior = server.server.oninitialized;
    server.server.oninitialized = () => {
      prior?.();
      if (!capable()) return;
      resource.enabled = true;
      for (const t of ui) t.enabled = true;
      server.sendResourceListChanged();
      server.sendToolListChanged();
    };
  }
}

await server.connect(new StdioServerTransport());
// Stdio EOF does not itself close the SDK transport. Closing aborts outstanding observations.
process.stdin.once('end', () => server.close());
