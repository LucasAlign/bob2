import { readFileSync } from 'node:fs';
import { pgPool } from './pool.mjs';

const db=pgPool(process.env.BOB_MIGRATION_DATABASE_URL,{max:1});
try{
  await db.unsafe(readFileSync(new URL('./schema.sql',import.meta.url),'utf8').replace(/^\uFEFF/,''));
  console.log('Bob PostgreSQL schema v2 installed.');
}finally{await db.end({timeout:5});}

