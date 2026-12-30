import { pgPool } from './pool.mjs';
const command=process.argv[2];
if(!['--apply','--launch','--pause','--status'].includes(command))throw Error('Specify --apply, --launch, --pause or --status.');
const db=pgPool(process.env.BOB_MIGRATION_DATABASE_URL,{max:1});
try{
  if(command==='--pause')await db.unsafe('UPDATE bob.policy SET enabled=false WHERE id=1');
  if(command==='--apply'||command==='--launch'){
    const fields=['BOB_CHAT_CREDITS','BOB_RESEARCH_CREDITS','BOB_CALL_MAX_MICROS','BOB_RESEARCH_MAX_MICROS','BOB_DAILY_MAX_MICROS'];
    const values=command==='--launch'?[1,5,10000,50000,Number(process.env.BOB_DAILY_MAX_MICROS)]:fields.map(k=>Number(process.env[k]));
    if(!values.every(v=>Number.isSafeInteger(v)&&v>0))throw Error(command==='--launch'?'Set an explicit positive BOB_DAILY_MAX_MICROS; micros are millionths of a USD.':'Set all five explicit positive cost/cap settings. Micros are millionths of a USD.');
    await db.unsafe('UPDATE bob.policy SET enabled=true,chat_credits=$1,research_credits=$2,call_micros=$3,research_micros=$4,daily_cap_micros=$5 WHERE id=1',values);
  }
  const rows=await db.unsafe('SELECT * FROM bob.policy WHERE id=1');console.log('Configured policy:',JSON.stringify(rows[0]));
  const budget=await db.unsafe("SELECT day,committed_micros FROM bob.budget ORDER BY day DESC LIMIT 7");console.log('Recent conservative commitments:',JSON.stringify(budget));
}finally{await db.end({timeout:5});}

