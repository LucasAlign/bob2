import { fault } from './auth.mjs';

// Model calls are charged/reserved by the engine before this adapter runs.
// No API key, browser credential, or entitlement is exposed to a model.
export function createModel({ provider = process.env.BOB_MODEL_PROVIDER || 'openai',
  model = process.env.BOB_MODEL || (provider === 'anthropic' ? '' : 'gpt-5.4-mini'),
  key = provider === 'anthropic' ? process.env.ANTHROPIC_API_KEY : process.env.OPENAI_API_KEY,
  webResearch = process.env.BOB_WEB_RESEARCH_ENABLED === 'true', researchModel = process.env.BOB_RESEARCH_MODEL || model,
  fetcher = fetch, reasoningEffort, serviceTier } = {}) {
  if (!['openai','anthropic'].includes(provider)) throw new Error('Unsupported BOB_MODEL_PROVIDER.');
  const configured = !!(key?.trim() && model?.trim());
  return {
    configured, provider, model, webResearch:configured&&provider==='openai'&&webResearch,
    async run({ instructions, input, maxOutputTokens, signal, json = false, web = false }) {
      if (!configured) throw fault(503, 'MODEL_UNAVAILABLE', 'Bob has no configured model provider.');
      if(web&&(!webResearch||provider!=='openai'))throw fault(503,'RESEARCH_UNAVAILABLE','Public web research is not configured.');
      // Limit input bytes and output tokens. Credits are bounded by calls,
      // and raw provider usage is collected separately for future pricing.
      const content = JSON.stringify(input);
      if (Buffer.byteLength(content) > 100_000) throw fault(400, 'CONTEXT_TOO_LARGE', 'This task exceeds its context budget.');
      const combined = AbortSignal.any([signal, AbortSignal.timeout(web?90_000:60_000)]);
      let url, headers, body;
      if (provider === 'openai') {
        url = 'https://api.openai.com/v1/responses';
        headers = { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' };
        body = { model:web?researchModel:model, instructions: instructions + (json ? '\nReturn a valid JSON object with no markup.' : ''), input: content, max_output_tokens: maxOutputTokens, store: false,
          ...(reasoningEffort?{reasoning:{effort:reasoningEffort}}:{}),...(serviceTier?{service_tier:serviceTier}:{}),
          ...(web?{tools:[{type:'web_search',search_context_size:'low'}],tool_choice:'required',max_tool_calls:2}:{}),
          ...(json ? { text: { format: { type: 'json_object' } } } : {}) };
      } else {
        url = 'https://api.anthropic.com/v1/messages';
        headers = { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'Content-Type': 'application/json' };
        body = { model, system: instructions + (json ? '\nReturn a valid JSON object with no markup.' : ''), max_tokens: maxOutputTokens, messages: [{ role: 'user', content }] };
      }
      const res = await fetcher(url, { method: 'POST', headers, body: JSON.stringify(body), signal: combined });
      if (!res.ok) throw fault(502, 'PROVIDER_ERROR', 'Bob could not reach the model provider.');
      const data = await res.json();
      const usage = {input:Number(data.usage?.input_tokens)||0,output:Number(data.usage?.output_tokens)||0,
        ...(web?{toolCalls:(data.output??[]).filter(x=>x.type==='web_search_call').length}:{})};
      const paidFault=(code,message)=>Object.assign(fault(502,code,message),{usage:data.usage?usage:undefined});
      if (provider === 'openai' && data.status !== 'completed' || provider === 'anthropic' && data.stop_reason === 'max_tokens') {
        throw paidFault('INCOMPLETE_MODEL_RESULT', 'The model did not complete the response.');
      }
      const parts=provider==='openai'?(data.output??[]).filter(x=>x.type==='message').flatMap(x=>x.content??[]).filter(x=>x.type==='output_text'):[];
      const text = provider === 'openai'
        ? parts.map(x=>x.text).join('\n')
        : (data.content ?? []).filter(x => x.type === 'text').map(x => x.text).join('\n');
      if (!text.trim()) throw paidFault('EMPTY_MODEL_RESULT', 'The model returned no usable response.');
      const citations=[];let offset=0;
      if(web){
        for(const part of parts){
          for(const a of part.annotations??[]){
            if(a.type!=='url_citation'||typeof a.url!=='string'||a.url.length>2000)continue;
            try{const u=new URL(a.url);if(!['https:','http:'].includes(u.protocol)||u.username||u.password)continue;
              citations.push({url:u.href,title:String(a.title||u.hostname).slice(0,220),start:Number.isInteger(a.start_index)?offset+a.start_index:null,end:Number.isInteger(a.end_index)?offset+a.end_index:null});
            }catch{}
          }offset+=part.text.length+1;
        }
        if(!(data.output??[]).some(x=>x.type==='web_search_call')||!citations.length)throw paidFault('NO_RESEARCH_SOURCES','Public research returned no verified source annotations.');
      }
      return { text: text.slice(0, 24000), citations:citations.slice(0,40), usage, provider, model:web?researchModel:model };
    }
  };
}

