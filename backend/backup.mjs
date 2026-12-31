import { DatabaseSync, backup } from 'node:sqlite';
import { existsSync, openSync, closeSync, unlinkSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** SQLite's online backup API includes committed WAL content. Never copy the
 * live database file alone or overwrite an earlier backup. */
export async function backupDatabase(source,destination){
  if(resolve(source)===resolve(destination)||!existsSync(source))throw Error('Specify an existing source and a new private backup path.');
  const fd=openSync(destination,'wx',0o600);closeSync(fd);
  let db;
  try{
    db=new DatabaseSync(source,{readOnly:true});await backup(db,destination);
    const verify=new DatabaseSync(destination,{readOnly:true});
    try{if(verify.prepare('PRAGMA quick_check').get().quick_check!=='ok')throw Error('Backup integrity check failed.');}
    finally{verify.close();}
  }catch(e){unlinkSync(destination);throw e;}
  finally{db?.close();}
}
if(process.argv[1]&&resolve(process.argv[1])===resolve(fileURLToPath(import.meta.url))){
  const [source,destination]=process.argv.slice(2);
  if(!source||!destination)throw Error('Usage: node backup.mjs SOURCE.sqlite NEW_PRIVATE_BACKUP.sqlite');
  await backupDatabase(source,destination);console.log('Backup created and verified.');
}

