import postgres from 'postgres';

export function pgPool(raw,{max=8,allowLocalInsecure=process.env.BOB_PG_ALLOW_LOCAL_INSECURE==='true'}={}){
  if(!raw)throw Error('Set the restricted PostgreSQL connection URL.');
  const url=new URL(raw);
  if(!['postgres:','postgresql:'].includes(url.protocol)||!url.hostname||!url.username||url.hash)throw Error('Invalid PostgreSQL URL.');
  const local=['localhost','127.0.0.1','[::1]'].includes(url.hostname);
  const insecure=local&&allowLocalInsecure&&process.env.NODE_ENV!=='production';
  const mode=url.searchParams.get('sslmode');
  if(mode&&mode!=='verify-full'&&!(insecure&&mode==='disable'))throw Error('PostgreSQL TLS must verify the server certificate.');
  for(const name of ['ssl','sslcert','sslkey','sslrootcert','options'])if(url.searchParams.has(name))throw Error('Use only explicit Bob PostgreSQL TLS configuration.');
  url.searchParams.delete('sslmode');
  const ca=process.env.BOB_PG_CA_PEM?.replace(/\\n/g,'\n');
  return postgres(url.href,{max,connect_timeout:10,idle_timeout:30,ssl:insecure?false:{rejectUnauthorized:true,...(ca?{ca}:{})},
    connection:{application_name:'bob'},transform:{undefined:null}});
}

