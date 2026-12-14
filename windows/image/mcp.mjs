import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { projectCall, call, nodes, submit, lookup, windowsSessionControl } from './src/access.mjs';

const server = new McpServer({name: 'virtualhypo-v3-candidate', version: '3.0.0-dev'});
const platform = z.enum(['linux','windows']);
const ref = {platform, id: z.string().uuid()};
function expose(name, description, schema, fn) {
  server.registerTool(name, {description,inputSchema:z.object(schema).strict()}, async args => {
    try {
      const result = await fn(args);
      const value = windows && result && !Array.isArray(result) ? {...result} : result;
      // The candidate CLI returns full bounded data. MCP responses carry a short text preview.
      if (!Array.isArray(value)) {
        for (const field of ['stdout','stderr']) {
          if (typeof value[field] === 'string' && value[field].length > 4096) {
            value[field] = value[field].slice(0, 4096);
            value[field + 'PreviewTruncated'] = true;
          }
        }
        if (windows && value.cleanupReceipt) {
          const {receiptVersion, receiptId, cleanupOpId, targetBinding, source, success, error,
            processesZero, workspaceRemoved, taskContentsCleared, workVolumeRetained, protectedRootVerified} = value.cleanupReceipt;
          value.cleanupReceipt = {jobId: targetBinding?.jobId, receiptVersion, receiptId, cleanupOpId, source, success, error,
            processesZero, workspaceRemoved, taskContentsCleared, workVolumeRetained, protectedRootVerified};
        } else if ('cleanupReceipt' in value && value.cleanupReceipt) {
          value.cleanupReceipt = {jobId: value.cleanupReceipt.jobId, reasonCode: value.cleanupReceipt.reasonCode};
        }
      }
      return {content: [{type: 'text', text: JSON.stringify(value)}]};
    } catch (e) {
      return {isError: true, content: [{type: 'text', text: JSON.stringify({code: e.code ?? e.name, message: e.message, diagnostic: e.diagnostic, dispatchable: false})}]};
    }
  });
}
const {scopeFromEnv}=await import('./src/service-config.mjs');
const scope = scopeFromEnv();
const windows = scope==='windows-dev';
const development = windows || scope==='linux-dev';
const scoped = development || ['a2','e1'].includes(scope);
expose('review_environment_status', 'Query V3 controller status.', scoped ? {platform:platform.optional()} : {},
  args => scoped && args?.platform ? call(args.platform,'nodeStatus') : nodes());
if(windows)expose('windows_harness_session','Prepare, keep, release or reset a Windows Harness session. Set the configured domain credential on the client.',
  {action:z.enum(['prepare','keep','release','reset']),sessionId:z.string().regex(/^[0-9a-f]{32}$/).optional()},
  ({action,sessionId})=>windowsSessionControl(action,sessionId));
expose('submit_review', windows ?
  'Submit an offline Windows development project with a unique idempotencyKey. Use dev for PowerShell, CMD, Python or Node.js, and build for .NET, C or C++. Use project=true to include the project tree. Production dispatch is closed.' :
  'Use a unique idempotencyKey and offline Linux. Project languages python/node/bash require dev, c/cpp/make require build. Omit both fields for Python. Collect before idle shutdown. Use get_review_result with projectDirectory to save .vh locally. Set project=true for up to 512 files, 8 MiB input and 4 MiB output. Production dispatch is closed.', {
  platform:development?z.literal(windows?'windows':'linux'):platform,language:z.enum(windows?['powershell','cmd','python','node','dotnet','c','cpp']:['python','node','bash','c','cpp','make']).optional(),resourceProfile:z.enum(['dev','build']).optional(), project:z.boolean().optional(),include:z.array(z.string()).max(512).optional(), source: z.string(), entrypoint: z.string(), arguments: z.array(z.string()).optional(),
  artifacts: z.array(z.string()).max(16).optional(), timeoutSeconds: z.number().int().min(1).max(900).optional(),
  idempotencyKey: development?z.string().regex(/^[a-z0-9._:-]{1,128}$/i):z.string().optional()
}, submit);
expose('get_review_result', 'Read a submitted job. Optional absolute projectDirectory saves receipt, logs and verified artifacts under .vh before ACK.', {...ref,projectDirectory:z.string().min(1).optional()},
  ({platform, id, projectDirectory}) => lookup(platform, id,'result',projectDirectory));
expose('cancel_review', 'Request cancellation of an owned job.', ref,
  ({platform, id}) => lookup(platform, id, 'cancel'));
if(development){
  expose('project_storage','Capacity and preview. Guest sample is dated or null.',{after:z.number().int().nonnegative().optional()},
    a=>projectCall({...a,action:'storage'}));
  expose('abandon_project_delivery','Permanently discard uncollected files of your safely closed temporary job.',{id:z.string().uuid()},
    a=>projectCall({...a,action:'abandon'}));
  expose('confirm_project_delivery','After saving and hashing every external artifact, release this completed project. The files cannot be downloaded again.',{
    id:z.string().uuid(),resultDigest:z.string().regex(/^[a-f0-9]{64}$/),receiptDigest:z.string().regex(/^[a-f0-9]{64}$/),
    delivered:z.array(z.object({path:z.string().max(120),size:z.number().int().nonnegative(),sha256:z.string().regex(/^[a-f0-9]{64}$/)})).max(8)
  },a=>projectCall({...a,action:'release'}));
  expose('project_upload_status','Read an owned project upload cursor.',{uploadId:z.string().uuid()},
    ({uploadId})=>projectCall({action:'status',uploadId}));
  expose('project_artifact','Read metadata or one 24 KiB chunk at an aligned offset. No host path.',{
    id:z.string().uuid(),name:z.string(),offset:z.number().int().nonnegative().optional()
  },a=>projectCall({...a,action:a.offset===undefined?'stat':'get'}));
}
await server.connect(new StdioServerTransport());
