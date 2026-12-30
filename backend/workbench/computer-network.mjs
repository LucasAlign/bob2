import { lookup } from 'node:dns/promises';
import { request } from 'node:https';
import { publicAddress,publicIPv4 } from '../browser/network.mjs';
const allowedTypes=/^(?:text\/(?:html|plain|css|javascript|xml)|application\/(?:javascript|json|xml|wasm)|image\/(?:png|jpeg|gif|webp|svg\+xml|x-icon)|font\/(?:woff2?|ttf)|application\/font-woff)(?:;|$)/i;
const csp="default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; form-action 'self'; frame-src 'none'; object-src 'none'; worker-src 'none'; media-src 'none'; base-uri 'none'; sandbox allow-scripts allow-same-origin allow-forms";
export async function fetchComputerResource(value,origin,signal,{resolver=lookup}={}){
  const url=publicAddress(value);if(url.origin!==origin)throw Error('Cross-origin browser request denied.');
  const ip=publicIPv4(await resolver(url.hostname,{family:4,all:true}));signal.throwIfAborted();
  return new Promise((resolve,reject)=>{
    const req=request(url,{method:'GET',agent:false,family:4,autoSelectFamily:false,lookup:(_h,_o,cb)=>cb(null,ip,4),signal,headers:{Accept:'*/*','Accept-Encoding':'identity','User-Agent':'Bob/2.0 (public interactive browser)'}},res=>{
      res.on('error',reject);
      if([301,302,303,307,308].includes(res.statusCode)&&res.headers.location){
        try{const target=publicAddress(new URL(res.headers.location,url).href);if(target.origin!==origin)throw Error();resolve({status:res.statusCode,headers:{location:target.href},body:Buffer.alloc(0)});}catch{reject(Error('Redirect outside approved origin denied.'));}res.destroy();return;
      }
      const type=String(res.headers['content-type']??'text/plain');
      if(res.statusCode<200||res.statusCode>=300||!allowedTypes.test(type)||!['','identity'].includes(res.headers['content-encoding']??'')){res.destroy();reject(Error('Resource denied.'));return;}
      let size=0;const chunks=[];res.on('data',c=>{size+=c.length;if(size>1_500_000){res.destroy();reject(Error('Resource too large.'));}else chunks.push(c);});
      res.on('end',()=>resolve({status:res.statusCode,body:Buffer.concat(chunks),headers:{'content-type':type,'content-security-policy':csp,'x-content-type-options':'nosniff','cache-control':'no-store'}}));
    });
    req.on('error',reject);req.end();
  });
}

