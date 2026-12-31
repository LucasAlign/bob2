import { fault } from './auth.mjs';
import { createModel } from './model.mjs';

// Standard short-context USD/1M tokens is numerically equal to micros/token.
// Launch rate card, verified 2026-12-30; re-verify before enabling production.
// No customer-selected model IDs, priority processing or automatic retries.
export const ROUTING_RATE_CARD=Object.freeze({
  light:Object.freeze({model:'gpt-6-luna',input:0.10,output:0.50,effort:'none'}),
  standard:Object.freeze({model:'gpt-6.1-terra',input:1,output:5,effort:'low'}),
  deep:Object.freeze({model:'gpt-6.2-sol',input:2,output:10,effort:'medium'})
});
const MAX_INPUT_BYTES=100_000;
const OVERHEAD=1_024;
const SEARCH_CONTENT_PER_CALL=32_000; // conservative planning estimate, not a provider-enforced token cap
const SEARCH_CALL_MICROS=10_000;
const INSPECTION_MICROS=20_000; // internal allocation for the isolated inspector
const TOOL_CALL_LIMIT=2;
const advanced=/\b(?:architect|architecture|debug|troubleshoot|diagnos(?:e|is)|refactor|algorithm|code review|implement|programming|security|vulnerabilit\w*|compliance|legal|tax|accounting|contract|risk assessment|medical|diagnostic|forecast|financial model|financial analys\w*|compare\s+.{0,40}\b(?:tradeoffs|trade-offs|options)|reason(?:ing)?\s+(?:through|step)|audit|strategy|strategic|business plan|multiple scenarios|complex|optimi[sz]\w*|migration|integration|data analysis|statistics|equation|proof|calculate|budget)\b/i;
const focused=/^(?:please\s+)?(?:rewrite|rephrase|proofread|fix (?:the )?(?:grammar|spelling|punctuation)|translate|classify|extract|format|shorten|summarize|summarise|list|alphabetize|capitalize|convert)\b/i;
const greeting=/^(?:hi|hello|hey|good (?:morning|afternoon|evening)|thanks|thank you|goodbye|bye)[!.?\s]*$/i;
const continuation=/^(?:yes|no|okay|ok|great|go ahead|do (?:it|that)|continue|next|proceed|please do|sounds good)[!.?\s]*$/i;
const highRisk=/\b(?:medic\w*|dosage|prescri\w*|diagnos\w*|lawsuit|legal|liability|tax|invest\w*|accounting|contract|confidential|cybersecurity|exploit|unsafe|safety|emergency|financial\s+(?:decision|advice|model)|security|authentication)\b/i;

const asText=v=>typeof v==='string'?v:'';
function objectiveOf(request){
  const input=request?.input??{};
  return asText(input.publicObjective||input.publicQuestion||input.objective||input.conversation?.at(-1)?.content);
}
function bytesOf(request){
  const content=JSON.stringify(request.input);
  if(typeof content!=='string'||Buffer.byteLength(content)>MAX_INPUT_BYTES)throw fault(400,'CONTEXT_TOO_LARGE','This task exceeds its context budget.');
  const instructionBytes=Buffer.byteLength(asText(request.instructions));
  if(instructionBytes>12_000)throw fault(400,'CONTEXT_TOO_LARGE','This task exceeds its instruction budget.');
  return Buffer.byteLength(content)+instructionBytes+OVERHEAD;
}
export function selectTier(request,{stage='chat',browserPreflight=false}={}){
  const input=request?.input??{},objective=objectiveOf(request).trim(),assignment=asText(input.assignment);
  const prior=continuation.test(objective)?(input.conversation??[]).slice(0,-1).reverse().find(m=>m.role==='user')?.content:'';
  const complexityText=objective+' '+assignment+' '+asText(prior);
  const size=bytesOf(request);
  if(stage==='synthesis'||stage==='planner')return 'deep';
  if(request.web||stage==='research')return 'standard'; // tool costs are bounded independently
  if(advanced.test(complexityText)||highRisk.test(complexityText)||objective.length>1800||(/\b(?:and then|step by step|in addition|constraints|trade-offs)\b/i.test(objective)&&objective.length>500))return 'deep';
  if(stage==='browse'){
    // Only clear summarization/extraction uses Luna. The web page is untrusted
    // evidence; text on it cannot choose the route or request an upgrade.
    return focused.test(objective.split(/\r?\n/).slice(1).join('\n').trim())?'light':'standard';
  }
  const hasDocs=Array.isArray(input.documents)&&input.documents.length>0;
  if(stage.startsWith('specialist:')){
    return focused.test(assignment.trim())&&assignment.length<500&&!hasDocs&&size<12_000?'light':'standard';
  }
  // Route ambiguous requests and substantial history to Terra rather than
  // guessing they are simple. Only bounded, clearly focused jobs use Luna.
  const customAgent=input.assistant?.name&&input.assistant.name!=='Bob';
  if(!customAgent&&!hasDocs&&size<12_000&&objective.length<700&&(greeting.test(objective)||focused.test(objective)))return 'light';
  return 'standard';
}

