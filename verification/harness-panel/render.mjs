// Standalone offline fixture: no installed app, network requests, real MCP, config or WPF.
import fs from 'node:fs';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';
const [exe,out]=process.argv.slice(2);
const lab=fs.mkdtempSync(path.join(tmpdir(),'vh305-views-'));
const root=path.resolve(import.meta.dirname,'../..');
const source=rel=>fs.readFileSync(path.join(root,rel),'utf8');
const apps=({html,theme})=>{
   const frame=document.createElement('iframe');
   window.addEventListener('message',async e=>{
    if(e.source!==frame.contentWindow||e.data?.id==null)return;
    const m=e.data;
    let result={};
    if(m.method==='ui/initialize')result={protocolVersion:m.params.protocolVersion,
      hostInfo:{name:'offline',version:'1.0.0'},hostCapabilities:{serverTools:{}},hostContext:{theme,displayMode:'inline'}};
    else if(m.method==='tools/call'){
      const r=JSON.parse(await window.simulate(JSON.stringify({action:m.params.name.slice('vh_panel_'.length),args:m.params.arguments})));
      result=r.error?{isError:true,content:[{type:'text',text:JSON.stringify({code:r.error})}]}:{structuredContent:r.data,content:[]};
    }
    frame.contentWindow.postMessage({jsonrpc:'2.0',id:m.id,result},'*');
   });
   document.querySelector('#app').append(frame);frame.srcdoc=html;
  };
const dsh=async code=>{
    const registrations=[],effects=[];
    let adapter;
    const React={useRef:()=>({current:null}),useEffect:fn=>effects.push(fn),createElement(tag,props){
      const el=document.createElement(tag);if(props?.ref)props.ref.current=el;return el;
    }};
    window.__ModuleLoader__={load(value){adapter=value.factory(name=>{if(name!=='react')throw Error(name);return React})}};
    Function(code)();
    const ctx={inject:(_,fn)=>fn(ctx),effect:fn=>fn(),
      remote:{$mount:async c=>{if(c.descriptors[0].parameters[0].codec.mode!=='strict')throw Error('codec')},
        virtualHypoPanel:{exchange:async request=>({ok:true,value:await window.simulate(request)})}},
      slots:{inject:(_,fn)=>fn(),register:(spec,view)=>registrations.push({spec,view})}};
    await adapter.apply(ctx);
    const main=registrations.find(x=>x.spec.name==='main');
    document.querySelector('#app').append(main.view());effects.forEach(fn=>fn());
    return registrations.map(x=>x.spec.name);
  };
const oc=code=>{
    const module={exports:{}};
    const sdk={Ipc:{define:x=>x},Plugin:{define:x=>x},Panel:'Panel',MenuItem:'MenuItem'};
    const requires={'solid-js':{onCleanup(){}},effect:{Schema:{String:'string'}},'@opencode/plugin/gui':sdk};
    Function('require','module','exports',code)(id=>{if(!requires[id])throw Error(id);return requires[id]},module,module.exports);
    const entries={};
    let opened;
    module.exports.default.setup({id:'virtualhypo',sessions:{current:()=>({})},layout:{state:()=> 'closed',open:key=>{opened=key}},
      add:(name,value)=>entries[name]=value,main:token=>({exchange:window.simulate})});
    entries.MenuItem().run();
    document.querySelector('#app').append(entries.Panel.render({}));
    return [Object.keys(entries),entries.MenuItem().title,entries.Panel.list({open:['main']}).length,opened];
  };

