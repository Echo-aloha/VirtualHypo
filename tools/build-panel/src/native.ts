import {createPanel} from '../../../client/image/src/panel-control.mjs';
import {ownerPolicy} from '../../../client/image/src/service-config.mjs.in';

// Cordis and OpenCode run in their own existing host processes. Neither creates an MCP client.
export function nativeEndpoint(harnessId:'opencode'|'deepseek') {
  const panel=createPanel({harnessId,readOwnerPolicy:ownerPolicy});
  return async function exchange(request:string){
    try {
      if(typeof request!=='string'||request.length>16384)throw Error('INVALID_FIELDS');
      const doc=JSON.parse(request);
      if(!doc||Object.keys(doc).sort().join(',')!=='action,args'||
          !['state','toggle','subroots','open_owner'].includes(doc.action))throw Error('INVALID_FIELDS');
      const data=await panel.invoke(doc.action,doc.args);
      return JSON.stringify({data});
    }catch(err){
      const code=(err as {code?:string}).code;
      return JSON.stringify({error:code&&/^[A-Z_]+$/.test(code)?code:'REQUEST_FAILED'});
    }
  };
}
