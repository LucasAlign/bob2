import { DatabaseSync } from 'node:sqlite';
import { createConnectorBroker } from './connectors.mjs';
import { createToolServer } from './transport.mjs';
import { acquireDatabaseLock } from '../instance-lock.mjs';
const path=process.env.BOB_CONNECTOR_DB??'/data/connectors.sqlite',unlock=acquireDatabaseLock(path);
const db=new DatabaseSync(path);
process.once('exit',unlock);
const microsoft=[process.env.BOB_MICROSOFT_CLIENT_ID,process.env.BOB_MICROSOFT_CLIENT_SECRET,process.env.BOB_MICROSOFT_REDIRECT_URI].some(Boolean)?{clientId:process.env.BOB_MICROSOFT_CLIENT_ID,clientSecret:process.env.BOB_MICROSOFT_CLIENT_SECRET,redirectUri:process.env.BOB_MICROSOFT_REDIRECT_URI}:undefined;
const handle=createConnectorBroker(db,{clientId:process.env.BOB_GOOGLE_CLIENT_ID,clientSecret:process.env.BOB_GOOGLE_CLIENT_SECRET,redirectUri:process.env.BOB_GOOGLE_REDIRECT_URI,vaultKey:process.env.BOB_CONNECTOR_VAULT_KEY,microsoft});
const server=createToolServer({secret:process.env.BOB_CONNECTOR_SECRET,handle,service:'bob-connectors'});
server.listen(Number(process.env.BOB_CONNECTOR_PORT??3240),process.env.BOB_CONNECTOR_HOST??'127.0.0.1',()=>console.log('Bob connector service ready.'));
for(const event of ['SIGINT','SIGTERM'])process.on(event,()=>server.close(()=>{db.close();unlock();}));