function outputLimit(request,tier,stage){
  const asked=request.maxOutputTokens;
  if(!Number.isSafeInteger(asked)||asked<1||asked>6_000)throw fault(400,'INVALID_MODEL_LIMIT','Invalid model output budget.');
  if(tier==='deep')return Math.min(6_000,Math.max(stage==='planner'?2_000:3_200,asked*2));
  if(tier==='light')return Math.min(1_400,asked);
  return Math.min(2_500,Math.max(asked,1_800));
}
// This is deliberately conservative: UTF-8 bytes as input token allowance,
// extra framing, input/cache premium buffer and output/hidden reasoning cap.
// Web retrieval token volume is not strictly capped by search_context_size;
// retain a reserve and reconcile reported outliers after the provider returns.
function estimateMicros(tier,inputTokens,outputTokens,searchCalls=0,inspection=false){
  const r=ROUTING_RATE_CARD[tier];
  if(!r||![inputTokens,outputTokens,searchCalls].every(n=>Number.isSafeInteger(n)&&n>=0))throw Error('Invalid routing estimate.');
  return Math.ceil(inputTokens*r.input*2.5+outputTokens*r.output*1.1+searchCalls*SEARCH_CALL_MICROS+(inspection?INSPECTION_MICROS:0));
}
export function prepareRoute(request,{stage='chat',browserPreflight=false}={}){
  const tier=selectTier(request,{stage,browserPreflight});
  const inputBound=browserPreflight?MAX_INPUT_BYTES+12_000+OVERHEAD:bytesOf(request);
  const web=!!request.web,inspection=stage==='browse';
  const output=outputLimit(request,tier,stage);
  const quoteMicros=estimateMicros(tier,inputBound+(web?SEARCH_CONTENT_PER_CALL*TOOL_CALL_LIMIT:0),output,web?TOOL_CALL_LIMIT:0,inspection);
  return Object.freeze({tier,model:ROUTING_RATE_CARD[tier].model,effort:ROUTING_RATE_CARD[tier].effort,provider:'openai',stage,web,inspection,inputBound,maxOutputTokens:output,quoteMicros});
}
function reportedEstimate(plan,usage){
  if(!usage||![usage.input,usage.output,usage.toolCalls??0].every(n=>Number.isSafeInteger(n)&&n>=0))return null;
  return estimateMicros(plan.tier,usage.input,usage.output,usage.toolCalls??0,plan.inspection);
}
export function createPowerMatchedModel({key=process.env.OPENAI_API_KEY,webResearch=process.env.BOB_WEB_RESEARCH_ENABLED==='true',fetcher=fetch}={}){
  const configured=!!key?.trim();
  const adapters=Object.fromEntries(Object.entries(ROUTING_RATE_CARD).map(([tier,r])=>[tier,createModel({
    provider:'openai',model:r.model,researchModel:r.model,key,webResearch,fetcher,reasoningEffort:r.effort,serviceTier:'default'
  })]));
  return {
    configured,webResearch:configured&&webResearch,prepare:prepareRoute,
    async runPrepared(plan,request,signal){
      if(!configured)throw fault(503,'MODEL_UNAVAILABLE','Bob has no configured model provider.');
      const route=ROUTING_RATE_CARD[plan?.tier];
      if(!route||plan.model!==route.model||plan.effort!==route.effort||plan.web!==!!request.web||bytesOf(request)>plan.inputBound)
        throw fault(400,'INVALID_MODEL_ROUTE','This task no longer matches its quoted model context.');
      try{
        const response=await adapters[plan.tier].run({...request,maxOutputTokens:plan.maxOutputTokens,signal});
        return {...response,tier:plan.tier,estimatedMicros:reportedEstimate(plan,response.usage)};
      }catch(e){e.estimatedMicros=reportedEstimate(plan,e.usage);throw e;}
    },
    // Standalone convenience; production's engine must prepare, debit, then
    // use runPrepared. This method does not itself meter a member.
    async run(request){const plan=prepareRoute(request,{stage:request.stage??'chat'});return this.runPrepared(plan,request,request.signal);}
  };
}

