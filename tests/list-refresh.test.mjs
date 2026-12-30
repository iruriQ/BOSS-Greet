import test from 'node:test';
import assert from 'node:assert/strict';
import {harness,fixtureJob} from './helpers.mjs';

function setup({values=new Map(),tabValues=new Map(),now=1900000000000}={}) {
 const clock={now},calls=[],reloads=[],timers=[];
 class ClockDate extends Date { static now(){return clock.now} }
 const h=harness(['05-runner.js','06-boss.js','06-boss-pagination.js','09-bootstrap.js'],{
  Date:ClockDate,location:{hostname:'www.zhipin.com',pathname:'/web/geek/jobs',href:'https://www.zhipin.com/web/geek/jobs?query=商务支持',reload(){reloads.push(clock.now)}},
  document:{readyState:'loading',addEventListener(){},querySelector(){return null}},
  GM_getValue:(key,fallback)=>values.get(key)??fallback,
  GM_setValue:(key,value)=>values.set(key,structuredClone(value)),
 });
 h.context.window.sessionStorage={getItem:key=>tabValues.get(key)||null,setItem:(key,value)=>tabValues.set(key,value)};
 h.context.window.setTimeout=callback=>{timers.push(callback);return timers.length};
 h.context.jobs=[{...fixtureJob,jobName:'商务支持'}];
 h.context.sleep=async ms=>{clock.now+=ms};
 h.context.adapter={id:'boss',label:'测试BOSS',isListPage:()=>true,ensureLogin:()=>({ok:true}),getCards:()=>h.context.jobs,
  buildJob:card=>card,canApply:()=>true,fetchDetail:async()=>({}),apply:async job=>{calls.push(job.encryptJobId);return {ok:true}},
  nextPage:async()=>{h.run('state.paginationExhausted=true;state.paginationRetryable=false;state.paginationStopReason="列表已读完"');return false}};
 h.run(`function getPlatformId(){return 'boss'};function getHistoryKey(){return 'refresh-history'};
  function getAdapter(){return adapter};function getDailyLimit(){return 150};notify=()=>{};sleepHumanDelay=async()=>{};
  config=normalizeConfig({...config,bossPersonalizedGreeting:false,bossGreetingMode:'fixed',maxApplyCount:5,
  bossListRefreshEnabled:true,bossListRefreshMinutes:5,bossListRefreshMax:2,autoRecoveryEnabled:false});`);
 return {...h,values,tabValues,clock,calls,reloads,timers};
}

test('刷新配置默认关闭；间隔与次数只接受范围内整数，旧值不造成高频无限刷新',()=>{
 const h=setup();
 assert.equal(h.run('normalizeConfig({}).bossListRefreshEnabled'),false);
 for(const [key,min,max,def] of [['bossListRefreshMinutes',5,60,10],['bossListRefreshMax',1,10,3]]){
  for(const value of [min,max,String(min)]){h.context.value=value;assert.equal(h.run(`normalizeConfig({${key}:value}).${key}`),Number(value))}
  for(const value of [0,-1,max+1,1.5,'',null,'bad',Infinity]){h.context.value=value;assert.equal(h.run(`normalizeConfig({${key}:value}).${key}`),def)}
 }
});

test('刷新遵守间隔，跨页重载保留名额和稳定岗位ID，追踪参数变化不重复处理，达到次数停止',async()=>{
 const first=setup();await first.run('startApply()');
 assert.deepEqual(first.calls,['job-a']);assert.equal(first.reloads.length,1);
 assert.equal(first.clock.now,1900000000000+5*60000);
 let saved=first.run('gmGet(RESUME_KEY,null)');assert.equal(saved.phase,'boss-list-refresh');
 assert.equal(saved.submitted,1);assert.equal(saved.roundLimit,5);assert.equal(saved.bossListRefresh.count,1);
 assert.deepEqual(saved.bossSeenJobIds,['job:job-a']);
 const second=setup({values:first.values,tabValues:first.tabValues,now:first.clock.now});
 second.context.jobs=[{...fixtureJob,lid:'changed',securityId:'rotated'}, {...fixtureJob,encryptJobId:'new-job'}];
 second.context.tasks=[];
 second.run('const originalStart=startApply;startApply=options=>{const task=originalStart(options);tasks.push(task);return task}');
 assert.equal(second.run('resumePendingRun()'),true);assert.equal(second.timers.length,1);
 await second.timers[0]();
 await second.context.tasks[0];
 assert.deepEqual(second.calls,['new-job']);assert.equal(second.reloads.length,1);
 saved=second.run('gmGet(RESUME_KEY,null)');assert.equal(saved.bossListRefresh.count,2);assert.equal(saved.submitted,2);
 const third=setup({values:second.values,tabValues:second.tabValues,now:second.clock.now});
 third.context.jobs=[{...fixtureJob,encryptJobId:'new-job',lid:'another'},{...fixtureJob,encryptJobId:'last-job'}];
 await third.run('startApply({resume:takeResumeState()})');
 assert.deepEqual(third.calls,['last-job']);assert.equal(third.reloads.length,0);
 assert.equal(third.run('state.submitted'),3);assert.match(third.run('state.current'),/达到刷新上限/);
 assert.equal(third.run('gmGet(RESUME_KEY,null)'),null);
});

