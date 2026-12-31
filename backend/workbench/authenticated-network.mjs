import { lookup } from 'node:dns/promises';
import { request } from 'node:https';
import { publicIPv4 } from '../browser/network.mjs';
import { siteUrl } from './authenticated-policy.mjs';
const types=/^(?:text\/(?:html|plain|css|javascript|xml)|application\/(?:javascript|json|xml)|image\/(?:png|jpeg|gif|webp|svg\+xml|x-icon)|font\/(?:woff2?|ttf)|application\/font-woff)(?:;|$)/i;
const csp="default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; form-action 'self'; frame-src 'none'; object-src 'none'; worker-src 'none'; media-src 'none'; base-uri 'none'; sandbox allow-scripts allow-same-origin allow-forms";
export async function fetchAuthenticatedResource({site,url,method,cookie='',body=null,contentType=null,signal},{resolver=lookup,requester=request}={}){
  const u=siteUrl(site,url);if(!['GET','POST'].includes(method)||method==='POST'&&(!site.loginPosts.includes(u.pathname)||!Buffer.isBuffer(body)||body.length>16000||contentType?.split(';')[0]!=='application/x-www-form-urlencoded')||method==='GET'&&body!==null)throw Error('Network operation denied.');
  const ip=publicIPv4(await resolver(u.hostname,{family:4,all:true}));signal.throwIfAborted();
  return new Promise((resolve,reject)=>{
    const headers={Accept:'*/*','Accept-Encoding':'identity','User-Agent':'Bob/2.0 (isolated member browser)',...(cookie?{Cookie:cookie}:{}),...(method==='POST'?{'Content-Type':contentType,'Content-Length':body.length,Origin:u.origin,Referer:u.origin+site.startPath}:{})};
    const req=requester(u,{method,agent:false,family:4,autoSelectFamily:false,lookup:(_h,_o,cb)=>cb(null,ip,4),signal,headers},res=>{
      res.on('error',reject);const h=res.headers,cookies=Array.isArray(h['set-cookie'])?h['set-cookie']:[];
      // The browser enforces cookie scope and HttpOnly. Keep cookies only inside the ephemeral context.
      if(cookies.length>30||cookies.some(c=>c.length>4096||/[\r\n]/.test(c)||!/;\s*secure\s*(?:;|$)/i.test(c))){res.destroy();reject(Error('Unsafe cookie policy.'));return;}
      const out={'cache-control':'no-store','x-content-type-options':'nosniff',...(cookies.length?{'set-cookie':cookies.join('\n')}:{})};
      if([301,302,303,307,308].includes(res.statusCode)&&h.location){
        try{const to=siteUrl(site,new URL(h.location,u).href);if(!site.readPaths.includes(to.pathname)&&to.pathname!==site.startPath)throw Error();if(method==='POST'&&![302,303].includes(res.statusCode))throw Error();resolve({status:res.statusCode,headers:{...out,location:to.href},body:Buffer.alloc(0)});}catch{reject(Error('Redirect denied.'));}res.destroy();return;
      }
      const type=String(h['content-type']??'text/plain');if(res.statusCode<200||res.statusCode>=400||!types.test(type)||!['','identity'].includes(h['content-encoding']??'')||h['content-disposition']){res.destroy();reject(Error('Resource denied.'));return;}
      let count=0;const chunks=[];res.on('data',c=>{count+=c.length;if(count>1500000){res.destroy();reject(Error('Resource exceeds limit.'));}else chunks.push(c);});res.on('end',()=>resolve({status:res.statusCode,headers:{...out,'content-type':type,'content-security-policy':(typeof h['content-security-policy']==='string'?h['content-security-policy']+', ':'')+csp},body:Buffer.concat(chunks)}));
    });req.on('error',reject);req.end(body??undefined);
  });
}
