// Nonproduction contract fixture. Ephemeral per-node test proofs, never a Windows SID.
import net from 'node:net';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { checkRole, uuid } from '../src/service-config.mjs';
import { failure, frameLimit } from '../src/local-protocol.mjs';

export function endpoint(scope,role) {
  checkRole(role);
  if (process.platform!=='win32' || !uuid.test(scope)) throw failure('TEST_SCOPE_REQUIRED');
  return '\\\\.\\pipe\\VirtualHypoV3.fixture.'+scope+'.'+role;
}
function mac(role,label,...parts) {
  const key=process.env['VH3_FIXTURE_'+role.toUpperCase()];
  if (!/^[a-f0-9]{64}$/.test(key??'')) throw failure('TEST_PROOF_REQUIRED');
  const hash=createHmac('sha256',Buffer.from(key,'hex')).update(label);
  for (const p of parts) hash.update(p);
  return hash.digest();
}

export function channel(socket) {
  const deadline=setTimeout(()=>socket.destroy(failure('DEADLINE')),5000);
  socket.setTimeout(2000,()=>socket.destroy(failure('DEADLINE')));
  socket.on('error',()=>{});
  socket.once('close',()=>clearTimeout(deadline));
  // Keep unread data in the stream buffer. Only the requested length is allocated.
  async function read(n) {
    if (n<=0 || n>frameLimit) throw failure('FRAME_LIMIT');
    const result=Buffer.alloc(n);
    let offset=0;
    while (!socket.destroyed && !socket.readableEnded) {
      if (socket.readableLength) {
        const data=socket.read(Math.min(n-offset,socket.readableLength));
        offset+=data.copy(result,offset);
        if (offset===n) return result;
        continue;
      }
      await new Promise((resolve,reject)=>{
        function done(err) {
          socket.off('readable',ready).off('end',ended).off('close',ended).off('error',done);
          if (err) reject(err); else resolve();
        }
        function ready(){done();}
        function ended(){done(failure('DISCONNECTED'));}
        socket.once('readable',ready).once('end',ended).once('close',ended).once('error',done);
      });
    }
    throw failure('DISCONNECTED');
  }
  async function write(data) {
    await new Promise((resolve,reject)=>socket.write(data,e=>e?reject(e):resolve()));
  }
  return {read,write};
}

export async function authenticate(io,role) {
  const challenge=randomBytes(32);
  await io.write(challenge);
  const nonce=await io.read(32);
  if (!timingSafeEqual(await io.read(32),mac(role,'server',challenge,nonce))) {
    throw failure('SERVER_IDENTITY_MISMATCH');
  }
  return {challenge,nonce};
}
export function signedFrame(role,session,bytes,label='request') {
  const size=Buffer.alloc(4);
  size.writeUInt32BE(bytes.length);
  return Buffer.concat([size,mac(role,label,session.challenge,session.nonce,bytes),bytes]);
}
export async function receive(io,role,session,label='response') {
  const size=(await io.read(4)).readUInt32BE();
  if (!size || size>frameLimit) throw failure('FRAME_LIMIT');
  const signature=await io.read(32);
  const body=await io.read(size);
  if (!timingSafeEqual(signature,mac(role,label,session.challenge,session.nonce,body))) throw failure('ACCESS_DENIED');
  return body;
}

export async function fixtureCall(scope,role,body) {
  return fixtureExchange(endpoint(scope,role), role, body);
}

export async function fixtureExchange(address,role,body,ms=5000) {
  if (Buffer.byteLength(body)>frameLimit) throw failure('FRAME_LIMIT');
  const deadline=performance.now()+ms;
  let socket,timer,io;
  try {
    for(let attempt=0;;attempt++){
      const left=deadline-performance.now();
      if(left<=0)throw failure('DEADLINE');
      socket=net.connect(address);
      timer=setTimeout(()=>socket.destroy(failure('DEADLINE')),left);
      io=channel(socket);
      try{await once(socket,'connect');break;}
      catch(error){
        // During a B2 burst Windows may report no available pipe instance.
        // Retry only a failed open, never an authentication or a sent request.
        const backoff=10 * 2**attempt;
        if(!address.endsWith('.b2')||error.code!=='ENOENT'||attempt>=4||
            socket.bytesWritten!==0||socket.bytesRead!==0||performance.now()+backoff>=deadline)throw error;
        clearTimeout(timer);
        socket.destroy();
        await delay(backoff);
      }
    }
    const session=await authenticate(io,role);
    await io.write(signedFrame(role,session,Buffer.from(body)));
    return (await receive(io,role,session)).toString('utf8');
  } catch (e) {
    if (['ENOENT','ECONNREFUSED','EPIPE','ECONNRESET','DISCONNECTED'].includes(e.code)) throw failure('SERVICE_UNAVAILABLE');
    throw e;
  } finally { clearTimeout(timer); socket?.destroy(); }
}

export async function serveFixture(socket,role,core) {
  const io=channel(socket);
  try {
    const session={challenge:await io.read(32),nonce:randomBytes(32)};
    await io.write(Buffer.concat([session.nonce,mac(role,'server',session.challenge,session.nonce)]));
    const body=await receive(io,role,session,'request');
    if (socket.readableLength!==0) throw failure('EXTRA_DATA');
    const result=await core.handle(body,'S-1-0-0');
    if (result === undefined) return;
    await io.write(signedFrame(role,session,Buffer.from(JSON.stringify(result)),'response'));
    socket.end();
  } catch { socket.destroy(); }
}
