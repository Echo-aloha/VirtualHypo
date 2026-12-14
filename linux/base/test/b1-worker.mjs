import { spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { writeSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { connect, observation, peer, receipt, result, submit } from './b1-fixture.mjs';

const [mode, data, cut] = process.argv.slice(2);
const options = JSON.parse(data);
const here = fileURLToPath(import.meta.url);
if (mode === 'peer') {
  // Intentionally count every delivery, including duplicates. No peer-side deduplication.
  const db = new DatabaseSync(path.join(options.root, 'peer.sqlite'));
  db.prepare('INSERT INTO sends(attemptId) VALUES(?)').run(options.attemptId);
  db.close();
} else {
  const store = connect(options);
  if (mode === 'crash') {
    const stop = point => {
      if (cut !== point) return;
      writeSync(1, 'BREAK ' + point + '\n');
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
    };
    submit(store);
    stop('enqueue');
    store.observeFixture(observation);
    const claim = store.claim();
    stop('claim');
    store.prepare(claim);
    const {binding, token} = store.intent(claim, peer());
    stop('intent');
    const sent = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', here, 'peer',
      JSON.stringify({root: options.root, attemptId: binding.attemptId})], {timeout: 10000});
    if (sent.status !== 0) throw Error(String(sent.stderr));
    stop('send');
    store.running(token);
    store.result(token, result(binding));
    stop('result');
    const clean = store.cleanupIntent(token);
    const original = DatabaseSync.prototype.exec;
    // Child-only instrumentation. Pause with receipt, verdict and slot changes still uncommitted.
    DatabaseSync.prototype.exec = function(sql) {
      if (sql === 'COMMIT') stop('preCommit');
      return original.call(this, sql);
    };
    store.receipt(token, receipt(binding, clean));
    stop('postCommit');
    throw Error('breakpoint not reached');
  } else {
    process.send('ready');
    await once(process, 'message');
    const value = mode === 'submit' ? submit(store) : store.claim();
    store.close();
    process.send({value});
    process.disconnect();
  }
}
