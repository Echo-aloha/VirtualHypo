import { Schema } from 'effect';
import { Ipc, Plugin, Panel, MenuItem } from '@opencode/plugin/gui';
import { onCleanup } from 'solid-js';
import { embedded } from './embedded';

const token=Ipc.define({id:'virtualhypo.panel',methods:{exchange:{input:Schema.String,output:Schema.String}}});
export default Plugin.define({
  os:['windows'],
  main(ctx:any){
    const {nativeEndpoint}=require('./native');
    ctx.provide(token,{exchange:nativeEndpoint('opencode')});
  },
  setup(ctx:any){
    const tab={id:'main',title:'VirtualHypo',closable:'compact',fallback:true};
    ctx.add(Panel,{
      id:'main',region:'side',
      list:({open}:any)=>open.includes('main')?[tab]:[],
      render(){
        const host=document.createElement('div');
        const api=ctx.main(token);
        onCleanup(embedded(host,request=>api.exchange(request)));
        return host;
      }
    });
    ctx.add(MenuItem,()=>{
      const session=ctx.sessions.current();
      const key=ctx.id+':main';
      return {id:'open',menu:'session.panel',title:'VirtualHypo',icon:'folder',
        opened:!!session&&ctx.layout.state(key,session)!=='closed',
        run:()=>{if(session)ctx.layout.open(key,session)}
      };
    });
  }
});
