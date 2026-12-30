import { chromium } from 'playwright';
import { fetchPublicSnapshot,publicAddress } from './network.mjs';

const inertOrigin='https://snapshot.bob.invalid/';
const csp="default-src 'none'; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'; sandbox";
const bounded=(s,n)=>String(s??'').slice(0,n);

/** Public HTML is retrieved by the DNS-pinned downloader, then rendered in an
 * ephemeral, JS-disabled Chromium context. Chromium itself never contacts a
 * target site: every network request other than the single inert document is blocked. */
export async function inspectPublicPage(url,signal,{fetcher=fetchPublicSnapshot,launch,chromiumSandbox=true}={}){
  const target=publicAddress(url);const snapshot=await fetcher(target.href,signal);
  signal.throwIfAborted();
  const start=launch??(async()=>chromium.launch({headless:true,chromiumSandbox,timeout:10000}));
  const browser=await start();const stop=()=>browser.close().catch(()=>{});
  signal.addEventListener('abort',stop,{once:true});
  try{
    signal.throwIfAborted();
    const context=await browser.newContext({javaScriptEnabled:false,acceptDownloads:false,serviceWorkers:'block',viewport:{width:1280,height:800}});
    let fulfilled=false;
    await context.route('**/*',route=>{
      const req=route.request();
      if(!fulfilled&&req.url()===inertOrigin&&req.method()==='GET'&&req.isNavigationRequest()){
        fulfilled=true;return route.fulfill({status:200,contentType:'text/html; charset=utf-8',headers:{'Content-Security-Policy':csp,'X-Content-Type-Options':'nosniff','Cache-Control':'no-store'},body:snapshot.html});
      }
      return route.abort();
    });
    const page=await context.newPage();page.setDefaultTimeout(6000);
    await page.goto(inertOrigin,{waitUntil:'domcontentloaded',timeout:8000});signal.throwIfAborted();
    const title=bounded(await page.title(),250);
    const text=bounded(await page.locator('body').innerText(),18000);
    const raw=await page.locator('a[href]').evaluateAll(items=>items.slice(0,80).map(a=>({label:(a.innerText||a.textContent||'').slice(0,160),href:a.getAttribute('href')})));
    const links=[];
    for(const item of raw){try{const target=publicAddress(new URL(item.href,snapshot.url).href);if(target.href.length<=700&&!links.some(x=>x.url===target.href))links.push({label:bounded(item.label,160),url:target.href});}catch{}if(links.length>=15)break;}
    if(!text.trim())throw Error('The public snapshot did not contain readable text.');
    return {url:snapshot.url,title,text,links};
  }finally{signal.removeEventListener('abort',stop);await browser.close().catch(()=>{});}
}

