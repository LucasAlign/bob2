import { randomUUID } from 'node:crypto';
import { fault } from '../auth.mjs';
import { publicAddress } from '../browser/network.mjs';
import { digest,strictId,validateProposalResult,validateComputerPlan } from './protocol.mjs';
const exact=(v,keys)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).sort().join(',')===keys.sort().join(',');
const input=(v,keys)=>{if(!exact(v,keys))throw fault(400,'INVALID_TOOL_REQUEST','Invalid tool request.');return v;};
const app=v=>{if(!['gmail','calendar'].includes(v))throw fault(400,'INVALID_APP','Unsupported app.');return v;};
const msApp=v=>{if(!['outlook','outlook_calendar'].includes(v))throw fault(400,'INVALID_APP','Unsupported app.');return v;};
export function createWorkbench({connector={configured:false},computer={configured:false},authenticated={configured:false},authenticatedPilotOwners=null}={}){
  const flags={appActionsConfigured:connector.configured===true,computerConfigured:computer.configured===true,authenticatedComputerConfigured:authenticated.configured===true};
  const flagsFor=owner=>({...flags,authenticatedComputerConfigured:flags.authenticatedComputerConfigured&&(!authenticatedPilotOwners||authenticatedPilotOwners.has(owner))});
  async function dispatch({engine,owner,method,path,body={}}){
    const call=(client,op,data={})=>{if(!client.configured)throw fault(503,'TOOL_UNAVAILABLE','This tool is not configured.');return client.call(owner,op,data);};
    const entitled=async()=>{if(!(await engine.usage(owner)).active)throw fault(403,'ENTITLEMENT_REQUIRED','An active paid seat is required.');};
    const charge=(op,key,data)=>engine.chargeTool(owner,{op,key,fingerprint:digest(data)});
    if(method==='GET'&&path==='status')return {...flagsFor(owner),...(flags.appActionsConfigured?await call(connector,'status'):{connections:[],availableApps:[]}),...(flagsFor(owner).authenticatedComputerConfigured?await call(authenticated,'auth.status'):{sites:[]})};
    if(method==='GET'&&path==='actions')return call(connector,'actions.list');
    if(method!=='POST')throw fault(404,'UNKNOWN_TOOL','Unknown tool route.');
    if(path==='google/disconnect'){input(body,['app']);return call(connector,'google.disconnect',{app:app(body.app)});}
    if(path==='microsoft/disconnect'){input(body,['app']);return call(connector,'microsoft.disconnect',{app:msApp(body.app)});}
    if(path==='actions/cancel'){input(body,['id']);return call(connector,'actions.cancel',{id:strictId(body.id)});}
    if(path==='computer/close'){input(body,['id']);return call(computer,'computer.close',{id:strictId(body.id)});}
    if(path==='auth-browser/close'){input(body,['id']);return call(authenticated,'auth.close',{id:strictId(body.id)});}
    await entitled();
    if(path.startsWith('auth-browser/')){
      if(!flagsFor(owner).authenticatedComputerConfigured)throw fault(403,'PILOT_ONLY','Authenticated browsing is not enabled for this member.');
      if(path==='auth-browser/open'){
        input(body,['id','site']);strictId(body.id);if(typeof body.site!=='string'||! /^[a-z0-9-]{2,40}$/.test(body.site))throw fault(400,'INVALID_SITE','Choose a configured site.');
        const debit=await charge('computer.open','auth-open:'+body.id,body);return debit?.credits<0?call(authenticated,'auth.resume',{id:body.id}):call(authenticated,'auth.open',body);
      }
      if(path==='auth-browser/observe'){input(body,['id']);strictId(body.id);await charge('computer.observe','auth-observe:'+randomUUID(),body);return call(authenticated,'auth.observe',body);}
      if(['auth-browser/member-step','auth-browser/assist-step','auth-browser/handoff','auth-browser/takeover'].includes(path)){
        const step=path.endsWith('-step');input(body,step?['id','revision','action','confirmed']:['id','revision','confirmed']);strictId(body.id);strictId(body.revision);if(body.confirmed!==true)throw fault(400,'APPROVAL_REQUIRED','Confirm the exact browser operation.');
        if(step&&(!body.action||typeof body.action!=='object'||typeof body.action.kind!=='string'))throw fault(400,'INVALID_BROWSER_STEP','Invalid browser operation.');
        // NEVER hash, store, log or enqueue private input values. A revision buys at most one
        // attempt; retrying a charged operation requires a fresh reviewed screen, even after timeout.
        const fingerprint={id:body.id,revision:body.revision,operation:path};
        const debit=await charge(step?'computer.step':'computer.observe','auth-revision:'+body.revision,fingerprint);
        if(debit?.credits<0)throw fault(409,'STALE_SCREEN','This screen was already used. Refresh before taking another step.');
        const ops={'auth-browser/member-step':'auth.memberStep','auth-browser/assist-step':'auth.assistStep','auth-browser/handoff':'auth.handoff','auth-browser/takeover':'auth.takeover'};
        return call(authenticated,ops[path],body);
      }
      if(path==='auth-browser/plan'){
        input(body,['id','revision','digest','goal','confirmed']);strictId(body.id);strictId(body.revision);if(body.confirmed!==true||typeof body.digest!=='string'||!/^[a-f0-9]{64}$/.test(body.digest)||typeof body.goal!=='string'||!body.goal.trim()||body.goal.length>500)throw fault(400,'APPROVAL_REQUIRED','Review the exact snapshot and enter a task.');
        const shared=await call(authenticated,'auth.share',{id:body.id,revision:body.revision,digest:body.digest,confirmed:true});
        if(shared.id!==body.id||shared.revision!==body.revision||digest(shared.snapshot)!==body.digest)throw fault(409,'STALE_SCREEN','The reviewed snapshot changed.');
        const task={authenticated:true,sessionId:shared.id,revision:shared.revision,goal:body.goal,observation:shared.snapshot};const text=JSON.stringify(task);if(text.length>4000)throw fault(400,'SNAPSHOT_TOO_LARGE','The reviewed snapshot exceeds the model request limit.');
        const conversation=await engine.createConversation(owner,{title:'Authenticated browser task'});const job=await engine.enqueue(owner,conversation.id,{mode:'computer_plan',text,key:randomUUID()});return {job};
      }
      throw fault(404,'UNKNOWN_TOOL','Unknown authenticated browser route.');
    }
    if(path==='google/start'){input(body,['app']);return call(connector,'google.begin',{app:app(body.app)});}
    if(path==='google/complete'){input(body,['state','code']);return call(connector,'google.complete',body);}
    if(path==='microsoft/start'){input(body,['app']);return call(connector,'microsoft.begin',{app:msApp(body.app)});}
    if(path==='microsoft/complete'){input(body,['state','code']);return call(connector,'microsoft.complete',body);}
    if(path==='actions/propose'){
      input(body,['jobId']);const job=await engine.detailJob(owner,strictId(body.jobId));
      if(job.status!=='completed'||job.mode!=='app_action')throw fault(409,'ACTION_UNAVAILABLE','Complete a Bob app action first.');
      const action=validateProposalResult(job.result);if(action.kind==='needs_input')return action;
      return call(connector,'actions.propose',{jobId:job.id,action});
    }
    if(path==='actions/approve'){
      input(body,['id','digest','confirmed']);strictId(body.id);
      if(body.confirmed!==true||typeof body.digest!=='string'||!/^[a-f0-9]{64}$/.test(body.digest))throw fault(400,'APPROVAL_REQUIRED','Review and approve the exact action.');
      const proposal=(await call(connector,'actions.get',{id:body.id}));
      if(proposal.digest!==body.digest||!['pending','completed','accepted'].includes(proposal.status))throw fault(409,'ACTION_NOT_PENDING','Action changed or is no longer pending.');
      if(['completed','accepted'].includes(proposal.status))return proposal;
      await charge('actions.approve','app-approve:'+body.id,body);return call(connector,'actions.approve',body);
    }
    if(path==='calendar/upcoming'){input(body,[]);if(!flags.appActionsConfigured)throw fault(503,'TOOL_UNAVAILABLE','Calendar is unavailable.');await charge('calendar.upcoming','calendar:'+randomUUID(),body);return call(connector,'calendar.upcoming');}
    if(path==='microsoft/calendar/upcoming'){input(body,[]);if(!flags.appActionsConfigured)throw fault(503,'TOOL_UNAVAILABLE','Calendar is unavailable.');await charge('calendar.upcoming','calendar:'+randomUUID(),{provider:'microsoft'});return call(connector,'outlook.calendar.upcoming');}
    if(path.startsWith('computer/')&&!flags.computerConfigured)throw fault(503,'TOOL_UNAVAILABLE','Computer use is unavailable.');
    if(path==='computer/open'){
      input(body,['id','url']);strictId(body.id);try{publicAddress(body.url);}catch{throw fault(400,'INVALID_URL','Enter a named public HTTPS address.');}
      const debit=await charge('computer.open','computer-open:'+body.id,body);return debit?.credits<0?call(computer,'computer.resume',{id:body.id}):call(computer,'computer.open',body);
    }
    if(path==='computer/observe'){input(body,['id']);strictId(body.id);await charge('computer.observe','computer-observe:'+randomUUID(),body);return call(computer,'computer.observe',body);}
    if(path==='computer/step'){
      input(body,['id','revision','action','confirmed']);strictId(body.id);strictId(body.revision);
      if(body.confirmed!==true||validateComputerPlan(JSON.stringify(body.action)).kind==='finished')throw fault(400,'APPROVAL_REQUIRED','Confirm a valid exact step.');
      await charge('computer.step','computer-step:'+body.revision,body);return call(computer,'computer.step',body);
    }
    if(path==='computer/plan'){
      input(body,['id','goal']);strictId(body.id);if(typeof body.goal!=='string'||!body.goal.trim()||body.goal.length>500)throw fault(400,'INVALID_GOAL','Describe a computer task in 500 characters or less.');
      await charge('computer.observe','computer-observe:'+randomUUID(),body);const view=await call(computer,'computer.observe',{id:body.id});
      const task={sessionId:view.id,revision:view.revision,goal:body.goal,observation:{url:view.url.slice(0,500),title:view.title.slice(0,150),text:view.text.slice(0,600),controls:view.controls.slice(0,12).map(c=>({...c,label:c.label.slice(0,60)}))}};
      const conversation=await engine.createConversation(owner,{title:'Computer task'});
      const job=await engine.enqueue(owner,conversation.id,{mode:'computer_plan',text:JSON.stringify(task),key:randomUUID()});return {job,view};
    }
    throw fault(404,'UNKNOWN_TOOL','Unknown tool route.');
  }
  const revoke=async owner=>{if(authenticated.configured)await authenticated.call(owner,'auth.revoke',{},AbortSignal.timeout(1500)).catch(()=>{});};
  return {flags,flagsFor,dispatch,revoke};
}
