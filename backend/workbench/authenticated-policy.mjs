import { publicAddress } from '../browser/network.mjs';
import { fault } from '../auth.mjs';
const exact=(x,k)=>x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).sort().join(',')===[...k].sort().join(',');
export const cleanPath=p=>typeof p==='string'&&p.length<=160&&/^\/[A-Za-z0-9_./-]*$/.test(p)&&!p.includes('//')&&!p.split('/').some(x=>x==='.'||x==='..');
function paths(v,max=20){if(!Array.isArray(v)||v.length>max||v.some(p=>!cleanPath(p)))throw Error('Invalid authenticated browser path policy.');return [...new Set(v)];}
export function parseSitePolicy(value){
  if(typeof value==='string')value=JSON.parse(value);
  if(!Array.isArray(value)||value.length>20)throw Error('Provide up to 20 reviewed authenticated site profiles.');
  const ids=new Set(),origins=new Set();
  return value.map(s=>{
    if(!exact(s,['id','label','origin','startPath','loginPosts','readPaths','assetPrefixes'])||typeof s.id!=='string'||!/^[a-z0-9-]{2,40}$/.test(s.id)||typeof s.label!=='string'||!s.label.trim()||s.label.length>80||typeof s.origin!=='string'||!cleanPath(s.startPath))throw Error('Invalid authenticated site profile.');
    const u=publicAddress(s.origin);if(u.origin!==s.origin||u.pathname!=='/'||u.search||ids.has(s.id)||origins.has(u.origin))throw Error('Use distinct exact HTTPS origins and IDs.');ids.add(s.id);origins.add(u.origin);
    const loginPosts=paths(s.loginPosts),readPaths=paths(s.readPaths),assetPrefixes=paths(s.assetPrefixes);
    if(!loginPosts.length||!readPaths.length||loginPosts.some(p=>p==='/'||p.endsWith('/')||p===s.startPath)||!assetPrefixes.every(p=>p.length>1&&p.endsWith('/'))||readPaths.includes(s.startPath)||loginPosts.some(p=>readPaths.includes(p)))throw Error('Use distinct exact sign-in GET, POST and read routes; assets require a non-root directory prefix.');
    return Object.freeze({id:s.id,label:s.label,origin:u.origin,startPath:s.startPath,loginPosts:Object.freeze(loginPosts),readPaths:Object.freeze(readPaths),assetPrefixes:Object.freeze(assetPrefixes)});
  });
}
export function siteUrl(site,value){
  let u;try{u=publicAddress(value);}catch{throw fault(400,'ORIGIN_REJECTED','Site is outside the authenticated browser policy.');}
  if(u.origin!==site.origin||!cleanPath(u.pathname)||u.search)throw fault(400,'ORIGIN_REJECTED','Only configured same-origin paths without query strings are permitted.');return u;
}
export function allowedRead(site,u,resource,phase){
  // Navigations and document/API reads must be reviewed explicit routes, not asset prefixes.
  if(site.readPaths.includes(u.pathname))return ['document','xhr','fetch'].includes(resource);
  if(phase==='member'&&u.pathname===site.startPath)return resource==='document';
  return ['stylesheet','script','image','font'].includes(resource)&&site.assetPrefixes.some(p=>u.pathname.startsWith(p));
}
export function validatePrivateStep(v){
  if(v?.kind==='fill'&&exact(v,['kind','control','value'])&&Number.isInteger(v.control)&&v.control>=0&&v.control<40&&typeof v.value==='string'&&v.value.length<=1024&&!/[\x00-\x1f\x7f]/.test(v.value))return {kind:'fill',control:v.control,value:v.value};
  if(['click','submit'].includes(v?.kind)&&exact(v,['kind','control'])&&Number.isInteger(v.control)&&v.control>=0&&v.control<40)return {kind:v.kind,control:v.control};
  if(v?.kind==='scroll'&&exact(v,['kind','amount'])&&Number.isInteger(v.amount)&&Math.abs(v.amount)<=1000&&v.amount!==0)return {kind:'scroll',amount:v.amount};
  throw fault(400,'INVALID_BROWSER_STEP','Use an explicit private fill, click, login submit, or scroll.');
}
export function validateAssistStep(v){
  if(v?.kind==='click'&&exact(v,['kind','control'])&&Number.isInteger(v.control)&&v.control>=0&&v.control<40)return {kind:'click',control:v.control};
  if(v?.kind==='scroll'&&exact(v,['kind','amount'])&&Number.isInteger(v.amount)&&Math.abs(v.amount)<=1000&&v.amount!==0)return {kind:'scroll',amount:v.amount};
  throw fault(400,'INVALID_BROWSER_STEP','Bob can only click reviewed read links or scroll during authenticated assistance.');
}
