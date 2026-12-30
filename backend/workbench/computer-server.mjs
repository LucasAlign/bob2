import { createToolServer } from './transport.mjs';
import { createComputerBroker } from './computer.mjs';
const broker=createComputerBroker({maxSessions:Number(process.env.BOB_COMPUTER_MAX_SESSIONS??4)});
const server=createToolServer({secret:process.env.BOB_COMPUTER_SECRET,handle:broker.handle,service:'bob-interactive-computer',maxConcurrent:8});
server.listen(Number(process.env.BOB_COMPUTER_PORT??3250),process.env.BOB_COMPUTER_HOST??'127.0.0.1',()=>console.log('Bob interactive public computer ready.'));
for(const event of ['SIGINT','SIGTERM'])process.on(event,()=>server.close(()=>broker.close()));

