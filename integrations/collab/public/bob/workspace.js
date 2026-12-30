const ACTIVE = new Set(["queued","planning","running","synthesizing"]);
const nice = s => String(s || "").replaceAll("_"," ").replace(/^./,c=>c.toUpperCase());
const formatTime = n => n ? new Date(n).toLocaleString(undefined,{month:"short",day:"numeric",hour:"numeric",minute:"2-digit"}) : "—";
const node = (tag, attrs={}, ...children) => {
  const e = document.createElement(tag);
  for(const [k,v] of Object.entries(attrs)) {
    if(v===undefined || v===null) continue;
    if(k==="class") e.className=v;
    else if(k==="on") Object.entries(v).forEach(([event,fn])=>e.addEventListener(event,fn));
    else if(k==="disabled" || k==="checked") e[k]=!!v;
    else if(k==="value") e.value=v;
    else e.setAttribute(k,String(v));
  }
  for(const c of children.flat(Infinity)) if(c!==null && c!==undefined) e.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return e;
};
const button=(label,fn,kind="",disabled=false)=>node("button",{type:"button",class:kind,disabled,on:{click:fn}},label);
const id=()=>crypto.randomUUID();
const field=(label,input)=>node("label",{class:"bw-field"},node("span",{},label),input);
const option=(value,text)=>node("option",{value},text);
const input=(name,placeholder,maxLength)=>node("input",{name,placeholder,maxLength,required:""});
const textarea=(name,placeholder,maxLength)=>node("textarea",{name,placeholder,maxLength,required:"",rows:4});
const status=(label,style="")=>node("span",{class:"bw-badge "+style},label);
const blank=(title,description)=>node("div",{class:"bw-blank"},node("h3",{},title),node("p",{},description));

/** Mount the production member UI. It speaks only to Collab's same-origin API.
 * No identity, service URL, API key, or authorization assertion enters this code. */
