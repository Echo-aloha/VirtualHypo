import {mountPanel} from './panel';
export function embedded(host:HTMLElement,send:(request:string)=>Promise<string>){
  host.style.cssText='width:100%;height:100%;min-width:0;min-height:0;overflow:auto';
  const media=matchMedia('(prefers-color-scheme: dark)');
  const sync=()=>{
    const mode=getComputedStyle(host).colorScheme;
    const theme=document.documentElement.dataset.theme??document.documentElement.getAttribute('data-color-scheme');
    const dark=theme==='dark'||document.documentElement.classList.contains('dark')||
      (theme!=='light'&&(mode==='dark'||(mode!=='light'&&media.matches)));
    host.dataset.theme=dark?'dark':'light';
  };
  const observer=new MutationObserver(sync);
  observer.observe(document.documentElement,{attributes:true,attributeFilter:['class','data-theme','data-color-scheme','style']});
  media.addEventListener('change',sync);sync();
  const panel=mountPanel(host,async(action,args)=>{
    const reply=JSON.parse(await send(JSON.stringify({action,args})));
    if(reply.error)throw Error(reply.error);
    return reply.data;
  });
  return ()=>{panel.dispose();observer.disconnect();media.removeEventListener('change',sync)};
}