test('刷新到期只在当前批结束执行，不会在投递中重载，也不重置已用数量',async()=>{
 const h=setup();h.context.jobs.push({...fixtureJob,encryptJobId:'second'});
 h.context.adapter.apply=async job=>{assert.equal(h.reloads.length,0);h.clock.now+=6*60000;h.calls.push(job.encryptJobId);return {ok:true}};
 await h.run('startApply()');
 assert.deepEqual(h.calls,['job-a','second']);assert.equal(h.reloads.length,1);
 assert.equal(h.run('gmGet(RESUME_KEY,null).submitted'),2);
});

test('手动停止倒计时、改变搜索、每日额度用完或出现验证时均不刷新',async()=>{
 for(const kind of ['stop','scope','daily','block']){
  const h=setup();h.context.sleep=async ms=>{h.clock.now+=ms;
   if(kind==='stop')h.run('stopApply()');
   if(kind==='scope')h.context.location.href+='&query=BD';
   if(kind==='daily')h.run('saveHistory({date:getToday(),dailyCount:150,appliedKeys:[]})');
   if(kind==='block')h.run('assertBossPlatformReady=()=>{throw stopForBossPlatform("请完成验证")}');
  };
  if(kind==='block')await assert.rejects(h.run('startApply()'),/验证/);else await h.run('startApply()');
  assert.equal(h.reloads.length,0,kind);assert.equal(h.run('gmGet(RESUME_KEY,null)'),null,kind);
 }
});

test('本轮或每日上限优先于刷新，超时不明列表也不刷新绕过加载错误',async()=>{
 for(const kind of ['round','daily','unknown']){
  const h=setup();
  if(kind==='round')h.run('config.maxApplyCount=1');
  if(kind==='daily')h.run('saveHistory({date:getToday(),dailyCount:150,appliedKeys:[]})');
  if(kind==='unknown')h.context.adapter.nextPage=async()=>{h.run('state.paginationRetryable=true');return false};
  await h.run('startApply()');assert.equal(h.reloads.length,0,kind);
  assert.equal(h.clock.now,1900000000000,kind);
 }
});

test('同批重复ID只处理一次；刷新关闭时不等待、不重载，非BOSS不受影响',async()=>{
 const h=setup();h.context.jobs.push({...fixtureJob,lid:'rotated',securityId:'different'});
 h.run('config.bossListRefreshEnabled=false');await h.run('startApply()');
 assert.equal(h.calls.length,1);assert.equal(h.reloads.length,0);assert.equal(h.clock.now,1900000000000);
 const other=setup();other.context.adapter.id='other';await other.run('startApply()');assert.equal(other.reloads.length,0);
});

test('刷新快照只允许原标签页和原搜索恢复；不消耗其他标签页的快照',async()=>{
 const original=setup();await original.run('startApply()');
 const other=setup({values:original.values,now:original.clock.now});
 assert.equal(other.run('takeResumeState()'),null);assert.equal(original.values.get(original.run('RESUME_KEY')).phase,'boss-list-refresh');
 const changed=setup({values:original.values,tabValues:original.tabValues,now:original.clock.now});
 changed.run('config.includeTitleKeywords=["商务运营"]');
 assert.equal(changed.run('takeResumeState()'),null);assert.equal(changed.timers.length,0);
});

test('刷新后缺少AI密钥时保留刷新预算并暂停，补密钥后才恢复，手动停止仍可取消',async()=>{
 const original=setup();await original.run('startApply()');
 const next=setup({values:original.values,tabValues:original.tabValues,now:original.clock.now});
 next.run('needsGreetingKey=()=>true');
 assert.equal(next.run('resumePendingRun()'),true);assert.equal(next.timers.length,0);
 assert.equal(next.run('state.pendingResume.bossListRefresh.count'),1);
 assert.match(next.run('state.current'),/等待 AI 密钥/);
 next.run('globalThis.continued=null;startApply=async options=>{continued=options.resume};greetingAPIKey="synthetic";resumeAfterGreetingKey()');
 assert.equal(next.run('continued.bossListRefresh.count'),1);
 next.run('stopApply()');assert.equal(next.run('gmGet(RESUME_KEY,null)'),null);
 assert.equal(next.reloads.length,0);
});