export function mountBob(root,{base="/api/bob"}={}) {
  let disposed=false, busy=false, timer, requestController=new AbortController();
  let state={me:null,agents:[],threads:[],jobs:[],routines:[],thread:null,messages:[],job:null,files:[],
    tab:"chat",mode:"chat",draft:"",error:"",selection:0,sendKey:null};
  root.classList.add("bob-workspace");
  const toast=node("div",{class:"bw-notice",role:"alert",hidden:""});
  const usageWrap=node("div",{class:"bw-usage"});
  const tabs=node("nav",{class:"bw-tabs","aria-label":"Bob workspace"});
  const sidebar=node("aside",{class:"bw-sidebar"});
  const center=node("main",{class:"bw-main"});
  const activity=node("aside",{class:"bw-activity","aria-label":"Job activity"});
  const header=node("header",{class:"bw-top"},
    node("div",{class:"bw-brand"},node("div",{class:"bw-logo","aria-hidden":"true"},"B"),node("div",{},node("h1",{},"Bob"),node("p",{},"Your AI assistant & workforce"))),
    usageWrap,node("a",{class:"bw-exit",href:"/"},"Back to Collab"));
  root.replaceChildren(header,tabs,toast,node("div",{class:"bw-layout"},sidebar,center,activity));

  const alert=(message="")=>{state.error=message;toast.hidden=!message;toast.textContent=message;};
  async function api(path,{method="GET",data,key}={}){
    const h={Accept:"application/json"};
    if(data!==undefined)h["Content-Type"]="application/json";
    if(key)h["Idempotency-Key"]=key;
    const r=await fetch(base+"/"+path,{method,headers:h,body:data===undefined?undefined:JSON.stringify(data),cache:"no-store",credentials:"same-origin",signal:requestController.signal});
    let value;try{value=await r.json();}catch{throw Error("Bob is temporarily unavailable.");}
    if(!r.ok)throw Object.assign(Error(value?.error?.message||"Bob could not complete the request."),{code:value?.error?.code,status:r.status});
    return value;
  }
  function eligible(){return !!state.me?.usage?.active;}
  function canWork(){return eligible()&&!!state.me?.modelConfigured;}
  function safe(work){return async (...args)=>{if(busy||disposed)return;busy=true;alert();try{await work(...args);}catch(e){if(!disposed)alert(e.message||"Something went wrong.");}finally{busy=false;updateComposer();}};}
  const nameOf=a=>state.agents.find(x=>x.id===a)?.name||"Bob";
  const selectedThread=()=>state.threads.find(x=>x.id===state.thread);
  const activeJob=()=>state.jobs.find(j=>j.conversation===state.thread&&ACTIVE.has(j.status));
  function renderUsage(){
    const u=state.me?.usage;
    if(!u){usageWrap.replaceChildren(node("span",{},"Checking access…"));return;}
    const pct=u.creditLimit?Math.min(100,Math.round((u.creditLimit-u.remaining)*100/u.creditLimit)):0;
    usageWrap.replaceChildren(node("div",{class:"bw-usage-line"},node("span",{},eligible()?"Your work credits":"Paid seat required"),node("strong",{},u.remaining+" / "+u.creditLimit)),
      node("progress",{max:100,value:pct,"aria-label":"Credits used or reserved"}),
      node("small",{},u.reserved?u.reserved+" reserved · resets "+formatTime(u.periodEnd):"Used "+u.used+" · resets "+formatTime(u.periodEnd)),
      u.budgetLimited?node("small",{},"Remaining credits are limited by this seat's compute budget."):null);
  }
  const tabItems=[["chat","Conversations"],["agents","Workforce"],["routines","Routines"],["jobs","Activity"]];
  function renderNav(){
    tabs.replaceChildren(...tabItems.map(([key,label])=>node("button",{type:"button","aria-current":state.tab===key?"page":null,on:{click:()=>{state.tab=key;render();}}},label)));
    sidebar.replaceChildren(node("div",{class:"bw-section-title"},node("h2",{},"Conversations"),button("+ New",safe(async()=>{await newThread("bob");}),"bw-secondary",!eligible())),
      ...(state.threads.length?state.threads.map(t=>node("button",{type:"button",class:"bw-thread "+(t.id===state.thread?"selected":""),on:{click:safe(()=>openThread(t.id))}},node("strong",{},t.title),node("small",{},nameOf(t.agent)+" · "+formatTime(t.updated)))):[node("p",{class:"bw-muted"},"Your conversations will appear here.")]));
  }
  async function refresh(){
    const [me,a,c,j,r]=await Promise.all([api("me"),api("agents"),api("conversations"),api("jobs"),api("routines")]);
    if(disposed)return;
    Object.assign(state,{me,agents:a.agents,threads:c.conversations,jobs:j.jobs,routines:r.routines});
    renderUsage();
  }
  async function newThread(agent,title="New conversation"){
    if(!eligible())throw Error("An assigned paid SBRA seat is required.");
    const t=await api("conversations",{method:"POST",data:{agentId:agent,title}});
    state.threads=[t,...state.threads];await openThread(t.id);
  }
  async function openThread(thread){
    const sel=++state.selection;state.thread=thread;state.tab="chat";state.mode="chat";state.draft="";state.sendKey=null;state.messages=[];state.job=null;state.files=[];
    const [m,f]=await Promise.all([readMessages(thread),api("conversations/"+thread+"/files")]);
    if(sel!==state.selection||disposed)return;
    state.messages=m;state.files=f.files;
    const j=state.jobs.find(j=>j.conversation===thread);
    if(j)state.job=await api("jobs/"+j.id).catch(()=>null);
    if(sel===state.selection&&!disposed)render();
  }
  async function readMessages(thread){
    const all=[];let cursor=0;
    for(let i=0;i<20;i++){const {messages}=await api("conversations/"+thread+"/messages?after="+cursor);all.push(...messages);if(messages.length<200)break;cursor=messages.at(-1).seq;}
    return all;
  }
  function render(){
    if(disposed)return;
    renderUsage();renderNav();
    if(!state.me){center.replaceChildren(blank("Getting Bob ready","Checking your Collab membership and paid seat."));return;}
    if(!eligible()&&state.threads.length===0){center.replaceChildren(blank("Bob is not activated for your account","A verified paid SBRA seat must be assigned to you. Ask your company administrator about seat access, then check again."),button("Check access",safe(async()=>{await refresh();render();}),"bw-primary"));renderActivity();return;}
    if(state.tab==="agents")renderAgents();
    else if(state.tab==="routines")renderRoutines();
    else if(state.tab==="jobs")renderJobs();
    else renderChat();
    renderActivity();
  }
  let editor,send,modeSelect,chatLog,fileList,costLabel;
  function updateComposer(){
    if(!editor?.isConnected)return;
    const u=state.me?.usage;
    const needed=state.me?.costs?.[state.mode]??(state.mode==="delegate"?6:["research","browse"].includes(state.mode)?5:1);
    const blocked=busy||!!activeJob()||!canWork()||(u?.remaining??0)<needed;
    const variable=!!state.me?.variableCredits;
    send.disabled=blocked||!editor.value.trim();send.textContent=state.mode==="research"?"Research · "+(variable?"from ":"")+needed+" credits":state.mode==="browse"?"Inspect · "+(variable?"from ":"")+needed+" credits":"Send";
    if(costLabel?.isConnected)costLabel.textContent=activeJob()?"Bob is working on this conversation.":!canWork()?"New work is unavailable.":(u?.remaining??0)<needed?"This mode needs at least "+needed+" credits; "+(u?.remaining??0)+" remain.":variable?(state.mode==="browse"?"HTTPS URL first. ":"")+"From "+needed+" credit"+(needed===1?"":"s")+". Bob matches model power to the task; longer or more complex work can use more. Stops at your monthly cap.":state.mode==="delegate"?"Reserves up to "+needed+" credits; unused credits are released.":state.mode==="research"?"Public web research: "+needed+" credits.":state.mode==="browse"?"Read-only public HTML inspection: "+needed+" credits. HTTPS URL on the first line, task on following lines.":needed+" credit"+(needed===1?"":"s")+" per chat.";
    modeSelect.disabled=busy||!!activeJob()||selectedThread()?.agent!=="bob";
    editor.disabled=!canWork()||!!activeJob();
  }
  function messageView(){
    if(!chatLog?.isConnected)return;
    const nearBottom=chatLog.scrollHeight-chatLog.scrollTop-chatLog.clientHeight<120;
    const messages=state.messages.map(m=>node("article",{class:"bw-message "+(m.role==="user"?"bw-user":"bw-assistant")},
      node("div",{class:"bw-message-author"},m.role==="user"?"You":nameOf(selectedThread()?.agent),node("small",{},formatTime(m.created))),
      renderMessage(m)));
    if(!messages.length)messages.push(blank("How can I help?","Ask a question, work through a decision, or delegate a task to your AI team."));
    chatLog.replaceChildren(...messages);
    if(nearBottom)chatLog.scrollTop=chatLog.scrollHeight;
  }
  function renderMessage(m){
    const body=node("div",{class:"bw-message-body"});
    const sources=(m.citations||[]).flatMap(c=>{try{const u=new URL(c.url);return ["https:","http:"].includes(u.protocol)&&!u.username&&!u.password?[{...c,url:u.href}]:[];}catch{return [];}});
    let cursor=0;
    for(const c of [...sources].sort((a,b)=>a.start-b.start)){
      if(!Number.isInteger(c.start)||!Number.isInteger(c.end)||c.start<cursor||c.end<=c.start||c.end>m.content.length)continue;
      body.append(m.content.slice(cursor,c.start),node("a",{href:c.url,target:"_blank",rel:"noopener noreferrer"},m.content.slice(c.start,c.end)));cursor=c.end;
    }
    body.append(m.content.slice(cursor));
    if(sources.length)body.append(node("div",{class:"bw-sources"},node("strong",{},"Sources"),...[...new Map(sources.map(c=>[c.url,c])).values()].map(c=>node("a",{href:c.url,target:"_blank",rel:"noopener noreferrer"},c.title||new URL(c.url).hostname))));
    return body;
  }
  function renderFiles(){
    if(!fileList?.isConnected)return;
    fileList.replaceChildren(...state.files.map(f=>node("div",{class:"bw-file"},node("span",{},f.name+" · "+f.bytes+" bytes"),
      button("Remove",safe(async()=>{await api("conversations/"+state.thread+"/files/"+f.id,{method:"DELETE"});state.files=state.files.filter(x=>x.id!==f.id);renderFiles();}),"bw-mini"))));
  }
  function renderChat(){
    const t=selectedThread();
    if(!t){
      center.replaceChildren(node("div",{class:"bw-welcome"},node("div",{class:"bw-logo bw-large"},"B"),node("h2",{},"What can I help you with?"),node("p",{},"Chat directly with Bob or bring in your specialized AI workforce."),
        button("Start a conversation",safe(()=>newThread("bob")),"bw-primary",!eligible()),
        node("div",{class:"bw-prompts"},...["Plan my priorities for this week","Draft a customer follow-up","Compare options for a project"].map(p=>button(p,safe(async()=>{await newThread("bob",p);state.draft=p;editor.value=p;updateComposer();editor.focus();}),"bw-prompt",!eligible())))));
      return;
    }
    chatLog=node("div",{class:"bw-chat-log",role:"log","aria-label":"Conversation messages","aria-live":"polite"});
    editor=node("textarea",{rows:3,maxLength:4000,placeholder:"Ask "+nameOf(t.agent)+"…","aria-label":"Message",on:{input:()=>{state.draft=editor.value;state.sendKey=null;updateComposer();},keydown:e=>{if(e.key==="Enter"&&(e.ctrlKey||e.metaKey)&&!send.disabled){e.preventDefault();send.click();}}}});
    editor.value=state.draft;
    modeSelect=node("select",{"aria-label":"Work mode",on:{change:()=>{state.mode=modeSelect.value;state.sendKey=null;updateComposer();if(state.mode==="research")alert("Public research sends only this question to a web-enabled model. Do not enter confidential information.");else if(state.mode==="browse")alert("Enter a public HTTPS address on the first line and an optional task below. Bob inspects a read-only, script-disabled snapshot; no sign-in, clicking or submissions.");else alert();}}},option("chat","Chat"),option("delegate","Delegate to team"),state.me?.webResearch?option("research","Public web research"):null,state.me?.browserConfigured?option("browse","Inspect public webpage"):null);
    if(t.agent!=="bob")state.mode="chat";
    modeSelect.value=state.mode;
    send=button("Send",safe(async()=>{
      const text=editor.value.trim(),thread=state.thread,mode=state.mode;
      if(!text||!thread||activeJob())return;
      if(mode==="research"&&!confirm("Submit this question for public web research? Do not include confidential information. Attached files, memory and earlier messages will not be included."))return;
      if(mode==="browse"){
        try{const u=new URL(text.split(/\r?\n/)[0].trim());if(u.protocol!=="https:"||u.username||u.password||u.port)throw Error();}catch{throw Error("Enter an explicit public HTTPS URL on the first line.");}
        if(!confirm("Inspect this public webpage? Bob will fetch only the URL, without credentials, then analyze an inert public snapshot. Prior messages, files and memory will not be included."))return;
      }
      const intent=JSON.stringify([thread,text,mode]);
      if(state.sendKey?.intent!==intent)state.sendKey={intent,key:id()};
      send.disabled=true;
      const job=await api("conversations/"+thread+"/messages",{method:"POST",data:{text,mode},key:state.sendKey.key});
      state.sendKey=null;state.draft="";editor.value="";state.job=job;
      state.jobs=[job,...state.jobs.filter(x=>x.id!==job.id)];
      state.messages=await readMessages(thread);messageView();renderActivity();updateComposer();
    }),"bw-primary");
    const attach=node("input",{type:"file",accept:".txt,.md,.csv,.json,.log,text/plain,text/csv,application/json",hidden:"",on:{change:safe(async()=>{
      const f=attach.files?.[0];attach.value="";if(!f)return;
      if(f.size>24000)throw Error("Files must be 24 KB or smaller.");
      const content=await f.text();
      const entry=await api("conversations/"+state.thread+"/files",{method:"POST",data:{name:f.name,content}});
      state.files=[...state.files,entry];renderFiles();
    })}});
    fileList=node("div",{class:"bw-files"});
    costLabel=node("small",{class:"bw-muted",role:"status","aria-live":"polite"});
    const query=node("input",{placeholder:"Business name or service",maxLength:120,"aria-label":"Directory search"});
    const directory=node("details",{class:"bw-directory"},node("summary",{},"Attach SBRA directory excerpt"),node("div",{class:"bw-row"},query,button("Find & attach",safe(async()=>{
      if(!confirm("Attach matching listings from the first page of your authorized SBRA directory? This excerpt will be sent to the AI provider when you chat or delegate."))return;
      const snapshot=await api("context/directory?q="+encodeURIComponent(query.value.trim()));
      if(!snapshot.organizations?.length)throw Error("No matching listings in the first directory page. Try another search.");
      const entry=await api("conversations/"+state.thread+"/files",{method:"POST",data:{name:"sbra-directory.json",content:JSON.stringify(snapshot,null,2)}});
      state.files=[...state.files,entry];renderFiles();directory.open=false;
    }),"bw-secondary",!eligible())),node("small",{},"Up to 15 matches from the first directory page; not a comprehensive search."));
    center.replaceChildren(node("div",{class:"bw-chat-head"},node("div",{},node("h2",{},t.title),node("p",{},nameOf(t.agent)+" · Private conversation")),node("div",{class:"bw-row"},button("Export text",safe(async()=>{
      const all=await readMessages(t.id);const blob=new Blob([all.map(m=>(m.role==="user"?"You":nameOf(t.agent))+":\n"+m.content).join("\n\n")],{type:"text/plain"});
      const url=URL.createObjectURL(blob);const a=node("a",{href:url,download:"bob-conversation.txt"});a.click();setTimeout(()=>URL.revokeObjectURL(url),2000);
    }),"bw-secondary"),button("Delete conversation",safe(async()=>{
      if(!confirm("Permanently delete this conversation, its files, jobs and linked routine? Used credits will not be restored."))return;
      await api("conversations/"+t.id,{method:"DELETE"});state.selection++;state.thread=null;state.job=null;state.messages=[];state.files=[];state.draft="";await refresh();render();
    }),"bw-secondary",!!activeJob()))),
      chatLog,node("div",{class:"bw-composer"},!canWork()?node("p",{class:"bw-muted"},eligible()?"Bob is not connected to an AI provider yet.":"Your paid seat is inactive. Previous work remains available."):null,
        fileList,editor,node("div",{class:"bw-compose-actions"},modeSelect,attach,button("Attach text",()=>attach.click(),"bw-secondary",!eligible()),node("span",{class:"bw-spacer"}),send),costLabel,directory,node("small",{class:"bw-muted"},"Text, Markdown, CSV, JSON · 24 KB total. Attached files are included in AI requests for this conversation.")));
    messageView();chatLog.scrollTop=chatLog.scrollHeight;renderFiles();updateComposer();
  }
  function renderAgents(){
    const title=node("div",{class:"bw-section-title"},node("div",{},node("h2",{},"Your workforce"),node("p",{},"Personal specialists, each with independent responsibilities and memory.")),button("+ New agent",()=>editAgent(null),"bw-primary",!eligible()));
    center.replaceChildren(title,node("div",{class:"bw-agent-grid"},...state.agents.map(a=>node("article",{class:"bw-agent"},
      node("div",{class:"bw-section-title"},node("div",{class:"bw-avatar"},a.name.slice(0,2).toUpperCase()),status(a.enabled?"Available":"Paused",a.enabled?"success":"")),
      node("h3",{},a.name),node("p",{},a.instructions),
      node("div",{class:"bw-row"},button("Chat",safe(()=>newThread(a.id,a.name)),"bw-primary",!eligible()||!a.enabled),button("Edit & memory",()=>editAgent(a),"bw-secondary"))))));
  }
  function editAgent(a){
    const name=input("name","Agent name",60),instructions=textarea("instructions","What should this agent do?",3000);
    name.value=a?.name||"";instructions.value=a?.instructions||"";
    const enabled=node("input",{type:"checkbox",checked:a?.enabled??true,disabled:a?.id==="bob"});
    const form=node("form",{class:"bw-form",on:{submit:e=>{e.preventDefault();safe(async()=>{
      await api("agents"+(a?"/"+a.id:""),{method:a?"PATCH":"POST",data:{name:name.value,instructions:instructions.value,enabled:enabled.checked}});
      await refresh();render();
    })();}}},field("Name",name),field("Responsibilities",instructions),node("label",{class:"bw-row"},enabled,"Available for assignments"),node("button",{type:"submit",class:"bw-primary",disabled:!eligible()},"Save agent"));
    const memories=node("div",{});
    center.replaceChildren(button("← Workforce",renderAgents,"bw-secondary"),node("h2",{},a?"Edit "+a.name:"Create an agent"),form,memories);
    if(a){
      const load=async()=>{
        const {memory}=await api("agents/"+a.id+"/memory");
        if(!memories.isConnected)return;
        const m=textarea("memory","A preference, fact, or standing instruction",2000);
        memories.replaceChildren(node("h3",{},"Saved memory"),
          ...memory.map(x=>node("div",{class:"bw-record"},node("p",{},x.content),button("Forget",safe(async()=>{await api("agents/"+a.id+"/memory/"+x.id,{method:"DELETE"});await load();}),"bw-secondary"))),
          node("form",{class:"bw-form",on:{submit:e=>{e.preventDefault();safe(async()=>{await api("agents/"+a.id+"/memory",{method:"POST",data:{content:m.value}});await load();})()}}},field("Add memory",m),node("button",{type:"submit",class:"bw-primary",disabled:!eligible()},"Remember")));
      };
      load().catch(e=>alert(e.message));
    }
  }
  function renderRoutines(){
    center.replaceChildren(node("div",{class:"bw-section-title"},node("div",{},node("h2",{},"Routines"),node("p",{},"Recurring AI assignments use the same subscription credits.")),button("+ New routine",newRoutine,"bw-primary",!eligible())),
      ...(state.routines.length?state.routines.map(r=>node("article",{class:"bw-record"},node("div",{class:"bw-section-title"},node("h3",{},r.name),status(r.enabled?"Scheduled":"Paused",r.enabled?"success":"")),node("p",{},r.prompt),node("small",{},"Every "+r.hours+" hours · Next "+formatTime(r.next)+(r.last_error?" · "+nice(r.last_error):"")),
        node("div",{class:"bw-row"},button(r.enabled?"Pause":"Resume",safe(async()=>{await api("routines/"+r.id,{method:"PATCH",data:{enabled:!r.enabled}});await refresh();render();}),"bw-secondary",!r.enabled&&!eligible()),
          button("Run now",safe(async()=>{const job=await api("routines/"+r.id+"/run",{method:"POST",key:id()});await refresh();await openThread(job.conversation);}),"bw-primary",!canWork()),
          button("Open conversation",safe(()=>openThread(r.conversation)),"bw-secondary")))):[blank("No routines yet","Schedule a recurring check-in, report, or planning assignment.")]));
  }
  function newRoutine(){
    const name=input("name","Weekly priorities",100),prompt=textarea("prompt","Describe the recurring task",4000);
    const interval=node("select",{},...[1,6,24,168].map(h=>option(h,h===168?"Weekly":h===24?"Daily":h===6?"Every 6 hours":"Hourly")));interval.value="24";
    const mode=node("select",{},option("chat","Chat"),option("delegate","Delegate to team"));
    center.replaceChildren(button("← Routines",renderRoutines,"bw-secondary"),node("h2",{},"New routine"),
      node("form",{class:"bw-form",on:{submit:e=>{e.preventDefault();safe(async()=>{await api("routines",{method:"POST",data:{name:name.value,prompt:prompt.value,hours:Number(interval.value),mode:mode.value,agentId:"bob"}});await refresh();render();})()}}},
        field("Name",name),field("Assignment",prompt),field("Repeat",interval),field("Execution",mode),node("button",{type:"submit",class:"bw-primary"},"Schedule routine")));
  }
  function renderJobs(){
    center.replaceChildren(node("h2",{},"Activity"),node("p",{class:"bw-muted"},"Review recent assignments and their status."),...(state.jobs.length?state.jobs.map(j=>node("article",{class:"bw-record"},node("div",{class:"bw-section-title"},node("strong",{},j.request.slice(0,95)),status(nice(j.status),j.status==="completed"?"success":"")),node("small",{},formatTime(j.created)+" · "+nice(j.mode)),
      button("Inspect",safe(async()=>{state.job=await api("jobs/"+j.id);renderActivity();}),"bw-secondary"),button("Open conversation",safe(()=>openThread(j.conversation)),"bw-secondary"))):[blank("No activity yet","Jobs appear when you send a message or run a routine.")]));
  }
  function renderActivity(){
    const j=state.job;
    activity.replaceChildren(node("h2",{},"Job details"),j?node("div",{class:"bw-job"},status(nice(j.status),j.status==="completed"?"success":""),
      node("p",{},j.request),node("small",{},nice(j.mode)+" · "+formatTime(j.updated)),
      ACTIVE.has(j.status)?button("Cancel job",safe(async()=>{state.job=await api("jobs/"+j.id+"/cancel",{method:"POST"});await refresh();renderActivity();updateComposer();}),"bw-secondary"):null,
      j.error?node("p",{class:"bw-error"},j.error):null,
      ...(j.steps||[]).map(s=>node("details",{class:"bw-step"},node("summary",{},s.name+" · "+nice(s.status)),node("p",{},s.assignment),s.result?node("p",{},s.result):null,s.error?node("p",{class:"bw-error"},s.error):null)),
      j.status==="completed"&&j.result?button("Create private Collab draft",()=>reviewAction(j),"bw-secondary",!eligible()):null,
      node("p",{class:"bw-muted"},(j.modelCalls||[]).reduce((s,c)=>s+c.credits,0)+" credits consumed"+(j.reservedCredits?" · "+j.reservedCredits+" reserved":""))):blank("No selected job","Agent assignments, progress, and credit usage will appear here."));
  }
  function reviewAction(job){
    state.tab="action";renderNav();
    const kind=node("select",{},option("need","Request / need"),option("offer","Offer"));
    const title=input("title","Title",200),detail=textarea("detail","Describe the request or offer",5000),geography=node("input",{maxLength:500,placeholder:"Optional service area"});
    title.value=job.request.slice(0,200);detail.value=job.result.slice(0,5000);
    center.replaceChildren(button("← Return to activity",()=>{state.tab="jobs";render();},"bw-secondary"),node("h2",{},"Review private Collab draft"),node("p",{},"Review and edit exactly what will be saved. This creates a private SBRA request or offer under your account. It will not be published to the community."),
      node("form",{class:"bw-form",on:{submit:e=>{e.preventDefault();safe(async()=>{
        if(!confirm("Save this exact request or offer as a private draft in Collab?"))return;
        const saved=await api("actions/opportunity",{method:"POST",data:{jobId:job.id,confirmed:true,kind:kind.value,title:title.value,detail:detail.value,geography:geography.value}});
        center.replaceChildren(node("h2",{},saved.created?"Private draft saved":"Existing draft found"),node("p",{},"Collab confirmed the record. Visibility: "+saved.visibility+". Bob has not published anything."),node("a",{class:"bw-exit",href:"/#view=opportunities&community=sbra"},"Open Collab requests & offers"),button("Return to conversations",()=>{state.tab="chat";render();},"bw-primary"));
      })()}}},field("Type",kind),field("Title",title),field("Details",detail),field("Service area",geography),node("button",{type:"submit",class:"bw-primary"},"Save private draft in Collab")));
  }
  async function poll(){
    if(disposed)return;
    try {
      if(!busy&&state.me){
        const previous=state.job?.id,thread=state.thread,sel=state.selection;
        const [me,j]=await Promise.all([api("me"),api("jobs")]);if(disposed)return;
        state.me=me;state.jobs=j.jobs;renderUsage();
        const current=state.tab==="chat"?state.jobs.find(x=>x.conversation===thread):state.jobs.find(x=>x.id===previous);
        if(current&&sel===state.selection){
          const detail=await api("jobs/"+current.id);
          if(sel===state.selection&&!disposed){const changed=state.job?.status!==detail.status||state.job?.id!==detail.id;state.job=detail;renderActivity();
            if(changed&&state.tab==="chat"&&thread){state.messages=await readMessages(thread);if(sel===state.selection)messageView();}
          }
        }
        updateComposer();
      }
    }catch(e){if(!disposed&&e.name!=="AbortError")alert(e.message);}
    finally{if(!disposed)timer=setTimeout(poll,1800);}
  }
  async function boot(){
    try{await refresh();if(disposed)return;if(state.threads.length)await openThread(state.threads[0].id);else render();}catch(e){if(!disposed){alert(e.message);center.replaceChildren(blank("Bob is unavailable","Check your Collab sign-in or try again."),button("Retry",boot,"bw-primary"));}}
    if(!disposed){clearTimeout(timer);timer=setTimeout(poll,1800);}
  }
  render();boot();
  return ()=>{disposed=true;clearTimeout(timer);requestController.abort();root.replaceChildren();};
}

