import fs from 'node:fs';
import path from 'node:path';
import esbuild from 'esbuild';

const root=import.meta.dirname;
const repo=path.resolve(root,'../..');
const output=path.join(root,'dist');
const client='client/image/src/service-config.mjs.in';
const options={absWorkingDir:root,write:false,bundle:true,target:'es2022',loader:{'.css':'text'},charset:'utf8'};
const compile=async(entry,opts={})=>(await esbuild.build({
  ...options,entryPoints:['src/'+entry],...opts
})).outputFiles[0].text;
const site={
  name:'fixed-windows-policy',
  setup(ctx){
    ctx.onLoad({filter:/service-config\.mjs\.in$/},args=>{
      if(args.path!==path.join(repo,client))throw Error('Unexpected role');
      const source=fs.readFileSync(args.path,'utf8');
      const contents=source.replace('@@VH_HOST_ROOT_1@@',String.raw`C:\\Program Files`);
      if(contents===source||contents.includes('@@VH_'))throw Error('Unresolved binding');
      return {contents,loader:'js'};
    });
  }
};
const app=await compile('app.ts',{format:'esm',minify:true});
const html=`<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>VirtualHypo</title><style>html,body{margin:0;background:transparent}</style></head>
<body><div id="app"></div><script type="module">${app.replaceAll('</script>', '<\\/script>')}</script></body></html>
`;
if(Buffer.byteLength(html)>1048576)throw Error('panel too large');
const host=await compile('deepseek-host.ts',{platform:'node',format:'esm',external:['@deepseek-ai/dsh-typert-protocol'],plugins:[site]});
const ui=await compile('deepseek-ui.ts',{format:'cjs',external:['react'],
  banner:{js:'window.__ModuleLoader__.load({id:"dsh-virtualhypo",factory(require){const module={exports:{}};const exports=module.exports;'},
  footer:{js:'return module.exports;}});'}});
const oc=await compile('opencode.ts',{platform:'node',format:'cjs',external:['effect','@opencode/plugin/gui','solid-js'],plugins:[site],
  define:{'import.meta.dirname':'undefined'}});
for(const role of ['client/base','client/image','linux/base','linux/image/Controller','windows/base','windows/image']){
  fs.writeFileSync(path.join(repo,role,'ui/panel.html'),html);
}
for(const name of ['deepseek','opencode'])fs.cpSync(path.join(root,'adapters',name),path.join(output,name),{recursive:true});
fs.writeFileSync(path.join(output,'deepseek/index.js'),host);
fs.writeFileSync(path.join(output,'deepseek/client.js'),ui);
fs.writeFileSync(path.join(output,'opencode/gui-experimental.cjs'),oc);
console.log(JSON.stringify({panel:Buffer.byteLength(html),deepseek:[host.length,ui.length],opencode:oc.length}));
