import net from 'node:net';
import { once } from 'node:events';
import { openController } from '../src/service-core.mjs';
import { endpoint, serveFixture } from './fixture-pipe.mjs';

const [role,mode]=process.argv.slice(2);
const scope=process.env.VH3_SCOPE;
const address=endpoint(scope,role);
const core=openController(scope,role);
const active=new Set();
const server=net.createServer(socket=>{
  active.add(socket);
  socket.once('close',()=>active.delete(socket));
  if (mode!=='stall') void serveFixture(socket,role,core);
  else socket.on('error',()=>{});
});
server.maxConnections=8;
server.listen({path:address,exclusive:true});
await once(server,'listening');
process.stdout.write('READY\n');
function stop() {
  server.close();
  for (const socket of active) socket.destroy();
  core.close();
  process.stdin.destroy();
}
process.stdin.once('data',stop);
process.stdin.once('end',()=>{ if (server.listening) stop(); });
process.stdin.resume();
