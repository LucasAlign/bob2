import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { evaluateProductionConfig } from '../backend/production/preflight.mjs';
import { smoke } from '../backend/production/smoke.mjs';
const {publicKey,privateKey}=generateKeyPairSync('ed25519'),pub=publicKey.export({type:'spki',format:'pem'}),priv=privateKey.export({type:'pkcs8',format:'pem'});
test('production config rejects mixed-role secrets, missing pilot owners, insecure TLS and duplicate tool secrets',()=>{
  const good={BOB_DATABASE_URL:'postgresql://api:fixture@db.example.org/bob?sslmode=verify-full',BOB_COLLAB_PUBLIC_KEY:pub};assert.equal(evaluateProductionConfig('api',good).ok,true);
  const bad=evaluateProductionConfig('api',{...good,OPENAI_API_KEY:'must-not-leak',BOB_AUTH_BROWSER_ENABLED:'true',BOB_AUTH_BROWSER_URL:'http://localhost',NODE_TLS_REJECT_UNAUTHORIZED:'0'});assert.equal(bad.ok,false);assert.match(bad.errors.join(' '),/OPENAI_API_KEY.*BOB_AUTH_BROWSER_URL.*BOB_AUTH_BROWSER_SECRET.*BOB_AUTH_BROWSER_PILOT_OWNERS.*TLS/);assert.doesNotMatch(JSON.stringify(bad),/must-not-leak/);
  const auth={BOB_AUTH_BROWSER_ENABLED:'true',BOB_AUTH_BROWSER_SECRET:'x'.repeat(32),BOB_AUTH_BROWSER_PILOT_OWNERS:JSON.stringify([['sbra','test-person']]),BOB_AUTH_BROWSER_SITES:JSON.stringify([{id:'fixture',label:'Fixture',origin:'https://example.org',startPath:'/login',loginPosts:['/session'],readPaths:['/dashboard'],assetPrefixes:['/assets/']}])};assert.equal(evaluateProductionConfig('authenticated-browser',auth).ok,true);assert.equal(evaluateProductionConfig('authenticated-browser',{...auth,BOB_CONNECTOR_VAULT_KEY:'forbidden'}).ok,false);
});
test('read-only staging smoke reports readiness and configured feature flags without returning member data',async()=>{
  const paths=[];const fetcher=async(url,init)=>{paths.push(url.pathname);assert.equal(init.redirect,'error');switch(url.pathname){case '/healthz':return Response.json({status:'ok'});case '/readyz':return Response.json({status:'ready'});case '/v1/me':assert.match(init.headers.Authorization,/^Bearer /);return Response.json({personId:'fixture',usage:{active:true,creditLimit:300},modelConfigured:true});case '/v1/tools/status':return Response.json({authenticatedComputerConfigured:true,sites:[{label:'UNREPORTED'}]});}};
  const report=await smoke({base:'https://bob.example.org',privateKey:priv,person:'fixture',fetcher});assert.equal(report.ok,true);assert.equal(report.configured.authenticatedBrowser,true);assert.doesNotMatch(JSON.stringify(report),/UNREPORTED|fixture/);assert.deepEqual(paths,['/healthz','/readyz','/v1/me','/v1/tools/status']);
});
