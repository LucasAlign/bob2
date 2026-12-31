import { lookup } from 'node:dns/promises';
import { request } from 'node:https';
import { BlockList, isIP } from 'node:net';
const denied=new BlockList();
for(const [network,prefix] of [['0.0.0.0',8],['10.0.0.0',8],['100.64.0.0',10],['127.0.0.0',8],['169.254.0.0',16],['172.16.0.0',12],['192.0.0.0',24],['192.0.2.0',24],['192.88.99.0',24],['192.168.0.0',16],['198.18.0.0',15],['198.51.100.0',24],['203.0.113.0',24],['224.0.0.0',3]])denied.addSubnet(network,prefix,'ipv4');
export function publicAddress(value){
  if(typeof value!=='string'||value.length>2048)throw Error('Invalid public HTTPS URL.');
  const u=new URL(value),host=u.hostname.toLowerCase();
  if(u.protocol!=='https:'||u.port||u.username||u.password||!host.includes('.')||isIP(host)||host.startsWith('[')||host.endsWith('.')||/\.(local|internal|localhost|home|lan|test|invalid|onion)$/.test(host))throw Error('Only named public HTTPS sites on the default port are supported.');
  u.hash='';return u;
}
export function publicIPv4(records){
  if(!Array.isArray(records)||!records.length||records.some(r=>isIP(r.address)!==4||denied.check(r.address,'ipv4')))throw Error('Host resolves to a private or unavailable network.');
  return records[0].address;
}
function abortable(p,signal){
  return new Promise((resolve,reject)=>{if(signal.aborted){reject(signal.reason);return;}
    const stop=()=>reject(signal.reason);signal.addEventListener('abort',stop,{once:true});
    p.then(resolve,reject).finally(()=>signal.removeEventListener('abort',stop));});
}
function download(url,address,signal){
  return new Promise((resolve,reject)=>{
    const req=request(url,{method:'GET',agent:false,family:4,autoSelectFamily:false,lookup:(_h,_o,cb)=>cb(null,address,4),signal,
      headers:{Accept:'text/html','Accept-Encoding':'identity','User-Agent':'Bob/2.0 (read-only public page inspector)'}},res=>{
      res.on('error',reject);
      if([301,302,303,307,308].includes(res.statusCode)&&res.headers.location){resolve({redirect:res.headers.location});res.destroy();return;}
      if(res.statusCode<200||res.statusCode>=300||!/^text\/html\b/i.test(res.headers['content-type']??'')||!['','identity'].includes(res.headers['content-encoding']??'')){reject(Error('Not a readable public HTML page.'));res.destroy();return;}
      let size=0;const chunks=[];res.on('data',c=>{size+=c.length;if(size>1024*1024){reject(Error('Public page is too large.'));res.destroy();}else chunks.push(c);});
      res.on('end',()=>resolve({html:Buffer.concat(chunks).toString('utf8')}));
    });req.on('error',reject);req.end();
  });
}
export async function fetchPublicSnapshot(value,signal,{resolver=lookup,downloader=download}={}){
  const initial=publicAddress(value);let url=initial;
  const records=await abortable(resolver(initial.hostname,{family:4,all:true}),signal),ip=publicIPv4(records);
  // Pin the exact validated address for every redirect/socket; do not follow cross-origin redirects.
  for(let i=0;i<4;i++){
    signal.throwIfAborted();const result=await downloader(url,ip,signal);
    if(typeof result.html==='string')return {url:url.href,html:result.html};
    url=publicAddress(new URL(result.redirect,url).href);
    if(url.origin!==initial.origin)throw Error('Cross-origin redirects require a new explicit URL.');
  }
  throw Error('Too many redirects.');
}

