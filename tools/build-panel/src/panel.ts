import css from './styles.css';

type Role = 'linux'|'windows';
type Gate = {
  enabled:boolean, status:string, revision:string|null, effective:boolean,
  subroots:{path:string,valid:boolean}[]
};
export type Snapshot = {
  version:2,harness:string,global:{status:string,rootPath:string|null,excludeCount:number|null},
  roles:Record<Role,Gate>,limits:{subroots:number},ownerWindow?:string
};
export type Request = (action:string,args:Record<string,unknown>)=>Promise<Snapshot>;
const labels:Record<Role,string> = {linux:'Linux',windows:'Windows'};
const clients:Record<string,string> = {agy:'Antigravity',deepseek:'DeepSeek Harness',opencode:'OpenCode',codex:'Codex'};
const roles:Role[]=['linux','windows'];
const inheritPrompt='移除最后一个子目录后，将恢复继承全局允许的开发目录范围。是否继续？';
const messages:Record<string,string>={
  HARNESS_REVISION_CONFLICT:'设置已在其他窗口更新。请核对后重试。', OWNER_DISABLED:'总控已关闭，请先在全局控制面板中开启。',
  OWNER_CONTROL_UNAVAILABLE:'无法读取总控配置，已停止接入。',HARNESS_GATE_BUSY:'设置正在写入，请稍后重试。',
  HARNESS_GATE_UNAVAILABLE:'局部配置不可用，已暂停。',INVALID_SUBROOT:'请输入有效的相对子目录，最多 16 条，每条不超过 256 字节。',
  OWNER_EXCLUDED:'该目录与全局排除项冲突。',HARNESS_SUBROOT_MISSING:'目录不存在或路径不安全。',
  CONFIRM_INHERIT_REQUIRED:'请确认是否恢复继承全局范围。',
  CANCELLED:'已取消提权。',BUSY:'全局控制面板正在打开。',EXISTS:'窗口已存在，请从任务栏切换。',
  OPENED:'已打开全局控制面板。',FOCUSED:'已切换至全局控制面板。',STARTING:'正在启动全局控制面板。',
  OWNER_LAUNCH_FAILED:'未能打开全局控制面板，请核对安装和权限。',WINDOWS_REQUIRED:'仅支持 Windows 宿主。'
};
const icons:Record<string,string>={
  logo:'<path d="M12 2 2 7l10 5 10-5-10-5Z M2 12l10 5 10-5 M2 17l10 5 10-5"/>',
  link:'<path d="M14 4h6v6m0-6L10 14M10 6H5a1 1 0 0 0-1 1v12a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-5"/>',
  refresh:'<path d="M20 10a8 8 0 1 0-1 6M20 4v6h-6"/>',
  windows:'<path stroke="none" fill="currentColor" d="M2 5l8-1v7H2zm10-1.3L22 2v9H12zM2 13h8v7l-8-1zm10 0h10v9l-10-1.7z"/>',
  linux:'<path d="M4 4h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Z M6 9l3 3-3 3m6 0h5"/>',
  plus:'<path d="M12 5v14M5 12h14"/>',x:'<path d="m6 6 12 12M6 18 18 6"/>',
  folder:'<path d="M3 6a2 2 0 0 1 2-2h5l3 3h6a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM3 11h18"/>',
  shield:'<path d="M12 2 4 5v6q0 7 8 11 8-4 8-11V5zM9 12l2 2 4-5"/>'
};
function el<K extends keyof HTMLElementTagNameMap>(tag:K, cls='',text='') {
  const n=document.createElement(tag); n.className=cls; n.textContent=text; return n;
}
function icon(name:string){
  const n=document.createElementNS('http://www.w3.org/2000/svg','svg');
  n.setAttribute('viewBox','0 0 24 24');n.setAttribute('aria-hidden','true');
  n.innerHTML=icons[name]; // static paths only
  return n;
}
export function mountPanel(host:HTMLElement,request:Request,initial?:Snapshot){
  const dom=host.shadowRoot??host.attachShadow({mode:'open'});
  const style=el('style','',css),root=el('main','wrap');
  dom.replaceChildren(style,root);
  let data=initial,scope:Role='linux',busy=false,disposed=false,notice='',failed=false;
  const drafts={linux:'',windows:''};
  let confirmation:{role:Role,revision:string|null}|undefined;
  function button(text:string,cls:string,run:(event:MouseEvent)=>void,disabled=false){
    const n=el('button',cls,text);n.type='button';n.disabled=busy||disabled;
    n.onclick=e=>{if(!busy && !disposed)run(e)};return n;
  }
  function tabs(list:Role[],selected:Role,select:(k:Role)=>void){
    const nav=el('div','tabs');nav.setAttribute('role','group');
    for(const r of list){
      const b=button(labels[r],'tab',()=>{select(r);confirmation=undefined;render()});
      b.setAttribute('aria-pressed',String(selected===r));nav.append(b);
    }
    return nav;
  }
  async function send(action:string,args:Record<string,unknown>={}){
    if(busy||disposed)return;
    busy=true;notice='';failed=false;confirmation=undefined;render();
    try {
      const next=await request(action,args);
      if(next?.version!==2||!next.roles?.linux||!next.roles?.windows)throw Error('INVALID_RESPONSE');
      data=next;const code=next.ownerWindow;
      if(code)notice=messages[code]||code;
      if(action==='subroots')drafts[args.role as Role]='';
    }catch(error){
      const code=(error as Error).message;
      notice=messages[code]||'请求失败，请刷新后重试。';failed=true;
      if(action!=='state'){try{data=await request('state',{})}catch{data=undefined}}
      else data=undefined;
    }finally{busy=false;if(!disposed)render()}
  }
  function render(){
    root.replaceChildren();
    if(!data){
      const b=button('重试','line',()=>send('state'));
      root.append(el('strong','','VirtualHypo'),el('p','muted',notice||'正在读取接入状态…'));if(!busy&&notice)root.append(b);return;
    }
    const s=data,on=s.global.status==='ENABLED',off=s.global.status==='DISABLED';
    const header=el('header'),brand=el('div','brand'),mark=el('span','mark');
    mark.append(icon('logo'));brand.append(mark,el('h1','','VirtualHypo'));
    const owner=button('','owner '+(on?'on':'off'),e=>{
      if(e.isTrusted)void send('open_owner');
    });
    owner.title='打开 VirtualHypo 全局控制面板';owner.setAttribute('aria-label',owner.title);
    owner.append(el('i','dot'),document.createTextNode('全局总控 '+(on?'ON':off?'OFF':'不可用')),icon('link'));
    const sub=el('div','sub');const closed=el('span','closed','生产派单关闭');closed.prepend(icon('shield'));
    sub.append(el('span','',clients[s.harness]||'身份不可用'),closed);header.append(brand,owner,sub);root.append(header);
    if(notice||!on){
      const note=el('p',failed?'note error':'note',notice||messages[off?'OWNER_DISABLED':'OWNER_CONTROL_UNAVAILABLE']);
      note.setAttribute('role','status');root.append(note);
    }
    const access=el('section'),top=el('div','head');
    const reload=button(busy?'处理中':'刷新','link',()=>send('state'));reload.prepend(icon('refresh'));
    top.append(el('h2','','接入控制'),reload);access.append(top);
    for(const r of roles){
      const g=s.roles[r],row=el('div','row'),os=el('strong','os',labels[r]);os.prepend(icon(r));
      const status=g.status==='UNINITIALIZED_PAUSED'?'默认暂停':g.status==='UNAVAILABLE'?'配置异常':
        g.status==='MISSING_ID'?'缺少身份':g.effective?'已启用':g.enabled?'总控锁定':'已暂停';
      const pill=el('span',g.effective?'pill active':'pill',status);pill.prepend(el('i','dot'));
      const bad=['UNAVAILABLE','MISSING_ID'].includes(g.status);
      const toggle=button(g.enabled?'暂停接入':'启用接入',g.enabled?'line':'primary',event=>{
        if(event.isTrusted)void send('toggle',{role:r,enabled:!g.enabled,revision:g.revision});
      },bad||!on||!!confirmation);
      row.append(os,pill,toggle);access.append(row);
    }
    root.append(access);
    const card=el('section'),title=el('div','head');
    title.append(el('h2','','子目录白名单'),tabs(roles,scope,r=>scope=r));card.append(title);
    const g=s.roles[scope],paths=g.subroots.map(v=>v.path);
    const info=el('div','info');const dir=el('span','dir',s.global.rootPath||'目录不可用');
    dir.prepend(icon('folder'));dir.title=s.global.rootPath||'';
    info.append(dir,el('span','',s.global.excludeCount===null?'排除项未知':'全局排除 '+s.global.excludeCount+' 项'));card.append(info);
    const lock=!on||['MISSING_ID','UNAVAILABLE'].includes(g.status);
    if(confirmation){
      // Always submit the revision the user saw, never a revision from a later snapshot.
      const pending=confirmation;
      const box=el('div','confirm'),actions=el('div','buttons');
      box.setAttribute('role','group');box.setAttribute('aria-label',labels[pending.role]+' 白名单确认');
      const cancel=()=>{confirmation=undefined;render()};
      const back=button('取消','line',cancel);
      actions.append(back,button('确认移除','danger',event=>{
        if(event.isTrusted)void send('subroots',{role:pending.role,revision:pending.revision,subroots:[],confirmInherit:true});
      },lock));
      box.onkeydown=e=>{if(e.key==='Escape')cancel()};
      box.append(el('p','',inheritPrompt),actions);card.append(box);
      root.append(card);back.focus({preventScroll:true});return;
    }
    function confirmRemoval(){
      confirmation={role:scope,revision:g.revision};notice='';render();
    }
    const form=el('form'),input=el('input');input.placeholder='输入相对子目录';input.value=drafts[scope];
    input.setAttribute('aria-label',labels[scope]+' 相对子目录');input.disabled=lock||busy;
    const append=()=>{
      if(!lock&&!busy&&paths.length<s.limits.subroots&&input.value.trim()){
        void send('subroots',{role:scope,revision:g.revision,subroots:[...paths,input.value.trim()]});
      }
    };
    const add=button('添加','primary',e=>{if(e.isTrusted)append()},lock||paths.length>=s.limits.subroots);
    add.prepend(icon('plus'));
    input.oninput=()=>drafts[scope]=input.value;
    input.onkeydown=e=>{if(e.isTrusted&&e.key==='Enter'&&!e.isComposing){e.preventDefault();append()}};
    form.onsubmit=e=>e.preventDefault();
    form.append(input,add);card.append(form);
    if(lock)card.append(el('p','muted','当前不可编辑'));
    if(!paths.length&&!['UNAVAILABLE','MISSING_ID'].includes(g.status))card.append(el('p','muted','未设置白名单，继承全局允许范围。'));
    for(const item of g.subroots){
      const row=el('div','item'),name=el('span',item.valid?'path':'path error',item.path+(item.valid?'':' · 已失效'));
      const remove=button('','link',event=>{
        if(!event.isTrusted)return;
        if(paths.length===1)confirmRemoval();
        else void send('subroots',{role:scope,revision:g.revision,subroots:paths.filter(p=>p!==item.path)});
      },lock);
      remove.title='移除 '+item.path;remove.setAttribute('aria-label',remove.title);remove.append(icon('x'));row.append(name,remove);card.append(row);
    }
    if(paths.length>1&&!lock)card.append(button('清空','link',e=>{if(e.isTrusted)confirmRemoval()}));
    root.append(card);
  }
  if(initial)render();else void send('state');
  return {
    update(next:Snapshot){
      if(busy||disposed||next?.version!==2)return;
      if(confirmation&&next.roles[confirmation.role].revision!==confirmation.revision){
        confirmation=undefined;
        void send('state').then(()=>{if(!disposed&&data){notice=messages.HARNESS_REVISION_CONFLICT;failed=true;render()}});
        return;
      }
      data=next;render();
    },
    dispose(){disposed=true;dom.replaceChildren()}
  };
}
