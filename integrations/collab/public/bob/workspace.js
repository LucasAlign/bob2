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
    const items=[...tabItems,...(state.me?.appActionsConfigured||state.me?.computerConfigured||state.me?.authenticatedComputerConfigured?[["tools","Work tools"]]:[])];
    tabs.replaceChildren(...items.map(([key,label])=>node("button",{type:"button","aria-current":state.tab===key?"page":null,on:{click:()=>{state.tab=key;render();if(key==="tools")safe(loadTools)();}}},label)));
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
    else if(state.tab==="tools")renderTools();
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
    const job=state.jobs.find(j=>j.id===m.job);
    if(m.role==="assistant"&&job?.mode==="app_action"&&job.status==="completed"){
      try{const action=JSON.parse(m.content);if(action.kind==="needs_input")body.append(action.question);else{body.append(node("strong",{},"Prepared for review — not executed"),...Object.entries(action).map(([k,v])=>node("div",{},node("strong",{},nice(k)+": "),String(v))),button("Review app action",safe(async()=>{await tool("actions/propose",{jobId:job.id});state.tab="tools";await loadTools();render();}),"bw-primary",!eligible()));}return body;}catch{}
    }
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
    if(state.me?.appActionsConfigured)modeSelect.append(option("app_action","Prepare app action"));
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
      j.status==="completed"&&j.result&&j.mode==="app_action"?button("Review app action",safe(async()=>{const p=await tool("actions/propose",{jobId:j.id});if(p.kind==="needs_input"){alert(p.question);return;}state.tab="tools";await loadTools();render();}),"bw-primary",!eligible()):null,
      j.status==="completed"&&j.result&&!['app_action','computer_plan'].includes(j.mode)?button("Create private Collab draft",()=>reviewAction(j),"bw-secondary",!eligible()):null,
      node("p",{class:"bw-muted"},(j.modelCalls||[]).reduce((s,c)=>s+c.credits,0)+" credits consumed"+(j.reservedCredits?" · "+j.reservedCredits+" reserved":""))):blank("No selected job","Agent assignments, progress, and credit usage will appear here."));
  }
  const tool=(path,data)=>api("tools/"+path,{method:"POST",data});
  async function loadTools(){
    state.tools=await api("tools/status");
    state.proposals=state.tools.appActionsConfigured?(await api("tools/actions")).proposals:[];
    if(state.tab==="tools")renderTools();
  }
  function renderTools(){
    const parts=[node("h2",{},"Work tools"),node("p",{},"Connect your own accounts and review actions before Bob executes them."),button("Refresh connections",safe(loadTools),"bw-secondary")];
    if(state.me?.appActionsConfigured){
      const cards=(state.tools?.availableApps||[]).map(app=>{
        const label={gmail:"Gmail",calendar:"Google Calendar",outlook:"Microsoft Outlook",outlook_calendar:"Outlook Calendar"}[app],connection=state.tools?.connections?.find(c=>c.app===app),microsoft=app.startsWith("outlook"),provider=microsoft?"microsoft":"google";
        return node("article",{class:"bw-agent"},node("h3",{},label),node("p",{},connection?connection.email:"Not connected"),connection?button("Disconnect",safe(async()=>{if(confirm("Disconnect "+label+" from Bob?")){const result=await tool(provider+"/disconnect",{app});await loadTools();if(!result.remoteRevoked)alert("Bob removed the local connection. To revoke the provider's consent as well, use your account's app permissions settings.");}}),"bw-secondary"):button("Connect",safe(async()=>{const response=await tool(provider+"/start",{app}),url=new URL(response.authorizationUrl);if(microsoft?(url.origin!=="https://login.microsoftonline.com"||url.pathname!=="/common/oauth2/v2.0/authorize"):(url.origin!=="https://accounts.google.com"||url.pathname!=="/o/oauth2/v2/auth"))throw Error("Invalid authorization destination.");location.assign(url.href);}),"bw-primary",!eligible()),
          ["calendar","outlook_calendar"].includes(app)&&connection?button("View next 7 days · 1 credit",safe(async()=>{state.calendar=await tool(microsoft?"microsoft/calendar/upcoming":"calendar/upcoming",{});renderTools();await refresh();}),"bw-secondary",!eligible()):null);
      });
      parts.push(node("h3",{},"Connected apps"),node("div",{class:"bw-agent-grid"},cards),node("p",{class:"bw-muted"},"Collab private drafts are available from completed conversations. Other apps will appear as their connectors are enabled."));
      if(state.calendar)parts.push(node("h3",{},"Upcoming calendar events"),node("p",{},state.calendar.account),...state.calendar.events.map(e=>node("p",{},e.title+" — "+e.start)),!state.calendar.events.length?node("p",{},"No events in this window."):null);
      parts.push(node("h3",{},"App actions"),node("p",{},"Use Prepare app action in a Bob conversation to draft an email or calendar event, then review it here."));
      for(const p of state.proposals||[]){
        const details=Object.entries(p.payload||{}).filter(([k])=>k!=="kind").map(([k,v])=>node("div",{},node("strong",{},nice(k)),node("pre",{class:"bw-action-text"},v)));
        parts.push(node("article",{class:"bw-agent"},node("h3",{},["gmail.send","outlook.send"].includes(p.payload.kind)?"Send email":"Create calendar event"),node("p",{},"App: "+nice(p.app)+" · Account: "+p.account),status(nice(p.status),["completed","accepted"].includes(p.status)?"success":""),details,p.error?node("p",{class:"bw-error"},p.error):null,p.providerRef?node("small",{},"Provider response: "+p.providerRef):null,p.status==="pending"?node("div",{class:"bw-row"},button("Approve and execute · 1 credit",safe(async()=>{if(!confirm("Execute this exact reviewed action using "+p.account+"?"))return;await tool("actions/approve",{id:p.id,digest:p.digest,confirmed:true});await loadTools();await refresh();}),"bw-primary",!eligible()),button("Cancel",safe(async()=>{await tool("actions/cancel",{id:p.id});await loadTools();}),"bw-secondary")):null));
      }
    }
    if(state.me?.authenticatedComputerConfigured)renderAuthenticatedBrowser(parts);
    if(state.me?.computerConfigured){
      const v=state.computer,url=node("input",{placeholder:"https://example.com",maxLength:2048,"aria-label":"Public website URL"});
      const step=async action=>{if(!confirm("Run this exact browser step? "+JSON.stringify(action)))return;state.computer=await tool("computer/step",{id:v.id,revision:v.revision,action,confirmed:true});state.computerPlan=null;renderTools();await refresh();};
      parts.push(node("h3",{},"Interactive browser"),node("p",{},"Public, isolated HTTPS sites only. No logins, private pages, files, purchases, or form submissions to external services. Sessions expire after 10 minutes."));
      if(!v)parts.push(node("div",{class:"bw-row"},url,button("Open · 2 credits",safe(async()=>{state.computer=await tool("computer/open",{id:id(),url:url.value});renderTools();await refresh();}),"bw-primary",!eligible())));
      else{
        const goal=node("input",{placeholder:"What should Bob do next?",maxLength:500,"aria-label":"Computer task"});
        parts.push(node("article",{class:"bw-agent"},node("h3",{},v.title||v.url),node("p",{},v.url),node("small",{},v.stepsRemaining+" steps remaining"),/^[A-Za-z0-9+/=]+$/.test(v.screenshot)&&v.screenshot.length<=1_000_000?node("img",{src:"data:image/jpeg;base64,"+v.screenshot,alt:"Current isolated browser screen",class:"bw-screen"}):null,
          node("div",{class:"bw-row"},button("Refresh · 1 credit",safe(async()=>{state.computer=await tool("computer/observe",{id:v.id});state.computerPlan=null;renderTools();await refresh();}),"bw-secondary",!eligible()),button("Scroll down · 1 credit",safe(()=>step({kind:"scroll",amount:500})),"bw-secondary",!eligible()),button("Close session",safe(async()=>{await tool("computer/close",{id:v.id});state.computer=null;state.computerPlan=null;renderTools();}),"bw-secondary")),
          node("div",{class:"bw-row"},goal,button("Ask Bob for next step",safe(async()=>{const result=await tool("computer/plan",{id:v.id,goal:goal.value});state.computer=result.view;state.computerPlan={jobId:result.job.id,revision:result.view.revision};renderTools();await refresh();}),"bw-primary",!eligible())),
          state.computerPlan?node("div",{},button("Check Bob's proposed step",safe(async()=>{state.computerPlan.job=await api("jobs/"+state.computerPlan.jobId);renderTools();}),"bw-secondary"),state.computerPlan.job?node("div",{},status(nice(state.computerPlan.job.status)),node("pre",{class:"bw-action-text"},state.computerPlan.job.result||state.computerPlan.job.error||"Waiting for Bob"),state.computerPlan.job.status==="completed"&&state.computerPlan.revision===v.revision&&JSON.parse(state.computerPlan.job.result).kind!=="finished"?button("Approve Bob's step · 1 credit",safe(()=>step(JSON.parse(state.computerPlan.job.result))),"bw-primary",!eligible()):null):null):null,
          node("h3",{},"Visible controls"),...v.controls.map(c=>node("div",{class:"bw-row"},node("span",{},c.label),c.fillable?button("Type text",safe(async()=>{const text=prompt("Enter public, non-sensitive text for "+c.label);if(text!==null)await step({kind:"fill",control:c.index,text});}),"bw-secondary",!eligible()):button("Click",safe(()=>step({kind:"click",control:c.index})),"bw-secondary",!eligible())))));
      }
    }
    center.replaceChildren(...parts);
  }
  function renderAuthenticatedBrowser(parts){
    const v=state.authBrowser,sites=state.tools?.sites||[],request=(path,data)=>tool("auth-browser/"+path,data);
    const update=async(path,data)=>{state.authBrowser=await request(path,data);state.authPlan=null;renderTools();await refresh();};
    const close=async session=>{await request("close",{id:session});state.authBrowser=null;state.authPlan=null;await loadTools();};
    const operation=(path,action)=>update(path,{id:v.id,revision:v.revision,action,confirmed:true});
    parts.push(node("h3",{},"Signed-in browser"),node("p",{},"Sign in yourself to an approved site in a separate temporary browser. Private sign-in input stays out of Bob's conversations and model requests. Sessions close after 15 minutes; no saved login profile."));
    if(!v){
      const current=state.tools?.activeSession;
      if(current){parts.push(node("div",{class:"bw-row"},button("Resume existing session · 1 credit",safe(()=>update("observe",{id:current.id})),"bw-secondary",!eligible()),button("Close existing session",safe(()=>close(current.id)),"bw-secondary")));return;}
      if(!sites.length){parts.push(node("p",{class:"bw-muted"},"No approved sites are configured for the pilot."));return;}
      const select=node("select",{"aria-label":"Approved sign-in site"},...sites.map(s=>option(s.id,s.label+" — "+s.origin)));
      parts.push(node("div",{class:"bw-row"},select,button("Start private sign-in · 2 credits",safe(async()=>{const s=sites.find(x=>x.id===select.value);if(!s||!confirm("Open a temporary browser at "+s.origin+"? Only enter credentials for this site. Input passes through Collab and Bob's private browser service, not the AI model."))return;await update("open",{id:id(),site:s.id});}),"bw-primary",!eligible())));return;
    }
    const privateMode=v.phase==="member",controls=v.controls||[];
    const body=[node("h3",{},v.url),status(privateMode?"You have control":"Bob assistance · read-only",privateMode?"":"success"),node("small",{},v.stepsRemaining+" steps remaining · ends "+formatTime(v.expiresAt)),/^[A-Za-z0-9+/=]+$/.test(v.screenshot||"")&&v.screenshot.length<=1_000_000?node("img",{src:"data:image/jpeg;base64,"+v.screenshot,alt:"Private browser screen",class:"bw-screen"}):null,
      node("div",{class:"bw-row"},button("Refresh screen · 1 credit",safe(()=>update("observe",{id:v.id})),"bw-secondary",!eligible()),button("Scroll down · 1 credit",safe(()=>operation(privateMode?"member-step":"assist-step",{kind:"scroll",amount:500})),"bw-secondary",!eligible()),button("Close & clear session",safe(()=>close(v.id)),"bw-secondary"))];
    if(privateMode){
      body.push(node("p",{},"Bob cannot see this sign-in screen or type your credentials. Use the private fields below. A sign-in submission requires your confirmation."));
      for(const c of controls){
        if(c.fillable){const fieldInput=node("input",{type:c.secret?"password":"text",autocomplete:"off",maxLength:1024,"aria-label":"Private field: "+c.label});body.push(node("div",{class:"bw-row"},field(c.label,fieldInput),button("Type privately · 1 credit",safe(async()=>{const value=fieldInput.value;fieldInput.value="";await operation("member-step",{kind:"fill",control:c.index,value});}),"bw-secondary",!eligible())));}
        else if(c.submit)body.push(node("div",{class:"bw-row"},node("span",{},c.label),button("Submit sign-in · 1 credit",safe(async()=>{if(confirm("Submit this sign-in form only to "+v.origin+"?"))await operation("member-step",{kind:"submit",control:c.index});}),"bw-primary",!eligible())));
        else if(c.clickable)body.push(node("div",{class:"bw-row"},node("span",{},c.label),button("Click · 1 credit",safe(()=>operation("member-step",{kind:"click",control:c.index})),"bw-secondary",!eligible())));
      }
      body.push(button("Finish sign-in & review page for Bob · 1 credit",safe(async()=>{if(confirm("Switch to read-only assistance? You will review the exact text separately before Bob receives it."))await update("handoff",{id:v.id,revision:v.revision,confirmed:true});}),"bw-primary",!eligible()||!v.canHandoff));
    }else{
      body.push(button("Take back control · 1 credit",safe(()=>update("takeover",{id:v.id,revision:v.revision,confirmed:true})),"bw-secondary",!eligible()));
      if(v.preview?.snapshot){const goal=node("input",{placeholder:"What should Bob find on this page?",maxLength:500,"aria-label":"Authenticated browser task"});const snapshot=v.preview.snapshot;
        body.push(node("h4",{},"Review the exact text Bob will receive"),node("p",{class:"bw-muted"},"The excerpt below and your task will be stored in your Bob conversation and sent to the model provider. No screenshot, cookie or login input is included. Do not share sensitive information."),node("pre",{class:"bw-action-text"},JSON.stringify(snapshot,null,2)),goal,button("Share reviewed text & ask Bob",safe(async()=>{if(!confirm("Send only the displayed text and your task to Bob's AI model?"))return;const result=await request("plan",{id:v.id,revision:v.revision,digest:v.preview.digest,goal:goal.value,confirmed:true});state.authPlan={jobId:result.job.id,revision:v.revision};renderTools();await refresh();}),"bw-primary",!eligible()));
      }
      if(state.authPlan){const p=state.authPlan;body.push(button("Check Bob's result",safe(async()=>{p.job=await api("jobs/"+p.jobId);renderTools();}),"bw-secondary"),p.job?node("div",{},status(nice(p.job.status)),node("pre",{class:"bw-action-text"},p.job.result||p.job.error||"Waiting for Bob"),p.job.status==="completed"&&p.revision===v.revision&&JSON.parse(p.job.result).kind!=="finished"?button("Approve Bob's read step · 1 credit",safe(async()=>{const action=JSON.parse(p.job.result);if(confirm("Run this reviewed read-only step? "+JSON.stringify(action)))await operation("assist-step",action);}),"bw-primary",!eligible()):null):null);}
      for(const c of controls)body.push(node("div",{class:"bw-row"},node("span",{},c.label),button("Open read link · 1 credit",safe(()=>operation("assist-step",{kind:"click",control:c.index})),"bw-secondary",!eligible())));
    }
    parts.push(node("article",{class:"bw-agent"},body));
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
    try{await refresh();if(disposed)return;if(state.threads.length)await openThread(state.threads[0].id);else render();const url=new URL(location.href),connection=url.searchParams.get("connection");if(connection&&state.me?.appActionsConfigured){url.searchParams.delete("connection");history.replaceState(null,"",url.href);state.tab="tools";await loadTools();render();alert(connection==="success"?"Account connection completed.":"Account connection could not be completed. Try connecting again.");}}catch(e){if(!disposed){alert(e.message);center.replaceChildren(blank("Bob is unavailable","Check your Collab sign-in or try again."),button("Retry",boot,"bw-primary"));}}
    if(!disposed){clearTimeout(timer);timer=setTimeout(poll,1800);}
  }
  render();boot();
  return ()=>{disposed=true;clearTimeout(timer);requestController.abort();root.replaceChildren();};
}
