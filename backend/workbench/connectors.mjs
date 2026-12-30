import { createCipheriv,createDecipheriv,randomBytes,randomUUID,createHash } from 'node:crypto';
import { fault } from '../auth.mjs';
import { actionApp,validateAppAction,digest,strictId } from './protocol.mjs';

const APPS=Object.freeze({gmail:'https://www.googleapis.com/auth/gmail.send',calendar:'https://www.googleapis.com/auth/calendar.events.owned'});
const AUTH='https://accounts.google.com/o/oauth2/v2/auth',TOKEN='https://oauth2.googleapis.com/token',USERINFO='https://openidconnect.googleapis.com/v1/userinfo',REVOKE='https://oauth2.googleapis.com/revoke';
const sha=v=>createHash('sha256').update(v).digest('hex');
const exact=(v,keys)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).every(k=>keys.includes(k));
const appId=app=>{if(!Object.hasOwn(APPS,app))throw fault(400,'INVALID_APP','Unsupported connection.');return app;};
function vault(key){
  const k=Buffer.from(key??'','base64');if(k.length!==32)throw Error('BOB_CONNECTOR_VAULT_KEY must encode 32 random bytes.');
  return {seal(value,aad){const nonce=randomBytes(12),c=createCipheriv('aes-256-gcm',k,nonce);c.setAAD(Buffer.from(aad));const ciphertext=Buffer.concat([c.update(JSON.stringify(value),'utf8'),c.final()]);return Buffer.concat([nonce,c.getAuthTag(),ciphertext]).toString('base64');},
    open(blob,aad){const b=Buffer.from(blob,'base64'),d=createDecipheriv('aes-256-gcm',k,b.subarray(0,12));d.setAAD(Buffer.from(aad));d.setAuthTag(b.subarray(12,28));return JSON.parse(Buffer.concat([d.update(b.subarray(28)),d.final()]).toString('utf8'));}};
}
const accountAAD=(o,a,id)=>JSON.stringify(['account',o,a,id]);
const stateAAD=(o,a,id)=>JSON.stringify(['state',o,a,id]);
function parseScope(scope,app){
  if(typeof scope!=='string')throw fault(403,'SCOPE_NOT_GRANTED','Google did not provide a verifiable permission grant.');
  const granted=new Set(scope.split(/\s+/));
  if(!granted.has(APPS[app]))throw fault(403,'SCOPE_NOT_GRANTED','The requested Google app permission was not granted.');
  if([...granted].some(x=>![APPS[app],'openid','email','https://www.googleapis.com/auth/userinfo.email'].includes(x)))throw fault(403,'SCOPE_NOT_GRANTED','Google granted permissions outside this connection. Revoke and reconnect with only the requested permission.');
}
function publicProposal(row){return {id:row.id,jobId:row.job,app:row.app,account:row.email,payload:JSON.parse(row.payload),digest:row.digest,status:row.status,expiresAt:row.expires,providerRef:row.provider_ref??null,error:row.error??null};}

