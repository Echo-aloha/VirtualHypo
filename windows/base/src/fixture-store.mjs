import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fixturePaths } from './service-config.mjs';

export function initFixture(scope, role) {
  const {root, db} = fixturePaths(scope, role);
  for (const dir of ['config','state','logs','artifacts']) fs.mkdirSync(path.join(root,dir), {recursive:true});
  fs.closeSync(fs.openSync(db, 'wx'));
  const conn = new DatabaseSync(db);
  try {
    conn.exec('BEGIN; CREATE TABLE fixture_meta(scope TEXT,role TEXT); CREATE TABLE probes(id TEXT PRIMARY KEY, sid TEXT NOT NULL);');
    conn.prepare('INSERT INTO fixture_meta VALUES(?,?)').run(scope,role);
    conn.exec('COMMIT');
  } finally { conn.close(); }
}

export function openFixture(scope, role) {
  const {db} = fixturePaths(scope,role);
  if (!fs.statSync(db, {throwIfNoEntry:false})?.size) throw new Error('TEST_STATE_MISSING');
  const conn = new DatabaseSync(db);
  try {
    conn.exec('PRAGMA locking_mode=EXCLUSIVE; BEGIN EXCLUSIVE; COMMIT;');
    const info = conn.prepare('SELECT * FROM fixture_meta').all();
    if (info.length !== 1 || info[0].role !== role || info[0].scope !== scope) throw new Error('TEST_STATE_BINDING');
    if (conn.prepare('PRAGMA quick_check').get().quick_check !== 'ok') throw new Error('TEST_STATE_CORRUPT');
    const insert = conn.prepare('INSERT INTO probes VALUES(?,?) ON CONFLICT(id) DO NOTHING');
    const read = conn.prepare('SELECT id FROM probes WHERE id=? AND sid=?');
    const count = conn.prepare('SELECT count(*) AS n FROM probes');
    return { close: () => conn.close(), probe(id,sid,write) {
      if (write && !read.get(id,sid)) {
        if (count.get().n >= 1024) throw new Error('TEST_QUOTA');
        if (!insert.run(id,sid).changes) throw new Error('ACCESS_DENIED');
      }
      return {id, recorded: Boolean(read.get(id,sid)), fixture:true, dispatchable:false};
    }};
  } catch (error) { conn.close(); throw error; }
}
