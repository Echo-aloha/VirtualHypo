import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { initialize } from './b1-fixture.mjs';
import { paths, seal, association } from '../src/fixture-authority.mjs';
import { requireThat, validateDeployment, uuid, digest } from '../src/task-model.mjs';
import { endpoint, fixtureExchange } from './fixture-pipe.mjs';

export function checked(c) {
  const lab = fs.realpathSync(process.cwd());
  validateDeployment(c.deployment);
  requireThat(path.basename(lab) === 'B2-verify' && path.basename(path.dirname(lab)) === 'test-output' &&
    uuid(c.scope) && uuid(c.dbId) && c.root === path.join(lab,'run-' + c.scope) &&
    fs.realpathSync(c.root) === c.root && fs.realpathSync(path.join(c.root,c.deployment.platform)) ===
    path.join(c.root,c.deployment.platform), 'INVALID_B2_FIXTURE');
  return c;
}
export function provision(root, platform) {
  const {deployment, dbId, checkpoint} = initialize(root, platform);
  const c = checked({root, deployment, dbId, scope: path.basename(root).slice(4)});
  function create(name, schema, ...args) {
    const p = paths(c)[name];
    fs.closeSync(fs.openSync(p, 'wx'));
    const db = new DatabaseSync(p);
    try {
      db.exec('PRAGMA synchronous=FULL; ' + schema);
      db.prepare('INSERT INTO ' + ({gate:'gate',anchor:'authority',checkpoint:'watermark',peer:'identity'})[name] +
        ' VALUES(' + args.map(() => '?').join(',') + ')').run(...args);
    } finally { db.close(); }
  }
  const head = seal(c, checkpoint);
  create('gate','CREATE TABLE gate(deployment TEXT)',association(c));
  create('anchor',`CREATE TABLE authority(k INTEGER PRIMARY KEY,epoch INTEGER,instance TEXT,proof TEXT,
    stable TEXT NOT NULL,pending TEXT) STRICT`,1,1,null,null,head,null);
  create('checkpoint','CREATE TABLE watermark(k INTEGER PRIMARY KEY,body TEXT NOT NULL) STRICT',1,head);
  create('peer',`CREATE TABLE identity(deployment TEXT,boot TEXT,epoch INTEGER,instance TEXT) STRICT;
    CREATE TABLE attempts(id TEXT PRIMARY KEY,binding TEXT,started INTEGER,due INTEGER,timeout INTEGER,
      result TEXT,ack TEXT,receipt TEXT,runs INTEGER,starts INTEGER,cleans INTEGER,cancels INTEGER,
      queries INTEGER) STRICT;
    CREATE TABLE faults(name TEXT PRIMARY KEY) STRICT;
    CREATE TABLE ingress(runs INTEGER NOT NULL) STRICT;
    INSERT INTO ingress VALUES(0);`,association(c),randomUUID(),1,null);
  return c;
}

export const address = c => endpoint(c.scope, c.deployment.platform) + '.peer';
export function transport(c, authority) {
  return async (op, params = {}, budget = 650) => {
    const requestId = randomUUID();
    const envelope = {requestId, deployment: association(c), owner: authority.owner,
      ticket: authority.ticket, deadline: Date.now() + budget, op, params};
    const reply = JSON.parse(await fixtureExchange(address(c), 'peer', JSON.stringify(envelope), budget));
    requireThat(reply.requestId === requestId && reply.deployment === envelope.deployment &&
      reply.op === op && digest(reply.owner) === digest(authority.owner), 'INVALID_PEER_REPLY');
    requireThat(!reply.error, reply.error, 'PEER');
    return reply.data;
  };
}
