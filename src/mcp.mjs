import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { schemas, call, errorInfo } from './api.mjs'

const server = new McpServer({ name: 'virtualhypo', version: '0.1.0' })
const descriptions = {
  vm_control: 'Control a configured VM. Only status may omit vm. keep_alive requires minutes.',
  vm_exec: 'Run a Bash or Windows PowerShell command. timeout in seconds (default 120).',
  vm_push: 'Copy a host file or merge a host directory into an absolute guest path.',
  vm_pull: 'Copy an absolute guest path to a new host path. Existing targets are refused.',
  vm_snapshot: 'List or change checkpoints. Changes require an exact unique name. Restore shuts down the VM.'
}
for (const [name, description] of Object.entries(descriptions)) {
  server.registerTool(name, { description, inputSchema: schemas[name] }, async args => {
    try {
      return { content: [{ type: 'text', text: JSON.stringify(await call(name, args)) }] }
    } catch (e) {
      return { isError: true, content: [{ type: 'text', text: JSON.stringify(errorInfo(e)) }] }
    }
  })
}
await server.connect(new StdioServerTransport())