test('意向岗位页（如商务专员）定时刷新时原地点击该意向标签，不整页reload，也不跳回推荐职位',async()=>{
 const h=setup();
 h.context.location.pathname='/web/geek/job-recommend';
 h.context.location.href='https://www.zhipin.com/web/geek/job-recommend';
 let tabClicks=0;
 const visibleNode=(props)=>({
  ...props,
  getClientRects:()=>[{}],
  getBoundingClientRect:()=>({width:80,height:30}),
  getAttribute:(k)=>k==='aria-selected'?(props.selected?'true':'false'):null,
  contains:()=>false,
 });
 const recommendTab=visibleNode({textContent:'推荐职位',className:'expect-item',selected:false,click(){throw Error('绝不应点击推荐职位')}});
 const intentTab=visibleNode({textContent:'商务专员',className:'expect-item active',selected:true,click(){
  tabClicks++;
  h.context.jobs=[{...fixtureJob,jobName:'商务专员'},{...fixtureJob,encryptJobId:`fresh-${tabClicks}`,jobName:`新商务专员${tabClicks}`}];
 }});
 h.context.document.querySelectorAll=selector=>selector.includes('expect-item')?[recommendTab,intentTab]:[];
 h.context.jobs=[{...fixtureJob,jobName:'商务专员'}];
 await h.run('startApply()');
 assert.equal(h.reloads.length,0,'意向标签页不得触发整页 location.reload()');
 assert.equal(tabClicks,2,'按设定最多原地点击商务专员标签刷新2次');
 assert.deepEqual(h.calls,['job-a','fresh-1','fresh-2']);
 assert.match(h.run('state.current'),/达到刷新上限/);
});

test('搜索页存在原生搜索按钮时，定时刷新原地点击搜索按钮，不重载整个BOSS网页',async()=>{
 const h=setup();
 let searchClicks=0;
 const searchInput={value:'商务支持',getClientRects:()=>[{}],getBoundingClientRect:()=>({width:200,height:32}),contains:()=>false};
 const searchBtn={textContent:'搜索',className:'btn-search',hasAttribute:()=>false,getAttribute:()=>null,
  getClientRects:()=>[{}],getBoundingClientRect:()=>({width:60,height:32}),contains:()=>false,
  click(){searchClicks++;h.context.jobs=[{...fixtureJob,jobName:'商务支持'},{...fixtureJob,encryptJobId:`search-new-${searchClicks}`,jobName:'新商务支持'}];}};
 h.context.document.querySelectorAll=selector=>{
  if(selector.includes('ipt-search'))return [searchInput];
  if(selector.includes('btn-search'))return [searchBtn];
  return [];
 };
 await h.run('startApply()');
 assert.equal(h.reloads.length,0,'有原生搜索按钮时原地刷新，不整页reload');
 assert.equal(searchClicks,2);
 assert.deepEqual(h.calls,['job-a','search-new-1','search-new-2']);
});

test('推荐/意向页缺少可原地刷新的意向标签时拒绝整页reload，避免跳回推荐职位',async()=>{
 const h=setup();
 h.context.location.pathname='/web/geek/job-recommend';
 h.context.location.href='https://www.zhipin.com/web/geek/job-recommend';
 h.context.document.querySelectorAll=()=>[];
 await h.run('startApply()');
 assert.equal(h.reloads.length,0);
 assert.match(h.run('state.current'),/避免整页刷新跳转回默认推荐职位/);
});

test('prepareBossLatestOrder在已选中商务专员意向页时不会误点同级「最新职位」标签切走意向',async()=>{
 const h=setup();
 h.context.location.pathname='/web/geek/job-recommend';
 h.context.location.href='https://www.zhipin.com/web/geek/job-recommend';
 let latestClicks=0;
 const bar={contains:(node)=>node===latestTab||node===intentTab};
 const intentTab={textContent:'商务专员',className:'expect-item active',parentElement:bar,
  getClientRects:()=>[{}],getBoundingClientRect:()=>({width:80,height:30}),
  getAttribute:(k)=>k==='aria-selected'?'true':null,contains:()=>false};
 const latestTab={textContent:'最新职位',className:'tab-item',tagName:'A',parentElement:bar,
  getClientRects:()=>[{}],getBoundingClientRect:()=>({width:80,height:30}),
  getAttribute:()=>null,contains:()=>false,click(){latestClicks++;}};
 h.context.document.querySelectorAll=selector=>{
  if(selector.includes('expect-item'))return [intentTab];
  if(selector.includes('button'))return [latestTab];
  return [];
 };
 const switched=await h.run('prepareBossLatestOrder()');
 assert.equal(switched,false);
 assert.equal(latestClicks,0);
});
