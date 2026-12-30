import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { chromium } from 'playwright';
import { createComputerBroker } from '../backend/workbench/computer.mjs';
test('actual Chromium: isolated screenshot, click, fill, blocked network and stale approval', {timeout:45000}, async()=>{
  const launch=async()=>{for(const channel of ['chrome','msedge',undefined])try{return await chromium.launch({headless:true,channel,timeout:6000});}catch{}throw Error('Chromium unavailable');};
  const urls=[];const html=`<html><head><title>Work fixture</title></head><body><button onclick="document.querySelector('h1').innerText='Clicked'; fetch('https://other.example.org/'); fetch('/submit',{method:'POST'})">Do task</button><h1>Ready</h1><input aria-label="Search"><input type="password" aria-label="Password"><a href="/next">Next page</a></body></html>`;
  const broker=createComputerBroker({launch,fetchResource:async(url)=>{urls.push(url);return {status:200,contentType:'text/html',body:Buffer.from(url.endsWith('/next')?'<h1>Next page</h1>':html)};}});
  const owner='["sbra","alice"]',id=randomUUID();
  try{let v=await broker.handle(owner,'computer.open',{id,url:'https://example.org/'});assert.equal(v.title,'Work fixture');assert.ok(v.screenshot.length>1000);const revision=v.revision;await assert.rejects(()=>broker.handle('["sbra","bob"]','computer.observe',{id}));
    const click=v.controls.find(c=>c.label==='Do task').index;v=await broker.handle(owner,'computer.step',{id,revision,action:{kind:'click',control:click},confirmed:true});assert.match(v.text,/Clicked/);assert.ok(urls.every(x=>x.startsWith('https://example.org/')&&!x.endsWith('/submit')));
    await assert.rejects(()=>broker.handle(owner,'computer.step',{id,revision,action:{kind:'click',control:click},confirmed:true}));const search=v.controls.find(c=>c.label==='Search');assert.equal(search.fillable,true);assert.equal(v.controls.find(c=>c.label==='Password').fillable,false);v=await broker.handle(owner,'computer.step',{id,revision:v.revision,action:{kind:'fill',control:search.index,text:'public query'},confirmed:true});const next=v.controls.find(c=>c.label==='Next page');v=await broker.handle(owner,'computer.step',{id,revision:v.revision,action:{kind:'click',control:next.index},confirmed:true});assert.match(v.text,/Next page/);await broker.handle(owner,'computer.close',{id});await assert.rejects(()=>broker.handle(owner,'computer.observe',{id}));
  }finally{await broker.close();}
});

