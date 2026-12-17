import { Remote,TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol';
import { nativeEndpoint } from './native';

export const name='virtualhypo';
const initializers:Function[]=[];
class VirtualHypoPanel extends TypertRemoteService {
  private dispatch=nativeEndpoint('deepseek');
  constructor(ctx:any){
    super(ctx,'virtualHypoPanel');
    for(const init of initializers)init.call(this);
  }
  // Keep the parameter name stable. Typert SRC mode derives its wire name from this method.
  async exchange(request:string) {
    if(this.ctx.invocation?.peer?.principal?.kind!=='owner')throw Error('OWNER_ONLY');
    return this.dispatch(request);
  }
}
Remote(VirtualHypoPanel.prototype.exchange,{
  kind:'method',name:'exchange',static:false,private:false,
  addInitializer:(fn:Function)=>initializers.push(fn)
});
export function apply(ctx:any){ new VirtualHypoPanel(ctx); }