export function createConnectorBroker(db,{clientId,clientSecret,redirectUri,vaultKey,fetcher=fetch,clock=Date.now}={}){
  if(!clientId||!clientSecret||!redirectUri)throw Error('Google OAuth client and callback URI are required.');
  const cb=new URL(redirectUri),local=['localhost','127.0.0.1'].includes(cb.hostname);
  if(cb.username||cb.password||cb.search||cb.hash||(cb.protocol!=='https:'&&!(local&&cb.protocol==='http:'&&process.env.NODE_ENV!=='production')))throw Error('Use a fixed HTTPS Collab OAuth callback.');
  const cipher=vault(vaultKey),refreshing=new Map();
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS connections(owner TEXT NOT NULL,app TEXT NOT NULL,id TEXT NOT NULL,email TEXT NOT NULL,subject TEXT NOT NULL,secret TEXT NOT NULL,PRIMARY KEY(owner,app));
    CREATE TABLE IF NOT EXISTS oauth_states(id TEXT PRIMARY KEY,owner TEXT NOT NULL,app TEXT NOT NULL,secret TEXT NOT NULL,expires INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS proposals(owner TEXT NOT NULL,id TEXT NOT NULL,job TEXT NOT NULL,app TEXT NOT NULL,connection TEXT NOT NULL,email TEXT NOT NULL,payload TEXT NOT NULL,digest TEXT NOT NULL,status TEXT NOT NULL,expires INTEGER NOT NULL,provider_ref TEXT,error TEXT,PRIMARY KEY(owner,id),UNIQUE(owner,job));`);
  db.prepare("UPDATE proposals SET status='unknown',error='Interrupted after approval; verify the external app before retrying.' WHERE status='executing'").run();
  async function request(url,init={}){
    const r=await fetcher(url,{...init,redirect:'error',signal:AbortSignal.timeout(12000)});
    if(!r.ok)throw fault(r.status===401||r.status===403?403:502,'GOOGLE_REQUEST_FAILED','Google rejected or did not complete this request. Check the connected app.');
    const reader=r.body?.getReader();if(!reader)return {};
    let size=0;const chunks=[];try{for(;;){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>250000){await reader.cancel();throw fault(502,'TOOL_FAILED','Google response is too large.');}chunks.push(value);}}finally{reader.releaseLock();}
    const raw=Buffer.concat(chunks).toString('utf8');return raw?JSON.parse(raw):{};
  }
  function form(url,params){return request(url,{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams(params).toString()});}
  const get=(owner,app)=>db.prepare('SELECT * FROM connections WHERE owner=? AND app=?').get(owner,app);
  function status(owner){return {connections:db.prepare('SELECT app,id,email FROM connections WHERE owner=? ORDER BY app').all(owner)};}
  function begin(owner,data){
    const app=appId(data?.app);if(!exact(data,['app']))throw fault(400,'INVALID_APP','Invalid connection request.');
    const state=randomBytes(32).toString('base64url'),id=sha(state),verifier=randomBytes(32).toString('base64url'),challenge=createHash('sha256').update(verifier).digest('base64url');
    db.prepare('DELETE FROM oauth_states WHERE expires<=? OR (owner=? AND app=?)').run(clock(),owner,app);
    db.prepare('INSERT INTO oauth_states VALUES(?,?,?,?,?)').run(id,owner,app,cipher.seal({verifier},stateAAD(owner,app,id)),clock()+600000);
    const url=new URL(AUTH);url.search=new URLSearchParams({client_id:clientId,redirect_uri:cb.href,response_type:'code',scope:'openid email '+APPS[app],access_type:'offline',prompt:'consent',include_granted_scopes:'false',state,code_challenge:challenge,code_challenge_method:'S256'}).toString();
    return {authorizationUrl:url.href,app};
  }
  async function complete(owner,data){
    if(!exact(data,['state','code'])||typeof data.code!=='string'||data.code.length<5||data.code.length>4096||typeof data.state!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(data.state))throw fault(400,'INVALID_OAUTH','Invalid OAuth completion.');
    const id=sha(data.state),row=db.prepare('SELECT * FROM oauth_states WHERE id=? AND owner=?').get(id,owner);
    if(!row||row.expires<=clock())throw fault(403,'INVALID_OAUTH','Connection authorization expired or does not belong to you.');
    if(!db.prepare('DELETE FROM oauth_states WHERE id=? AND owner=?').run(id,owner).changes)throw fault(409,'INVALID_OAUTH','Authorization already used.');
    const {verifier}=cipher.open(row.secret,stateAAD(owner,row.app,id));
    const tokens=await form(TOKEN,{client_id:clientId,client_secret:clientSecret,redirect_uri:cb.href,grant_type:'authorization_code',code:data.code,code_verifier:verifier});
    parseScope(tokens.scope,row.app);
    if(typeof tokens.access_token!=='string'||typeof tokens.refresh_token!=='string'||!Number.isFinite(tokens.expires_in)||tokens.expires_in<1)throw fault(403,'OAUTH_INCOMPLETE','Google did not grant offline access. Reconnect and grant consent.');
    const who=await request(USERINFO,{headers:{Authorization:'Bearer '+tokens.access_token}});
    if(typeof who.email!=='string'||who.email.length>254||typeof who.sub!=='string'||who.sub.length>200||who.email_verified!==true)throw fault(403,'ACCOUNT_UNVERIFIED','Google account identity could not be verified.');
    if(db.prepare("SELECT 1 FROM proposals WHERE owner=? AND app=? AND status='executing' LIMIT 1").get(owner,row.app))throw fault(409,'ACTION_RUNNING','Wait for the approved action to finish.');
    const connection=randomUUID(),secret=cipher.seal({access:tokens.access_token,refresh:tokens.refresh_token,expires:clock()+Math.min(86400,tokens.expires_in)*1000},accountAAD(owner,row.app,connection));
    db.prepare('INSERT INTO connections VALUES(?,?,?,?,?,?) ON CONFLICT(owner,app) DO UPDATE SET id=excluded.id,email=excluded.email,subject=excluded.subject,secret=excluded.secret').run(owner,row.app,connection,who.email,who.sub,secret);
    db.prepare("UPDATE proposals SET status='canceled',error='Account connection changed.' WHERE owner=? AND app=? AND status='pending'").run(owner,row.app);
    return {app:row.app,email:who.email,connected:true};
  }
  async function token(owner,app,expectedId){
    const row=get(owner,app);if(!row||row.id!==expectedId)throw fault(409,'CONNECTION_CHANGED','Reconnect or review the action for the current account.');
    const t=cipher.open(row.secret,accountAAD(owner,app,row.id));
    if(t.expires>clock()+60000)return t.access;
    const key=JSON.stringify([owner,app,expectedId]);
    if(!refreshing.has(key)){const task=(async()=>{
      const updated=await form(TOKEN,{client_id:clientId,client_secret:clientSecret,grant_type:'refresh_token',refresh_token:t.refresh});
      if(updated.scope!==undefined)parseScope(updated.scope,app);
      if(typeof updated.access_token!=='string'||!Number.isFinite(updated.expires_in)||updated.expires_in<1)throw fault(403,'OAUTH_INCOMPLETE','Reconnect this Google account.');
      const secret=cipher.seal({access:updated.access_token,refresh:updated.refresh_token??t.refresh,expires:clock()+Math.min(86400,updated.expires_in)*1000},accountAAD(owner,app,row.id));
      if(!db.prepare('UPDATE connections SET secret=? WHERE owner=? AND app=? AND id=?').run(secret,owner,app,row.id).changes)throw fault(409,'CONNECTION_CHANGED','Connection changed.');
      return updated.access;
    })().finally(()=>refreshing.delete(key));refreshing.set(key,task);}
    return refreshing.get(key);
  }
  async function disconnect(owner,data){
    const app=appId(data?.app);const row=get(owner,app);if(!row)return {disconnected:true,remoteRevoked:false};
    if(db.prepare("SELECT 1 FROM proposals WHERE owner=? AND app=? AND status='executing' LIMIT 1").get(owner,app))throw fault(409,'ACTION_RUNNING','Wait for the approved action to finish.');
    const secret=cipher.open(row.secret,accountAAD(owner,app,row.id));
    db.prepare('DELETE FROM connections WHERE owner=? AND app=? AND id=?').run(owner,app,row.id);
    db.prepare('DELETE FROM oauth_states WHERE owner=? AND app=?').run(owner,app);
    db.prepare("UPDATE proposals SET status='canceled',error='Account disconnected.' WHERE owner=? AND app=? AND status='pending'").run(owner,app);
    let remoteRevoked=false;try{await form(REVOKE,{token:secret.refresh});remoteRevoked=true;}catch{}
    return {disconnected:true,remoteRevoked};
  }
  function propose(owner,data){
    if(!exact(data,['jobId','action']))throw fault(400,'INVALID_APP_ACTION','Invalid proposal.');
    const job=strictId(data.jobId),payload=validateAppAction(data.action),app=actionApp(payload.kind),row=get(owner,app);
    if(!row)throw fault(409,'APP_NOT_CONNECTED','Connect the requested Google app first.');
    const fingerprint=digest({payload,connection:row.id});
    const prior=db.prepare('SELECT * FROM proposals WHERE owner=? AND job=?').get(owner,job);
    if(prior){if(prior.digest!==fingerprint)throw fault(409,'PROPOSAL_CHANGED','This job already has a different or previously reviewed proposal. Start a new Bob action.');return publicProposal(prior);}
    db.prepare("UPDATE proposals SET status='expired' WHERE owner=? AND status='pending' AND expires<=?").run(owner,clock());
    if(db.prepare("SELECT count(*) AS n FROM proposals WHERE owner=? AND status='pending'").get(owner).n>=20)throw fault(429,'ACTION_LIMIT','Too many pending proposals.');
    const id=randomUUID();
    db.prepare("INSERT INTO proposals VALUES(?,?,?,?,?,?,?,?,'pending',?,NULL,NULL)").run(owner,id,job,app,row.id,row.email,JSON.stringify(payload),fingerprint,clock()+600000);
    return publicProposal(db.prepare('SELECT * FROM proposals WHERE owner=? AND id=?').get(owner,id));
  }
  const list=owner=>{db.prepare("UPDATE proposals SET status='expired' WHERE owner=? AND status='pending' AND expires<=?").run(owner,clock());return {proposals:db.prepare('SELECT * FROM proposals WHERE owner=? ORDER BY rowid DESC LIMIT 30').all(owner).map(publicProposal)};};
  const readProposal=(owner,id)=>{const row=db.prepare('SELECT * FROM proposals WHERE owner=? AND id=?').get(owner,strictId(id));if(!row)throw fault(404,'NOT_FOUND','Unknown action.');return row;};
  const cancel=(owner,data)=>{const row=readProposal(owner,data?.id);db.prepare("UPDATE proposals SET status='canceled' WHERE owner=? AND id=? AND status='pending'").run(owner,row.id);return publicProposal(readProposal(owner,row.id));};
  async function approve(owner,data){
    if(!exact(data,['id','digest','confirmed'])||data.confirmed!==true)throw fault(400,'APPROVAL_REQUIRED','Review the exact action and confirm.');
    const row=readProposal(owner,data.id);
    if(row.digest!==data.digest)throw fault(409,'PROPOSAL_CHANGED','The reviewed action has changed.');
    if(row.status==='completed')return publicProposal(row);
    if(row.status!=='pending'||row.expires<=clock())throw fault(409,'ACTION_NOT_PENDING','This action is no longer pending. Verify the external app before creating another.');
    if(get(owner,row.app)?.id!==row.connection)throw fault(409,'CONNECTION_CHANGED','Connected account changed.');
    if(!db.prepare("UPDATE proposals SET status='executing' WHERE owner=? AND id=? AND status='pending'").run(owner,row.id).changes)throw fault(409,'ACTION_NOT_PENDING','This action was already claimed.');
    let started=false;
    try{
      const access=await token(owner,row.app,row.connection),p=validateAppAction(JSON.parse(row.payload));
      if(get(owner,row.app)?.id!==row.connection)throw fault(409,'CONNECTION_CHANGED','The connection changed before execution.');
      let result;started=true;
      if(p.kind==='gmail.send'){
        const subject='=?UTF-8?B?'+Buffer.from(p.subject).toString('base64')+'?=';
        const body=Buffer.from(p.body).toString('base64').match(/.{1,76}/g).join('\r\n');
        const raw=Buffer.from(['To: '+p.to,'Subject: '+subject,'MIME-Version: 1.0','Content-Type: text/plain; charset=UTF-8','Content-Transfer-Encoding: base64','',body].join('\r\n')).toString('base64url');
        result=await request('https://gmail.googleapis.com/gmail/v1/users/me/messages/send',{method:'POST',headers:{Authorization:'Bearer '+access,'Content-Type':'application/json'},body:JSON.stringify({raw})});
      }else{
        result=await request('https://www.googleapis.com/calendar/v3/calendars/primary/events?sendUpdates=none',{method:'POST',headers:{Authorization:'Bearer '+access,'Content-Type':'application/json'},body:JSON.stringify({id:sha(row.id),summary:p.title,description:p.description,start:{dateTime:p.start},end:{dateTime:p.end}})});
      }
      if(typeof result.id!=='string'||result.id.length>200)throw fault(502,'ACTION_UNKNOWN','The provider did not return confirmation.');
      db.prepare("UPDATE proposals SET status='completed',provider_ref=? WHERE owner=? AND id=? AND status='executing'").run(result.id,owner,row.id);
    }catch(e){db.prepare("UPDATE proposals SET status=?,error=? WHERE owner=? AND id=? AND status='executing'").run(started?'unknown':'failed',started?'Provider outcome could not be verified. Check the app before sending again.':'No external change was started. Reconnect and prepare a new action.',owner,row.id);}
    return publicProposal(readProposal(owner,row.id));
  }
  async function upcoming(owner){
    const row=get(owner,'calendar');if(!row)throw fault(409,'APP_NOT_CONNECTED','Connect Google Calendar first.');
    const access=await token(owner,'calendar',row.id),url=new URL('https://www.googleapis.com/calendar/v3/calendars/primary/events');
    url.search=new URLSearchParams({timeMin:new Date(clock()).toISOString(),timeMax:new Date(clock()+7*86400000).toISOString(),singleEvents:'true',orderBy:'startTime',maxResults:'15',fields:'items(summary,start,end,location),nextPageToken'}).toString();
    const data=await request(url.href,{headers:{Authorization:'Bearer '+access}});
    return {account:row.email,events:(Array.isArray(data.items)?data.items:[]).slice(0,15).map(e=>({title:String(e.summary??'Untitled').slice(0,180),start:String(e.start?.dateTime??e.start?.date??'').slice(0,60),end:String(e.end?.dateTime??e.end?.date??'').slice(0,60),location:String(e.location??'').slice(0,180)})),scope:'Next seven days, primary calendar, at most 15 events',truncated:!!data.nextPageToken};
  }
  return async(owner,op,data)=>{
    if(op==='status')return status(owner);
    if(op==='google.begin')return begin(owner,data);
    if(op==='google.complete')return complete(owner,data);
    if(op==='google.disconnect')return disconnect(owner,data);
    if(op==='actions.propose')return propose(owner,data);
    if(op==='actions.list')return list(owner);
    if(op==='actions.get'){list(owner);return publicProposal(readProposal(owner,data?.id));}
    if(op==='actions.approve')return approve(owner,data);
    if(op==='actions.cancel')return cancel(owner,data);
    if(op==='calendar.upcoming')return upcoming(owner);
    throw fault(404,'UNKNOWN_TOOL','Unknown connector operation.');
  };
}

