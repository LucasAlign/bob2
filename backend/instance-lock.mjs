import { openSync, writeFileSync, closeSync, unlinkSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';

/** SQLite recovery is exclusive to one Bob process. A crash intentionally leaves
 * the lock behind: an operator must confirm the old instance is gone before
 * removing it. Never infer that a PID on a different host is safe to replace. */
export function acquireDatabaseLock(databasePath){
  const path=databasePath+'.instance-lock';
  let fd;
  try{fd=openSync(path,'wx',0o600);}catch(e){if(e.code==='EEXIST')throw Error('Bob database is already locked. Stop the other instance; after a crash verify no worker is running before removing the stale lock.');throw e;}
  const marker=JSON.stringify({pid:process.pid,started:Date.now(),nonce:randomUUID()});
  try{writeFileSync(fd,marker);closeSync(fd);}catch(e){try{closeSync(fd);}catch{}try{unlinkSync(path);}catch{}throw e;}
  return ()=>{try{if(readFileSync(path,'utf8')===marker)unlinkSync(path);}catch(e){if(e.code!=='ENOENT')throw e;}};
}