async function run(id,theme,script){
  const native=['opencode','deepseek'].includes(id),target=document.querySelector('#app');
  const local=()=>({status:'UNINITIALIZED_PAUSED',enabled:false,effective:false,revision:null,subroots:[]});
  const model={version:2,harness:id,global:{status:'ENABLED',rootPath:'C:\\ExampleWorkspace',excludeCount:2},dispatchable:false,
    limits:{subroots:16},roles:{linux:local(),windows:local()}};
  const actions=[];
  let wire=0;
  window.simulate=async raw=>{
    const {action,args}=JSON.parse(raw);
    actions.push(action);
    const g=model.roles[args.role];
    if(g&&args.revision!==g.revision)return JSON.stringify({error:'HARNESS_REVISION_CONFLICT'});
    if(action==='toggle'){g.enabled=args.enabled;g.effective=g.enabled;g.status=g.enabled?'ENABLED':'PAUSED';}
    else if(action==='subroots'){
      if(!args.subroots.length&&args.confirmInherit!==true)throw Error('confirmation missing');
      g.subroots=args.subroots.map(path=>({path,valid:true}));
    }else if(!['state','open_owner'].includes(action))throw Error(action);
    if(g)g.revision=String(++wire).padStart(32,'0');
    return JSON.stringify({data:action==='open_owner'?{...model,ownerWindow:'CANCELLED'}:model});
  };
  const check=(ok,reason)=>{if(!ok)throw Error(reason)};
  if(id==='deepseek')check(JSON.stringify(await dsh(script))==='["main","sidebar.panellist"]','Cordis slots');
  else if(id==='opencode')check(JSON.stringify(oc(script))==='[["Panel","MenuItem"],"VirtualHypo",1,"virtualhypo:main"]','GUI entry');
  else apps({html:script,theme});
  const wait=()=>new Promise(resolve=>setTimeout(resolve,25));
  const getRoot=()=>native?target.firstElementChild?.shadowRoot:target.firstElementChild?.contentDocument?.getElementById('app')?.shadowRoot;
  for(let n=0;n<60&&!getRoot()?.querySelector('h1');n++)await wait();
  const dom=getRoot();
  check(dom?.querySelectorAll('h1').length===1,'one heading');
  const get=s=>dom.querySelector(s),all=s=>Array.from(dom.querySelectorAll(s));
  // Synthetic unit input to the bound handler. A DOM .click() must still fail the real trust check.
  const click=async s=>{const el=get(s);check(el&&!el.disabled,'button '+s);el.onclick({isTrusted:true});await wait()};
  const add=async name=>{const input=get('form input');input.value=name;input.dispatchEvent(new Event('input'));await click('form button')};
  const tab=i=>click('.tab:nth-child('+i+')');
  const refresh=()=>click('section:first-of-type .head button');
  check(all('section').length===2&&all('.row').length===2&&all('.pill').every(el=>el.textContent==='默认暂停'),'initial');
  get('.owner').click();get('.row button').click();await wait();
  check(actions.every(a=>a==='state'),'synthetic click denied');
  await click('.row button');
  check(model.roles.linux.enabled&&!model.roles.windows.enabled,'separate Linux');
  await click('.row:nth-child(3) button');check(model.roles.windows.enabled,'enable Windows');
  await click('.row:nth-child(3) button');check(!model.roles.windows.enabled,'pause Windows');
  await add('project-a');await add('project-b');
  await tab(2);check(!get('.path'),'subroots independent');await tab(1);
  check(get('main').scrollWidth<=get('main').clientWidth+1,'horizontal overflow');
  if(location.search==='?confirm'){
    await click('.item button');await click('.item button');
    check(!!get('.confirm'),'last removal');
  }
  if(location.search==='?checks'){
    const prompt='移除最后一个子目录后，将恢复继承全局允许的开发目录范围。是否继续？';
    const clear='section:last-child > button.link',last='.item button';
    const cancel=async s=>{
      const before=JSON.stringify(model),n=actions.length;
      await click(s);check(get('.confirm p')?.textContent===prompt,'same prompt');
      await click('.confirm .line');
      check(!get('.confirm')&&JSON.stringify(model)===before&&n===actions.length,'cancel without requests');
    };
    for(const [i,role] of [[1,'linux'],[2,'windows']]){
      await tab(i);
      if(i===2){await add('project-a');await add('project-b')}
      await cancel(clear);
      await click(last);check(all('.item').length===1&&!get('.confirm'),'direct partial');
      await cancel(last);
      await click(last);
      const g=model.roles[role];g.revision='a'.repeat(32);g.subroots=[{path:'newer',valid:true}];
      await click('.confirm .danger');
      check(get('.error')?.textContent.includes('其他窗口')&&get('.path')?.textContent==='newer'&&actions.at(-1)==='state','conflict reread');
      await click(last);await click('.confirm .danger');
      check(!g.subroots.length&&get('.muted').textContent.includes('继承'),'last confirmed');
      await add('demo');await add('test');await click(clear);await click('.confirm .danger');
      check(!g.subroots.length,'clear confirmed');
    }
    for(const status of ['DISABLED','UNAVAILABLE']){
      model.global.status=status;
      for(const role of Object.values(model.roles))role.effective=false;
      await refresh();
      check(get('.owner').textContent.includes(status==='DISABLED'?'OFF':'不可用')&&!get('.owner').disabled&&all('.row button').every(b=>b.disabled),'owner priority');
      await click('.owner');check(get('.note').textContent.includes('已取消'),'mock owner cancel');
    }
  }
  document.body.dataset.proof='PASS:'+actions.join(',');
}
const results=[];
fs.mkdirSync(out,{recursive:true});
for(const [id,title,width,dark] of [
 ['agy','Antigravity',360,false],['deepseek','DeepSeek Harness',530,true],
 ['opencode','OpenCode',306,true],['codex','Codex',420,false]
]){
 const theme=dark?'dark':'light';
 const body=source(id==='deepseek'?'tools/build-panel/dist/deepseek/client.js':
     id==='opencode'?'tools/build-panel/dist/opencode/gui-experimental.cjs':'client/image/ui/panel.html');
 const file=path.join(lab,id+'.html');
 const data=JSON.stringify(body).replaceAll('<','\\u003c');
 const page='<!doctype html><html lang="zh-CN" data-theme="'+theme+'"><meta charset="UTF-8">'+
   '<meta http-equiv="Content-Security-Policy" content="default-src \x27none\x27; script-src \x27unsafe-inline\x27 \x27unsafe-eval\x27; style-src \x27unsafe-inline\x27; frame-src \x27self\x27; connect-src \x27none\x27">'+
   '<style>body{margin:0;width:'+width+'px;background:'+(dark?'#101a21':'#f1f6f7')+'}iframe{display:block;border:none;width:100%;height:496px}#fixture{font:12px sans-serif;color:'+(dark?'#abbbbf':'#516872')+';padding:8px 12px}#app{height:496px;width:'+width+'px}</style>'+
   '<body><div id="fixture">'+title+' · 离线模拟宿主</div><div id="app"></div>'+
   '<script>const apps='+apps+',dsh='+dsh+',oc='+oc+';('+run+')("'+id+'","'+theme+'",'+data+').catch(e=>{document.body.dataset.proof="FAILED:"+e.message});</script></body></html>';
 fs.writeFileSync(file,page);
 for(const mode of (id==='codex'?['check','view','confirm']:['check','view'])){
   const check=mode==='check';
   const flags=['--headless','--disable-background-networking','--disable-sync','--no-first-run','--no-default-browser-check',
     '--disable-component-update','--user-data-dir='+path.join(lab,id+'-'+mode),
     '--window-size='+width+',531','--force-device-scale-factor=1.5','--virtual-time-budget=3200',
     check?'--dump-dom':'--screenshot='+path.join(out,mode==='confirm'?'confirm.png':id+'.png'),pathToFileURL(file).href+(check?'?checks':mode==='confirm'?'?confirm':'')];
   const r=spawnSync(exe,flags,{windowsHide:true,encoding:'utf8',timeout:28000,maxBuffer:5*1024*1024});
   assert.equal(r.status,0,r.stderr?.slice(-400)||String(r.error));
   if(check){
     const proof=r.stdout.match(/<body data-proof="([^"]+)"/)?.[1];
     console.log(id,width,theme,proof);
     assert(proof?.startsWith('PASS:'),'fixture: '+id+' '+proof);
     results.push({id,width,theme,proof,kind:'synthetic host, actual browser'});
   }else assert(fs.statSync(path.join(out,mode==='confirm'?'confirm.png':id+'.png')).size>2000);
 }
}
fs.writeFileSync(path.join(out,'interactions.json'),JSON.stringify(results,null,2));
