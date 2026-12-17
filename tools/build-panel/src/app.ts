import { App, applyDocumentTheme, applyHostStyleVariables } from '@modelcontextprotocol/ext-apps';
import { mountPanel, type Snapshot } from './panel';
const app = new App({ name: 'VirtualHypo', version: '3.0.5' }, {});
const host=document.getElementById('app')!;
let panel: ReturnType<typeof mountPanel> | undefined;
let initial: Snapshot | undefined;
function theme(ctx:any) {
  if (ctx?.theme) applyDocumentTheme(ctx.theme);
  if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
  host.dataset.theme=ctx?.theme|| (matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light');
}
app.onhostcontextchanged=theme;
app.ontoolresult=(result:any)=>{
  if (result.structuredContent?.version===2) {
    initial=result.structuredContent;
    if(initial)panel?.update(initial);
  }
};
app.connect().then(()=>{
  theme(app.getHostContext());
  panel=mountPanel(host,async(action,args)=>{
    const reply=await app.callServerTool({name:'vh_panel_'+action,arguments:args});
    if(reply.isError){
      let code='REQUEST_FAILED';
      try { code=JSON.parse((reply.content[0] as any).text).code; } catch {}
      throw Error(code);
    }
    return reply.structuredContent as Snapshot;
  },initial);
}).catch(()=>{host.textContent='无法连接 VirtualHypo，请检查宿主 MCP Apps 支持。'});
