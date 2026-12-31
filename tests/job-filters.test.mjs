import test from 'node:test';
import assert from 'node:assert/strict';
import { harness, fixtureJob } from './helpers.mjs';
function setup() {
  const h = harness(['05-runner.js', '06-boss.js']);
  h.context.job = { ...fixtureJob, brandScaleName: '100-499人', recruiterOnline: true };
  h.context.detail = { postDescription: '商务支持，项目协调，不接受电话销售方向。', activeTimeDesc: '今天活跃' };
  h.context.adapter = { id: 'boss', canApply: () => true, supportsOnlineFilter: true,
    shouldSkip: (job, detail) => h.context.bossShouldSkip(job, detail) };
  h.run('function getHistoryKey(){return "filter-history"}; config=normalizeConfig({})');
  return h;
}
test('旧分隔文本迁移为独立数组，数组中的词不再按标点拆分，保存后不丢失', () => {
  const h = setup();
  const old = h.run('normalizeConfig({includeDescriptionKeywords:"商务；项目、运营,合同\\nExcel"}).includeDescriptionKeywords');
  assert.deepEqual(Array.from(old), ['商务','项目','运营','合同','Excel']);
  h.run(`saveConfig({...config,includeDescriptionKeywords:['C, C++','合同 管理','', '合同 管理'],excludeDescriptionKeywords:'["电话销售"]'},true)`);
  assert.deepEqual(Array.from(h.run('loadConfig().includeDescriptionKeywords')), ['C, C++','合同 管理']);
  assert.deepEqual(Array.from(h.run('loadConfig().excludeDescriptionKeywords')), ['电话销售']);
});
test('包含词是或的关系，包含优先；没有包含词时排除词才能拦截', () => {
  const h = setup();
  h.run(`config.includeDescriptionKeywords=['完全没有的词','商务'];config.excludeDescriptionKeywords=['电话销售']`);
  assert.equal(h.run('applyFilters(job,detail,adapter).ok'), true);
  h.run(`config.includeDescriptionKeywords=['软件开发']`);
  assert.equal(h.run('applyFilters(job,detail,adapter).ok'), false);
  h.run(`config.includeDescriptionKeywords=[]`);
  assert.match(h.run('applyFilters(job,detail,adapter).reason'), /排除关键词/);
  h.run(`config.excludeDescriptionKeywords=[]`);
  assert.equal(h.run('applyFilters(job,detail,adapter).ok'), true);
});
test('岗位名称排除词独立保存，多词为或，命中时详情包含词不能放行',()=>{
  const h=setup();
  assert.deepEqual(Array.from(h.run('normalizeConfig({}).excludeTitleKeywords')),[]);
  h.run(`saveConfig({...config,excludeTitleKeywords:['销售','实习','销售',''],includeDescriptionKeywords:['商务']},true);job.jobName='商务销售代表'`);
  assert.deepEqual(Array.from(h.run('loadConfig().excludeTitleKeywords')),['销售','实习']);
  assert.match(h.run('applyFilters(job,detail,adapter).reason'),/岗位名称.*「销售」/);
  h.run(`job.jobName='商务销售助理';config.excludeTitleProtectSupport=false`);
  assert.match(h.run('applyFilters(job,detail,adapter).reason'),/岗位名称.*「销售」/);
  h.run(`job.jobName='商务实习生';config.excludeTitleProtectSupport=true`);assert.match(h.run('applyFilters(job,detail,adapter).reason'),/「实习」/);
  h.run(`config.excludeTitleKeywords=[]`);assert.equal(h.run('applyFilters(job,detail,adapter).ok'),true);
});
test('岗位名称必须包含词独立保存，支持任一命中，留空沿用旧设置',()=>{
  const h=setup();
  assert.deepEqual(Array.from(h.run('normalizeConfig({}).includeTitleKeywords')),[]);
  h.run(`saveConfig({...config,includeTitleKeywords:['项目助理','商务','商务',''],excludeTitleKeywords:['销售']},true)`);
  assert.deepEqual(Array.from(h.run('loadConfig().includeTitleKeywords')),['项目助理','商务']);
  assert.equal(h.run('applyFilters(job,detail,adapter).ok'),true);
  h.run(`job.jobName='项目助理'`);assert.equal(h.run('applyFilters(job,detail,adapter).ok'),true);
  h.run(`job.jobName='行政助理'`);assert.match(h.run('applyFilters(job,detail,adapter).reason'),/岗位名称不包含/);
  h.run(`config.includeTitleKeywords=[]`);assert.equal(h.run('applyFilters(job,detail,adapter).ok'),true);
  h.run(`config.includeTitleKeywords=['商务'];job.jobName='商务销售'`);
  assert.match(h.run('applyFilters(job,detail,adapter).reason'),/排除关键词「销售」/);
});
test('名称必须包含只检查标题，不被公司详情标签或详情包含词放行，符号按字面匹配',()=>{
  const h=setup();h.run(`config.includeTitleKeywords=['HR','C++'];job.jobName='hr招聘助理'`);
  assert.equal(h.run('applyFilters(job,detail,adapter).ok'),true);
  h.run(`job.jobName='C++工程师'`);assert.equal(h.run('applyFilters(job,detail,adapter).ok'),true);
  h.run(`job.jobName='C语言开发';job.brandName='HR公司';job.jobLabels=['C++'];job.filterText='HR';detail.postDescription='HR与C++合同支持';config.includeDescriptionKeywords=['合同']`);
  assert.match(h.run('applyFilters(job,detail,adapter).reason'),/岗位名称不包含/);
  h.run(`job.jobName=''`);assert.match(h.run('applyFilters(job,detail,adapter).reason'),/无法读取岗位名称/);
});
test('三种打招呼模式先检查名称包含条件，不符时不读详情、不生成或投递、不占名额',async()=>{
  for(const mode of ['fixed','ai','platform']){
    const h=setup();let reads=0,applies=0;
    h.context.adapter.fetchDetail=async()=>{reads++;throw Error('不应读取详情')};
    h.context.applyWithAutoRecovery=async()=>{applies++;throw Error('不应投递')};
    h.context.mode=mode;
    h.run(`config.bossGreetingMode=mode==='fixed'?'fixed':'ai';config.bossPersonalizedGreeting=mode!=='platform';config.includeTitleKeywords=['项目'];config.includeDescriptionKeywords=['商务'];state.running=true`);
    await h.run('handleOneJob(job,adapter,null)');
    assert.equal(reads,0);assert.equal(applies,0);assert.equal(h.calls.length,0);
    assert.deepEqual(Array.from(h.run('[state.scanned,state.skipped,state.matched,state.submitted,state.applied]')),[1,1,0,0,0]);
  }
});
test('名称排除只读取标题，不因详情、公司名、标签含排除词而误判',()=>{
  const h=setup();h.run(`config.excludeTitleKeywords=['销售'];job.jobName='商务助理';job.brandName='销售示例公司';job.jobLabels=['销售'];job.filterText='销售';detail.postDescription='销售部门商务支持'`);
  assert.equal(h.run('applyFilters(job,detail,adapter).ok'),true);
});
test('名称匹配不区分英文大小写并按文字包含匹配，不把符号当正则；无法读取名称时明确跳过',()=>{
  const h=setup();h.run(`config.excludeTitleKeywords=['HR','C++'];job.jobName='hr招聘助理'`);
  assert.match(h.run('applyFilters(job,detail,adapter).reason'),/「HR」/);
  h.run(`job.jobName='C++开发工程师'`);assert.match(h.run('applyFilters(job,detail,adapter).reason'),/「C\+\+」/);
  h.run(`job.jobName='C语言开发工程师'`);assert.equal(h.run('applyFilters(job,detail,adapter).ok'),true);
  h.run(`job.jobName=''`);assert.match(h.run('applyFilters(job,detail,adapter).reason'),/无法读取岗位名称/);
});
test('固定、AI及BOSS默认三种模式均在读取详情或调用投递前跳过排除标题，不占投递数量',async()=>{
  for(const mode of ['fixed','ai','platform']){
    const h=setup(),reads=[],applies=[];h.context.mode=mode;
    h.context.adapter.fetchDetail=async()=>{reads.push(true);throw Error('不应读取详情')};
    h.context.applyWithAutoRecovery=async()=>{applies.push(true);throw Error('不应生成话术或开聊')};
    h.run(`config.bossGreetingMode=mode==='fixed'?'fixed':'ai';config.bossPersonalizedGreeting=mode!=='platform';config.excludeTitleKeywords=['销售'];job.jobName='商务销售';state.running=true`);
    await h.run('handleOneJob(job,adapter,null)');
    assert.equal(reads.length,0);assert.equal(applies.length,0);assert.equal(h.calls.length,0);
    assert.deepEqual(Array.from(h.run('[state.scanned,state.skipped,state.matched,state.submitted,state.applied]')),[1,1,0,0,0]);
  }
});
test('关键词启用时完整详情读取失败不能用列表摘要误判通过', async () => {
  const h = setup();
  h.run(`config.excludeDescriptionKeywords=['电话销售'];adapter.fetchDetail=async()=>{throw Error('超时')}`);
  assert.match(h.run('applyFilters(job,null,adapter).reason'), /无法读取完整岗位详情/);
  assert.equal(await h.run('safeFetchJobDetail(job,adapter)'), null);
  // A nested full JD is accepted after the complete detail response is merged.
  h.context.detail = { jobInfo: { postDescription: '项目协调' } };
  assert.equal(h.run('applyFilters(job,detail,adapter).ok'), true);
});
test('仅选中规模可以通过；不限、未知和格式变体有明确结果，包含词不能绕过规模筛选', () => {
  const h = setup();
  h.run(`config.bossCompanySizes=['100-499人','500-999人'];config.includeDescriptionKeywords=['商务']`);
  assert.equal(h.run('applyFilters(job,detail,adapter).ok'), true);
  h.run(`job.brandScaleName='20-99人'`);
  assert.match(h.run('applyFilters(job,detail,adapter).reason'), /不在选中范围/);
  h.run(`job.brandScaleName=''`);
  assert.match(h.run('applyFilters(job,detail,adapter).reason'), /无法确认公司规模/);
  h.context.detail.brandComInfo = { scaleName: '100—499人' };
  assert.equal(h.run('applyFilters(job,detail,adapter).ok'), true);
  h.run(`config.bossCompanySizes=[]`);
  assert.equal(h.run('applyFilters(job,null,adapter).ok'), false, 'missing JD still blocks keywords');
  h.run(`config.includeDescriptionKeywords=[]`);
  assert.equal(h.run('applyFilters(job,null,adapter).ok'), true);
  for (const [source, expected] of [['少于20人','0-20人'],['10000人以上','10000人以上'],['20人以下','0-20人'],['100-499人','100-499人'],['未知','']]) {
    h.context.scale = source;
    assert.equal(h.run('getBossCompanySize({brandScaleName:scale},null)'), expected);
  }
});
test('招聘方活跃度筛选保留，包含词不能绕过活跃度或在线条件', () => {
  const h = setup();
  h.run(`config.includeDescriptionKeywords=['商务'];detail.activeTimeDesc='30天前活跃'`);
  assert.match(h.run('applyFilters(job,detail,adapter).reason'), /活跃度/);
  h.run(`detail.activeTimeDesc='今天活跃';config.onlyOnlineBoss=true;job.recruiterOnline=false`);
  assert.match(h.run('applyFilters(job,detail,adapter).reason'), /在线/);
});
test('完整详情补取覆盖固定话术的关键词场景，不调用 AI', async () => {
  const h = setup(); const requests = [];
  h.run(`config.bossGreetingMode='fixed';config.excludeDescriptionKeywords=['电话销售']`);
  h.context.fetch = async url => { requests.push(url); return { ok:true, text:async()=>JSON.stringify({ code:0, zpData: requests.length === 1 ? {jobCard:{activeTimeDesc:'今日活跃'}} : {jobInfo:{postDescription:'电话销售岗位'}} }) }; };
  const detail = await h.run('fetchBossJobDetail(job)');
  assert.equal(requests.length, 2);
  assert.match(requests[1], /job\/detail.json/);
  h.context.detail = detail;
  assert.equal(h.run('applyFilters(job,detail,adapter).ok'), false);
});
test('在线判断优先使用详情中的 bossInfo，区分不在线和未知，近期活跃不能代替在线',()=>{
  const h=setup();h.run('config.onlyOnlineBoss=true;job.recruiterOnline=false');
  h.context.detail={bossInfo:{bossOnline:true,activeTimeDesc:'刚刚活跃'}};
  assert.equal(h.run('applyFilters(job,detail,adapter).ok'),true);
  h.context.detail={bossInfo:{bossOnline:false,activeTimeDesc:'刚刚活跃'}};
  assert.match(h.run('applyFilters(job,detail,adapter).reason'),/当前不在线/);
  h.context.detail={bossInfo:{activeTimeDesc:'刚刚活跃'}};
  assert.match(h.run('applyFilters(job,detail,adapter).reason'),/未提供可确认/);
  h.run("job.raw={bossOnline:'1'}");assert.equal(h.run('applyFilters(job,detail,adapter).ok'),true);
  h.run("job.raw={bossOnline:'0'}");assert.match(h.run('applyFilters(job,detail,adapter).reason'),/当前不在线/);
  h.context.detail={bossInfo:{bossOnline:true,activeTimeDesc:'30天前活跃'}};
  assert.match(h.run('applyFilters(job,detail,adapter).reason'),/活跃度/);
});
test('按已确认发布时间新到旧排序，同日稳定，不使用刷新时间/活跃时间/岗位编号', () => {
  const h = setup();
  h.context.jobs = [
    { id:'old', raw:{publishTime:'2025-01-01T00:00:00Z'} },
    { id:'unknown', raw:{refreshTime:Date.now(), activeTimeDesc:'刚刚', jobId:'9999999999999'} },
    { id:'new', raw:{jobInfo:{publishTime:'2025-03-01T00:00:00Z'}} },
    { id:'same', raw:{publishTime:'2025-03-01T00:00:00Z'} },
    { id:'future', raw:{publishTime:'2099-01-01T00:00:00Z'} },
  ];
  assert.deepEqual(Array.from(h.run('orderBossJobsByPublication(jobs).map(job=>job.id)')), ['new','same','old','unknown','future']);
  assert.equal(h.run('getBossPublishedAt({publishTime:1735689600})'), Date.parse('2025-01-01T00:00:00Z'));
});
test('卡片上已可判定的已沟通、猎头、今日已投、明确不在线、规模不符和已处理招聘者均在读取详情前跳过', async () => {
  const cases = [
    { name: 'contact', patch: { contact: true }, cfg: '' },
    { name: 'headhunter', patch: { isHeadhunter: true }, cfg: 'config.skipHeadhunter=true' },
    { name: 'offline', patch: { bossOnline: false, recruiterOnline: false }, cfg: 'config.onlyOnlineBoss=true' },
    { name: 'scale', patch: { brandScaleName: '20-99人' }, cfg: "config.bossCompanySizes=['100-499人']" },
    { name: 'distance', patch: { raw: { gps: { longitude: 121.9, latitude: 31.2 } } }, cfg: "config.bossDistanceEnabled=true;config.bossMaxDistanceKm=5;config.bossHomeLocation={longitude:121.4,latitude:31.2,coordinateSystem:'gcj02',name:'起点'}" },
  ];
  for (const item of cases) {
    const h = setup();
    let reads = 0;
    h.context.adapter.fetchDetail = async () => { reads++; throw Error('不应读取详情'); };
    h.context.job = { ...h.context.job, ...item.patch };
    h.run(`${item.cfg};state.running=true`);
    await h.run('handleOneJob(job,adapter,null)');
    assert.equal(reads, 0, item.name);
    assert.equal(h.run('state.skipped'), 1, item.name);
  }
  const hHistory = setup(); let histReads = 0;
  hHistory.context.adapter.fetchDetail = async () => { histReads++; throw Error('不应读取详情'); };
  hHistory.run('recordApplied(job);state.running=true');
  await hHistory.run('handleOneJob(job,adapter,null)');
  assert.equal(histReads, 0);
  // 卡片未标明规模或在线状态时，仍需拉取详情确认，不误杀
  const hUnknown = setup(); let unknownReads = 0;
  hUnknown.context.job = { ...fixtureJob, brandScaleName: '', recruiterOnline: false };
  hUnknown.context.adapter.fetchDetail = async () => { unknownReads++; return { postDescription: '商务支持', brandComInfo: { scaleName: '100-499人' }, bossInfo: { bossOnline: true, activeTimeDesc: '今日活跃' } }; };
  hUnknown.context.applyWithAutoRecovery = async () => ({ ok: true });
  hUnknown.run("config.bossCompanySizes=['100-499人'];config.onlyOnlineBoss=true;state.running=true");
  await hUnknown.run('handleOneJob(job,adapter,null)');
  assert.equal(unknownReads, 1);
  assert.equal(hUnknown.run('state.applied'), 1);
});
test('名称防误杀保护默认开启：放行销售助理/支持/运营及BD支持，仍拦截纯销售、BD、经理、英语、实习、电销，关闭后恢复严格拦截', () => {
  const h = setup();
  assert.equal(h.run('normalizeConfig({}).excludeTitleProtectSupport'), true);
  assert.equal(h.run('normalizeConfig({excludeTitleProtectSupport:false}).excludeTitleProtectSupport'), false);
  h.run(`config.excludeTitleKeywords=['销售','BD','拓展','经理','实习','英语','电销']`);
  for (const allowed of ['销售助理', '销售支持', '销售运营专员', '销售内勤', '销售文员', 'BD助理', 'BD支持专员', '商务拓展助理']) {
    h.context.job.jobName = allowed;
    assert.equal(h.run('applyFilters(job,detail,adapter).ok'), true, `should protect ${allowed}`);
  }
  for (const [blocked, kw] of [
    ['大客户销售', '销售'],
    ['销售代表', '销售'],
    ['高级BD', 'BD'],
    ['渠道拓展专员', '拓展'],
    ['销售支持经理', '经理'],
    ['销售运营实习生', '实习'],
    ['销售助理（英语）', '英语'],
    ['电话销售助理', '销售'],
    ['电销助理', '电销'],
  ]) {
    if (blocked === '电话销售助理') {
      h.run(`config.excludeTitleKeywords=['销售','电话销售','BD','拓展','经理','实习','英语','电销']`);
      h.context.job.jobName = blocked;
      assert.match(h.run('applyFilters(job,detail,adapter).reason'), /「电话销售」/, `should block ${blocked}`);
      h.run(`config.excludeTitleKeywords=['销售','BD','拓展','经理','实习','英语','电销']`);
      continue;
    }
    h.context.job.jobName = blocked;
    assert.match(h.run('applyFilters(job,detail,adapter).reason'), new RegExp(`「${kw}」`), `should block ${blocked}`);
  }
  // 显式排除“销售助理”时仍必须拦截
  h.run(`config.excludeTitleKeywords=['销售助理'];job.jobName='销售助理'`);
  assert.match(h.run('applyFilters(job,detail,adapter).reason'), /「销售助理」/);
  // 关闭保护开关后恢复严格字面拦截
  h.run(`config.excludeTitleKeywords=['销售'];config.excludeTitleProtectSupport=false;job.jobName='销售支持'`);
  assert.match(h.run('applyFilters(job,detail,adapter).reason'), /「销售」/);
});
test('详情智能语境防误杀：忽略否定与协作表述及英文词中误匹配，正面要求与无责底薪+高提成仍拦截，关闭后恢复严格字面匹配', () => {
  const h = setup();
  assert.equal(h.run('normalizeConfig({}).excludeDescriptionSmartContext'), true);
  assert.equal(h.run('normalizeConfig({excludeDescriptionSmartContext:false}).excludeDescriptionSmartContext'), false);
  h.run(`config.excludeDescriptionKeywords=['电销','电话销售','bd','销售','口语','提成','洽谈','宴请']`);
  h.context.job.jobName = '销售支持专员';
  for (const allowedJd of [
    '岗位职责：纯商务支持，非电销，无销售指标，无需英语口语，无提成纯底薪。',
    '负责合同归档与数据分析，配合BD团队及协助销售部门推进项目，不涉及外出洽谈或客户宴请。',
    '招聘BD支持专员，为BD团队提供数据与资料支持，不要求口语能力，不含电话销售。',
    '协助数据运营，熟悉Lambda函数和Subdomain基础概念，不需要做电销。',
  ]) {
    h.context.detail = { postDescription: allowedJd, activeTimeDesc: '今天活跃' };
    assert.equal(h.run('applyFilters(job,detail,adapter).ok'), true, `should allow: ${allowedJd}`);
  }
  for (const [blockedJd, kw] of [
    ['岗位职责：负责电话销售与客户开发。', '电话销售'],
    ['无责底薪+高提成，上不封顶。', '提成'],
    ['无责底薪加高提成，多劳多得。', '提成'],
    ['不需要出差，但需要英语口语流利对接海外客户。', '口语'],
    ['非电销岗，主要负责独立客户洽谈与签约。', '洽谈'],
    ['配合BD团队整理资料；后期需独立负责BD客户开拓。', 'bd'],
    ['负责客户关系维护，协助领导参加商务宴请。', '宴请'],
    ['无经验可教电话销售，包教包会。', '电话销售'],
  ]) {
    h.context.detail = { postDescription: blockedJd, activeTimeDesc: '今天活跃' };
    const result = h.run('applyFilters(job,detail,adapter)');
    assert.equal(result.ok, false, `should block: ${blockedJd}`);
    assert.match(result.reason, new RegExp(`「${kw}」`, 'i'), `should report ${kw} for: ${blockedJd}`);
  }
  // 关闭智能语境后恢复严格字面拦截
  h.run(`config.excludeDescriptionSmartContext=false`);
  h.context.detail = { postDescription: '纯商务支持，非电销，配合BD团队完成数据整理。', activeTimeDesc: '今天活跃' };
  assert.equal(h.run('applyFilters(job,detail,adapter).ok'), false);
});
test('跳过原因按类别累计统计并随断点快照保存与恢复', async () => {
  const h = setup();
  h.run(`config.excludeTitleKeywords=['经理'];config.excludeDescriptionKeywords=['电销'];config.bossCompanySizes=['100-499人'];state.running=true;resetRunCounters()`);
  h.context.adapter.fetchDetail = async job => job.detail || { postDescription: '商务支持', activeTimeDesc: '今天活跃' };
  const sampleJobs = [
    { ...fixtureJob, encryptJobId: 'j1', contact: true, brandScaleName: '100-499人' },
    { ...fixtureJob, encryptJobId: 'j2', jobName: '销售经理', brandScaleName: '100-499人' },
    { ...fixtureJob, encryptJobId: 'j3', jobName: '商务专员', brandScaleName: '100-499人', detail: { postDescription: '纯电销岗位', activeTimeDesc: '今天活跃' } },
    { ...fixtureJob, encryptJobId: 'j4', jobName: '商务专员', isHeadhunter: true, brandScaleName: '100-499人' },
    { ...fixtureJob, encryptJobId: 'j5', jobName: '商务专员', brandScaleName: '20-99人' },
  ];
  for (const item of sampleJobs) {
    h.context.job = item;
    await h.run('handleOneJob(job,adapter,null)');
  }
  const reasons = Object.fromEntries(Object.entries(h.run('state.skipReasons')));
  assert.deepEqual(reasons, {
    '已投过/老HR': 1,
    '标题排除': 1,
    '详情排除': 1,
    '猎头': 1,
    '规模/在线/活跃': 1,
  });
  assert.equal(h.run('state.skipped'), 5);
  const snap = h.run('function getPlatformId(){return "boss"}; createRunSnapshot()');
  assert.deepEqual(Object.fromEntries(Object.entries(snap.skipReasons)), reasons);
});
test('支持岗保护同步豁免「总经理助理/经理助理/主管助理」，不放行真正的经理/主管岗', () => {
  const h = setup();
  h.run(`config.excludeTitleKeywords=['经理','主管'];config.excludeTitleProtectSupport=true`);
  for (const allowed of ['总经理助理', '总经理助理（AIGC）', '经理助理', '主管助理', '总经理商务助理']) {
    h.context.job = { ...fixtureJob, jobName: allowed, brandScaleName: '100-499人', recruiterOnline: true };
    assert.equal(h.run('applyFilters(job,detail,adapter).ok'), true, `should allow: ${allowed}`);
  }
  for (const blocked of ['商务经理', '销售主管', '商务专员/主管', '区域经理']) {
    h.context.job = { ...fixtureJob, jobName: blocked, brandScaleName: '100-499人', recruiterOnline: true };
    assert.equal(h.run('applyFilters(job,detail,adapter).ok'), false, `should block: ${blocked}`);
  }
  h.run(`config.excludeTitleProtectSupport=false`);
  h.context.job = { ...fixtureJob, jobName: '总经理助理', brandScaleName: '100-499人', recruiterOnline: true };
  assert.equal(h.run('applyFilters(job,detail,adapter).ok'), false);
});
test('详情排除词「保险」智能忽略五险一金/商业保险等福利语境，仍拦截真实保险销售岗', () => {
  const h = setup();
  h.run(`config.excludeDescriptionKeywords=['保险'];config.excludeDescriptionSmartContext=true`);
  for (const okJd of [
    '入职缴纳五险一金，另提供商业保险与年度体检。',
    '福利完善：足额社会保险、补充医疗保险齐全。',
    '团队氛围好，购买团体意外保险，周末双休。',
  ]) {
    h.context.detail = { postDescription: okJd, activeTimeDesc: '今天活跃' };
    assert.equal(h.run('applyFilters(job,detail,adapter).ok'), true, `should allow welfare JD: ${okJd}`);
  }
  for (const badJd of [
    '负责保险产品销售与客户保单续期跟进。',
    '中国人寿保险代理业务推广，高额佣金。',
  ]) {
    h.context.detail = { postDescription: badJd, activeTimeDesc: '今天活跃' };
    assert.equal(h.run('applyFilters(job,detail,adapter).ok'), false, `should block insurance sales JD: ${badJd}`);
  }
});
test('标题英文排除词按词边界匹配，避免 pr/bd 误杀 Project/Product/CBD 等正常岗位', () => {
  const h = setup();
  h.run(`config.excludeTitleKeywords=['pr','bd','HR'];config.excludeTitleProtectSupport=true`);
  for (const allowed of ['Project专员', 'Product运营', 'Enterprise商务支持', '陆家嘴CBD商务专员', 'Pro客户专员']) {
    h.context.job = { ...fixtureJob, jobName: allowed, brandScaleName: '100-499人', recruiterOnline: true };
    assert.equal(h.run('applyFilters(job,detail,adapter).ok'), true, `should allow: ${allowed}`);
  }
  for (const [blocked, kw] of [
    ['PR专员', 'pr'],
    ['公关PR', 'pr'],
    ['商务BD', 'bd'],
    ['大客户BD专员', 'bd'],
    ['hr招聘专员', 'HR'],
  ]) {
    h.context.job = { ...fixtureJob, jobName: blocked, brandScaleName: '100-499人', recruiterOnline: true };
    const result = h.run('applyFilters(job,detail,adapter)');
    assert.equal(result.ok, false, `should block: ${blocked}`);
    assert.match(result.reason, new RegExp(`「${kw}」`, 'i'));
  }
});
