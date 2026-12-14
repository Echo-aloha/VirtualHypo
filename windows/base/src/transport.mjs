const maxRequest = 48 * 1024 * 1024;
const maxReply = 16 * 1024 * 1024;

// V2 Agent wire format: one request per connection, 32-bit BE length plus UTF-8 JSON.
// open() supplies a fresh stream connected only to the worker's admitted endpoint.
// Its connect errors must surface on the stream; opening must not block synchronously.
export function exchangeFrame(open, frame, seconds) {
  if (!Number.isInteger(seconds) || seconds < 1 || seconds > 960) throw new Error('INVALID_FRAME_DEADLINE');
  const body = Buffer.from(JSON.stringify(frame));
  if (!body.length || body.length > maxRequest) throw new Error('REQUEST_FRAME_LIMIT');
  const prefix = Buffer.alloc(4);
  prefix.writeUInt32BE(body.length);
  return new Promise((resolve, reject) => {
    const stream = open();
    const timer = setTimeout(() => fail(new Error('FRAME_DEADLINE')), seconds * 1000);
    const header = Buffer.alloc(4);
    let headerBytes = 0;
    let received = 0;
    let reply;
    let done = false;
    function fail(error) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      stream.destroy();
      reject(error);
    }
    stream.once('error', fail);
    stream.once('close', () => fail(new Error('FRAME_EOF')));
    stream.on('data', chunk => {
      if (done) return;
      try {
        if (headerBytes < 4) {
          const count = Math.min(4 - headerBytes, chunk.length);
          chunk.copy(header, headerBytes, 0, count);
          headerBytes += count;
          if (headerBytes < 4) return;
          const size = header.readUInt32BE();
          if (size === 0 || size > maxReply) throw new Error('REPLY_FRAME_LIMIT');
          reply = Buffer.allocUnsafe(size);
          chunk = chunk.subarray(count);
        }
        if (received + chunk.length > reply.length) throw new Error('UNEXPECTED_FRAME_DATA');
        received += chunk.copy(reply, received);
        if (received === reply.length) {
          const parsed = JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(reply));
          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('INVALID_REPLY_OBJECT');
          done = true;
          clearTimeout(timer);
          stream.destroy();
          resolve(parsed);
        }
      } catch (e) { fail(e); }
    });
    // Keep both writes on this socket. Callers must never replay after a transport error.
    stream.write(prefix);
    stream.write(body);
  });
}
