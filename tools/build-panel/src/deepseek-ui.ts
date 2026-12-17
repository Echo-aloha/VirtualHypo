import React from 'react';
import { embedded } from './embedded';

const codec={mode:'strict',typeSymbol:'string',create:()=>({
  parse(value:unknown){if(typeof value!=='string')throw Error('INVALID_FIELDS');return value;}
})};
const service='virtualHypoPanel';
const id='virtualhypo';
const contribution={
  package:'dsh-virtualhypo',
  descriptors:[{
    id:'dsh-virtualhypo#virtualHypoPanel/exchange',service,namespace:service,method:'exchange',
    invocation:{kind:'direct'},parameters:[{name:'request',wire:'request',source:'json',codec}],result:codec
  }]
};
export const inject=['slots','remote'];
export async function apply(ctx:any){
  await ctx.remote.$mount(contribution);
  ctx.inject(['remote.virtualHypoPanel'],(scope:any)=>{
    function Page(){
      const target=React.useRef<HTMLDivElement>(null);
      React.useEffect(()=>embedded(target.current!,async request=>{
        const result=await scope.remote.virtualHypoPanel.exchange(request);
        if(!result.ok)throw Error(result.error?.code||'REQUEST_FAILED');
        return result.value;
      }),[]);
      return React.createElement('div',{ref:target,style:{height:'100%',minHeight:0}});
    }
    function Icon(){
      return React.createElement('svg',{viewBox:'0 0 24 24',width:18,height:18,fill:'none',stroke:'currentColor',strokeWidth:1.8},
        React.createElement('path',{d:'M12 2 2 7l10 5 10-5-10-5ZM2 12l10 5 10-5M2 17l10 5 10-5'}));
    }
    scope.effect(()=>scope.slots.inject('main',()=>scope.slots.register({name:'main',key:id},Page)));
    scope.effect(()=>scope.slots.inject('sidebar.panellist',()=>scope.slots.register({
      name:'sidebar.panellist',id,order:30,label:'VirtualHypo'
    },Icon)));
  });
}
