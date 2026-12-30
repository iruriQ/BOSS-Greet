import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import puppeteer from 'puppeteer-core';

// Isolated fixture only: real browser reload + GM/session storage, zero live account.
const browser=await puppeteer.launch({executablePath:process.env.CHROME_PATH||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',headless:true});
const source=(await readFile(new URL('../boss-auto-apply.user.js',import.meta.url),'utf8'))
 .replace('"use strict";',`"use strict";
 waitForBossOperation=async()=>{};waitForBossJobGap=async()=>{};
 sleep=async ms=>{localStorage.setItem('test-now',String(Date.now()+ms))};
 window.__refresh={state:()=>state,config:()=>config,history:()=>loadHistory()};`);
try{
 const page=await browser.newPage(),errors=[],requests=[];let visits=0;
 page.on('pageerror',e=>errors.push(e.message));await page.setViewport({width:1280,height:1000});
 await page.setRequestInterception(true);
 page.on('request',request=>{
  const url=new URL(request.url());requests.push(url.pathname);
  if(url.pathname==='/web/geek/jobs'){
   const stage=visits++;
   return request.respond({status:200,contentType:'text/html',body:`<!doctype html><meta charset="utf-8"><link rel="icon" href="data:,"><div id="list"></div><script>
    document.cookie='bst=synthetic-test-token;path=/';
    const jobs=Array.from({length:${Math.min(stage+1,3)}},(_,i)=>({jobName:'商务支持'+i,brandName:'虚构公司',encryptBossId:'boss-'+i,encryptJobId:'job-'+i,securityId:'token-'+i+'-${stage}',lid:'track-'+i+'-${stage}'}));
    const view={jobList:jobs,hasMore:false,pageVo:{page:1},loading:false};
    for(const data of jobs){const card=document.createElement('div');card.className='job-card-wrapper';card.textContent=data.jobName;card.__vue__={data,$parent:view};document.querySelector('#list').append(card)}
    </script>`});
  }
  if(url.pathname==='/wapi/zpgeek/job/card.json')return request.respond({status:200,contentType:'application/json',body:JSON.stringify({code:0,zpData:{jobCard:{postDescription:'商务支持与资料整理',activeTimeDesc:'今日活跃'}}})});
  return request.respond({status:404,body:'blocked'});
 });
 await page.evaluateOnNewDocument(()=>{
  const fixed='您好，我有商务支持经验，期待进一步沟通。';
  const defaults={bossPersonalizedGreeting:true,bossGreetingMode:'fixed',bossFixedGreeting:fixed,bossFixedGreetingConfirmed:true,bossFixedGreetingConfirmedText:fixed,
   bossGreetingPreviewOnly:true,maxApplyCount:3,bossListRefreshEnabled:true,bossListRefreshMinutes:5,bossListRefreshMax:2,includeTitleKeywords:['商务支持','商务运营'],excludeTitleKeywords:['BD'],autoRecoveryEnabled:false};
  window.GM_getValue=(key,fallback)=>JSON.parse(localStorage.getItem('gm:'+key)||'null')??(key.endsWith(':config')?defaults:fallback);
  window.GM_setValue=(key,value)=>localStorage.setItem('gm:'+key,JSON.stringify(value));
  window.GM_notification=()=>{};
  window.GM_xmlhttpRequest=options=>{if(options.url.includes('releases.json')){options.onerror();return}throw Error('禁止模型调用')};
  if(!localStorage.getItem('test-now'))localStorage.setItem('test-now',String(Date.now()));
  Date.now=()=>Number(localStorage.getItem('test-now'));
 });
 await page.evaluateOnNewDocument(source);
 await page.goto('https://www.zhipin.com/web/geek/jobs?query=商务支持');
 await page.waitForSelector('[data-action="start"]');
 // Settings are editable and persist without changing posting mode or filters.
 await page.$eval('[data-action="start"]',e=>e.click());
 await page.waitForFunction(()=>window.__refresh?.state().previewed===3&&!window.__refresh.state().running,{timeout:20000}).catch(async error=>{console.log(await page.evaluate(()=>({current:window.__refresh?.state().current,logs:window.__refresh?.state().logs,refresh:window.__refresh?.state().bossListRefresh})));throw error});
 const result=await page.evaluate(()=>({refresh:window.__refresh.state().bossListRefresh,scanned:window.__refresh.state().scanned,
  previewed:window.__refresh.state().previewed,submitted:window.__refresh.state().submitted,current:window.__refresh.state().current,
  daily:window.__refresh.history().dailyCount,seen:[...window.__refresh.state().bossSeenJobIds]}));
 assert.equal(visits,3);assert.equal(result.refresh.count,2);assert.equal(result.scanned,3);assert.equal(result.previewed,3);
 assert.equal(result.submitted,0);assert.equal(result.daily,0);assert.equal(result.seen.length,3);assert.match(result.current,/达到设定数量 3/);
 assert.equal(requests.filter(path=>path.endsWith('/card.json')).length,3);
 assert.ok(!requests.some(path=>/friend\/add|chat\//.test(path)));assert.deepEqual(errors,[]);
 assert.equal(await page.$eval('[name="bossListRefreshMinutes"]',e=>e.value),'5');
 assert.equal(await page.$eval('[name="bossListRefreshMax"]',e=>e.value),'2');
 assert.equal(await page.$eval('[name="bossListRefreshEnabled"]',e=>e.checked),true);
 console.log('打包浏览器验证通过：真实整页刷新两次后自动续跑；刷新预算、本轮名额及稳定ID跨页保留；变动追踪参数的旧岗位零重复详情；达到预览上限停止；零开聊、零发送、零AI调用。');
}finally{await browser.close()}
