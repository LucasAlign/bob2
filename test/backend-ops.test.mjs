import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync,rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { acquireDatabaseLock } from '../backend/instance-lock.mjs';
import { backupDatabase } from '../backend/backup.mjs';

test('standalone database has exclusive worker startup and a verified WAL-safe backup',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'bob-lock-'));
  const source=join(dir,'bob.sqlite'),destination=join(dir,'backup.sqlite');
  const unlock=acquireDatabaseLock(source);
  let db;
  try{
    assert.throws(()=>acquireDatabaseLock(source),/already locked/);
    db=new DatabaseSync(source);
    db.exec("PRAGMA journal_mode=WAL; CREATE TABLE test (value TEXT); INSERT INTO test VALUES ('committed');");
    await backupDatabase(source,destination);
    const copied=new DatabaseSync(destination,{readOnly:true});
    try{assert.equal(copied.prepare('SELECT value FROM test').get().value,'committed');}finally{copied.close();}
    await assert.rejects(()=>backupDatabase(source,destination),/EEXIST/);
  }finally{db?.close();unlock();const second=acquireDatabaseLock(source);second();rmSync(dir,{recursive:true,force:true});}
});

