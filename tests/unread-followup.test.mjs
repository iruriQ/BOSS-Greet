import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { applyBuildVariant } from '../scripts/build-variant.mjs';
import { harness, fixtureJob } from './helpers.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const headerSource = readFileSync(resolve(root, 'src/userscript-header.js'), 'utf8');
const configSource = readFileSync(resolve(root, 'src/00-config.js'), 'utf8');

function setup(personalProfile = null) {
  const h = harness(['05-runner.js', '06-boss.js', '06-boss-greeting.js'], {}, { personalProfile });
  h.context.getHistoryKey = () => 'followup-history';
  h.context.getPlatformId = () => 'boss';
  h.context.job = {
    ...fixtureJob,
    encryptBossId: 'boss-1',
    brandScaleName: '100-499人',
    recruiterOnline: true,
    raw: { bossOnline: true },
    contact: true,
  };
  h.context.detail = {
    encryptBossId: 'boss-1',
    friendStatus: 1,
    postDescription: '商务支持与数据整理',
    bossInfo: { bossOnline: true, activeTimeDesc: '刚刚活跃' },
    brandComInfo: { scaleName: '100-499人' },
  };
  h.context.adapter = {
    id: 'boss',
    canApply: () => true,
    supportsOnlineFilter: true,
    shouldSkip: (job, detail) => h.context.bossShouldSkip(job, detail),
    fetchDetail: async () => h.context.detail,
  };
  h.run(`
    config = normalizeConfig({});
    waitForBossJobGap = async () => {};
    waitForBossOperation = async () => {};
    sleep = async () => {};
    state.running = true;
    resetRunCounters();
  `);
  return h;
}

test('公开版默认关闭且无私人复联文案；个人版正确注入默认文案、天数与条数护栏', () => {
  const pub = applyBuildVariant(headerSource, configSource, null);
  assert.match(pub.config, /const PERSONAL_UNREAD_FOLLOWUP_TEXT = "";/);
  const hPub = setup();
  const cfgPub = hPub.run('normalizeConfig({})');
  assert.equal(cfgPub.bossUnreadFollowUpEnabled, false);
  assert.equal(cfgPub.bossUnreadFollowUpDays, 3);
  assert.equal(cfgPub.bossUnreadFollowUpMaxPerRun, 5);
  assert.equal(cfgPub.bossUnreadFollowUpText, '');

  const sampleText = '您好，虚构复联测试文案，请问这个岗位还在招吗？';
  const hPersonal = setup({ intro: '虚构简介', profile: '虚构经历', unreadFollowUpText: sampleText });
  const cfgPersonal = hPersonal.run('normalizeConfig({})');
  assert.equal(cfgPersonal.bossUnreadFollowUpEnabled, true);
  assert.equal(cfgPersonal.bossUnreadFollowUpDays, 3);
  assert.equal(cfgPersonal.bossUnreadFollowUpMaxPerRun, 5);
  assert.equal(cfgPersonal.bossUnreadFollowUpText, sampleText);
  // 用户显式关闭或改写文案时尊重保存值，越界数字回退默认值
  const cfgCustom = hPersonal.run('normalizeConfig({bossUnreadFollowUpEnabled:false,bossUnreadFollowUpDays:99,bossUnreadFollowUpMaxPerRun:50,bossUnreadFollowUpText:"自定义复联"})');
  assert.equal(cfgCustom.bossUnreadFollowUpEnabled, false);
  assert.equal(cfgCustom.bossUnreadFollowUpDays, 3);
  assert.equal(cfgCustom.bossUnreadFollowUpMaxPerRun, 5);
  assert.equal(cfgCustom.bossUnreadFollowUpText, '自定义复联');
  // 私人构建拒绝超长或含非法控制字符的复联文案
  assert.throws(() => applyBuildVariant(headerSource, configSource, { intro: 'a', profile: 'b', unreadFollowUpText: 'x'.repeat(501) }), /未读复联文案/);
});

test('聊天记录未读未回核验：仅放行单条未读满3天且0回复；已读、对方回复、不合适、多条本人消息或未满3天全部拦截', () => {
  const h = setup();
  const now = Date.UTC(2026, 11, 9, 8, 0, 0);
  const fourDaysAgo = now - 4 * 24 * 60 * 60 * 1000;
  const twoDaysAgo = now - 2 * 24 * 60 * 60 * 1000;
  const identity = { selfId: '100', bossId: '200', source: 0 };
  const makeMsg = (overrides = {}) => ({
    mid: '9001',
    from: { uid: '100' },
    to: { uid: '200', source: 0 },
    body: { type: 1, text: '您好，之前发过正式打招呼。' },
    status: 1,
    time: fourDaysAgo,
    ...overrides,
  });

  // 1. 符合全部条件：单条未读 status=1 且满 4 天、对方 0 回复
  h.context.caseArgs = { messages: [makeMsg()], identity, opts: { minDays: 3, followUpText: '简短复联', now } };
  let res = h.run('inspectBossUnreadFollowUpEligibility(caseArgs.messages, caseArgs.identity, null, caseArgs.opts)');
  assert.equal(res.ok, true);
  assert.ok(res.ageDays >= 3.9);

  // 2. status=0（BOSS 服务端落库未读）也允许，且忽略平台自动岗位卡片(type=3)
  h.context.caseArgs.messages = [
    { mid: '9000', from: { uid: '100' }, body: { type: 3, text: '' }, status: 1, time: fourDaysAgo },
    makeMsg({ status: 0 }),
  ];
  res = h.run('inspectBossUnreadFollowUpEligibility(caseArgs.messages, caseArgs.identity, null, caseArgs.opts)');
  assert.equal(res.ok, true);

  // 3. 对方已读 status=2 -> 永久跳过
  h.context.caseArgs.messages = [makeMsg({ status: 2 })];
  res = h.run('inspectBossUnreadFollowUpEligibility(caseArgs.messages, caseArgs.identity, null, caseArgs.opts)');
  assert.equal(res.ok, false);
  assert.equal(res.permanent, true);
  assert.match(res.reason, /已读/);

  // 4. 对方发过任何消息（回复/自动回复）-> 永久跳过
  h.context.caseArgs.messages = [
    makeMsg(),
    { mid: '9002', from: { uid: '200' }, to: { uid: '100' }, body: { type: 1, text: '不合适，谢谢' }, status: 1, time: twoDaysAgo },
  ];
  res = h.run('inspectBossUnreadFollowUpEligibility(caseArgs.messages, caseArgs.identity, null, caseArgs.opts)');
  assert.equal(res.ok, false);
  assert.equal(res.permanent, true);
  assert.match(res.reason, /回复|沟通记录/);

  // 5. 系统提示不合适/已停招 -> 永久跳过
  h.context.caseArgs.messages = [
    makeMsg(),
    { mid: '9003', from: { uid: '0' }, body: { type: 7, text: '对方将您标记为不合适' }, status: 1, time: twoDaysAgo },
  ];
  res = h.run('inspectBossUnreadFollowUpEligibility(caseArgs.messages, caseArgs.identity, null, caseArgs.opts)');
  assert.equal(res.ok, false);
  assert.equal(res.permanent, true);
  assert.match(res.reason, /不合适/);

  // 6. 我方已发过 2 条文字消息 -> 永久跳过（绝不发第 3 条）
  h.context.caseArgs.messages = [
    makeMsg(),
    makeMsg({ mid: '9004', body: { type: 1, text: '再跟进一下' }, time: twoDaysAgo }),
  ];
  res = h.run('inspectBossUnreadFollowUpEligibility(caseArgs.messages, caseArgs.identity, null, caseArgs.opts)');
  assert.equal(res.ok, false);
  assert.equal(res.permanent, true);
  assert.match(res.reason, /多条消息/);

  // 7. 未满 3 天（仅 2 天）-> 非永久跳过，并返回 sentAt 供本地缓存
  h.context.caseArgs.messages = [makeMsg({ time: twoDaysAgo })];
  res = h.run('inspectBossUnreadFollowUpEligibility(caseArgs.messages, caseArgs.identity, null, caseArgs.opts)');
  assert.equal(res.ok, false);
  assert.equal(res.permanent, false);
  assert.equal(res.sentAt, twoDaysAgo);
  assert.match(res.reason, /未满 3 天/);

  // 8. 无法确认发送时间且无本地回退时间 -> 保守跳过
  h.context.caseArgs.messages = [makeMsg({ time: null })];
  res = h.run('inspectBossUnreadFollowUpEligibility(caseArgs.messages, caseArgs.identity, null, caseArgs.opts)');
  assert.equal(res.ok, false);
  assert.match(res.reason, /无法确认首次打招呼时间/);

  // 9. DOM 显示已读或存在对方消息 -> 永久跳过
  h.context.caseArgs.messages = [makeMsg()];
  h.context.fakeDoc = {
    querySelector: sel => sel.includes('status-read') ? { textContent: '已读' } : null,
    querySelectorAll: () => [],
  };
  res = h.run('inspectBossUnreadFollowUpEligibility(caseArgs.messages, caseArgs.identity, fakeDoc, caseArgs.opts)');
  assert.equal(res.ok, false);
  assert.equal(res.permanent, true);
  assert.match(res.reason, /已读/);
});

test('扫描链路无缝融合未读复联：离线/未满3天/已复联/已标记不符0请求跳过；达标时走复联通道且不占新开聊额度', async () => {
  const h = setup();
  const fourDaysAgo = Date.now() - 4 * 24 * 60 * 60 * 1000;
  const oneDayAgo = Date.now() - 24 * 60 * 60 * 1000;
  h.run(`
    config.bossUnreadFollowUpEnabled = true;
    config.bossUnreadFollowUpDays = 3;
    config.bossUnreadFollowUpMaxPerRun = 2;
    config.bossUnreadFollowUpText = '您好，简短复联测试文案。';
    config.bossGreetingPreviewOnly = false;
  `);

  // 0 请求本地快筛场景：不在线 / 未满3天 / 已复联 / 此前已核查无需复联 / 名称被排除
  const zeroFetchCases = [
    { name: 'offline', jobPatch: { recruiterOnline: false, raw: { bossOnline: false } }, ledger: null },
    { name: 'too-recent', jobPatch: { encryptBossId: 'boss-recent' }, ledger: { 'boss-recent': { status: 'sent', updatedAt: oneDayAgo } } },
    { name: 'already-followed', jobPatch: { encryptBossId: 'boss-done' }, ledger: { 'boss-done': { status: 'sent', updatedAt: fourDaysAgo, followUpStatus: 'sent' } } },
    { name: 'marked-ineligible', jobPatch: { encryptBossId: 'boss-read' }, ledger: { 'boss-read': { status: 'sent', updatedAt: fourDaysAgo, followUpStatus: 'ineligible', followUpReason: '对方已读打招呼语' } } },
    { name: 'excluded-title', jobPatch: { jobName: '销售经理', encryptBossId: 'boss-title' }, ledger: null, cfg: "config.excludeTitleKeywords=['经理']" },
  ];
  for (const item of zeroFetchCases) {
    let fetches = 0, followUps = 0;
    h.context.adapter.fetchDetail = async () => { fetches++; return h.context.detail; };
    h.context.tryBossUnreadFollowUp = async () => { followUps++; return { ok: true, followedUp: true }; };
    h.context.applyWithAutoRecovery = async () => { throw Error('绝不能调用新开聊流程'); };
    if (item.ledger) h.run(`gmSet(GREETING_LEDGER_KEY, ${JSON.stringify(item.ledger)})`);
    else h.run('gmSet(GREETING_LEDGER_KEY, {})');
    h.run(`config.excludeTitleKeywords=[]; ${item.cfg || ''}; resetRunCounters()`);
    h.context.job = { ...h.context.job, jobName: '商务支持', recruiterOnline: true, raw: { bossOnline: true }, contact: true, ...item.jobPatch };
    await h.run('handleOneJob(job, adapter, null)');
    assert.equal(fetches, 0, `${item.name} must not fetch detail`);
    assert.equal(followUps, 0, `${item.name} must not trigger follow-up`);
    assert.equal(h.run('state.skipped'), 1, item.name);
  }

  // 符合条件：在线 + 超过 3 天未复联 -> 拉取详情核实在线并走 tryBossUnreadFollowUp，绝不调用新开聊，不消耗 dailyCount
  let newApplyCalls = 0, followUpCalls = 0;
  h.context.applyWithAutoRecovery = async () => { newApplyCalls++; return { ok: true }; };
  h.context.tryBossUnreadFollowUp = async () => { followUpCalls++; return { ok: true, followedUp: true, message: '复联成功' }; };
  h.context.adapter.fetchDetail = async () => h.context.detail;
  h.run(`gmSet(GREETING_LEDGER_KEY, ${JSON.stringify({ 'boss-ok': { status: 'sent', updatedAt: fourDaysAgo } })}); resetRunCounters()`);
  h.context.job = { ...fixtureJob, encryptBossId: 'boss-ok', jobName: '商务支持', brandScaleName: '100-499人', recruiterOnline: true, raw: { bossOnline: true }, contact: true };
  await h.run('handleOneJob(job, adapter, null)');
  assert.equal(newApplyCalls, 0);
  assert.equal(followUpCalls, 1);
  assert.equal(h.run('state.followedUp'), 1);
  assert.equal(h.run('state.applied'), 0);
  assert.equal(h.run('loadHistory().dailyCount'), 0);

  // 达到每轮上限后，后续已投岗位 0 请求跳过
  h.run('state.followedUp = 2');
  let cappedFetches = 0;
  h.context.adapter.fetchDetail = async () => { cappedFetches++; return h.context.detail; };
  h.context.job = { ...fixtureJob, encryptJobId: 'j-cap', encryptBossId: 'boss-cap', jobName: '商务支持', brandScaleName: '100-499人', recruiterOnline: true, raw: { bossOnline: true }, contact: true };
  await h.run('handleOneJob(job, adapter, null)');
  assert.equal(cappedFetches, 0);

  // 达到每日安全硬上限（10 条）后，即使新一轮也 0 请求跳过
  h.run('resetRunCounters(); gmSet(FOLLOWUP_DAILY_KEY, { date: getToday(), count: 10 })');
  let dailyCapFetches = 0;
  h.context.adapter.fetchDetail = async () => { dailyCapFetches++; return h.context.detail; };
  h.context.job = { ...fixtureJob, encryptJobId: 'j-daily', encryptBossId: 'boss-daily', jobName: '商务支持', brandScaleName: '100-499人', recruiterOnline: true, raw: { bossOnline: true }, contact: true };
  await h.run('handleOneJob(job, adapter, null)');
  assert.equal(dailyCapFetches, 0);
});

test('详情显示不在线或试运行模式下，绝不触发未读复联', async () => {
  const h = setup();
  let followUps = 0;
  h.context.tryBossUnreadFollowUp = async () => { followUps++; return { ok: true, followedUp: true }; };
  h.run(`
    config.bossUnreadFollowUpEnabled = true;
    config.bossUnreadFollowUpText = '您好，复联文案。';
    config.bossGreetingPreviewOnly = false;
    config.onlyOnlineBoss = false;
    resetRunCounters();
  `);
  // 卡片未知在线，详情显示不在线 -> 即使全局关闭了“只投在线”，复联仍强制拒绝
  h.context.job = { ...fixtureJob, encryptBossId: 'boss-off', brandScaleName: '100-499人', contact: true, raw: {} };
  h.context.detail = { encryptBossId: 'boss-off', friendStatus: 1, postDescription: '商务支持', bossInfo: { bossOnline: false, activeTimeDesc: '刚刚活跃' } };
  await h.run('handleOneJob(job, adapter, null)');
  assert.equal(followUps, 0);
  assert.equal(h.run('state.skipped'), 1);

  // 试运行模式下绝不复联
  h.run('config.bossGreetingPreviewOnly = true; resetRunCounters()');
  h.context.job = { ...fixtureJob, encryptBossId: 'boss-preview', brandScaleName: '100-499人', recruiterOnline: true, raw: { bossOnline: true }, contact: true };
  h.context.detail = { encryptBossId: 'boss-preview', friendStatus: 1, postDescription: '商务支持', bossInfo: { bossOnline: true, activeTimeDesc: '刚刚活跃' } };
  await h.run('handleOneJob(job, adapter, null)');
  assert.equal(followUps, 0);
});

test('sendBossUnreadFollowUpInChat：未读满3天仅发一次并写台账与日计数；发送前突然已读则中止；未满3天缓存时间供下次0请求跳过', async () => {
  function makeChatHarness(historyMessages, { readRightBeforeClick = false } = {}) {
    const h = setup();
    const clicked = [];
    let selfDomMessages = [{
      querySelector: sel => sel === '.text-content' ? { textContent: '首次正式招呼' }
        : sel.includes('status-delivery') ? { textContent: '送达' } : null,
    }];
    let becameRead = false;
    const editor = {
      tagName: 'DIV',
      textContent: '',
      focus() {},
      dispatchEvent() {},
      parentElement: {
        __vue__: {
          conversation$: { value: { encryptBossId: 'boss-live', encryptJobId: fixtureJob.encryptJobId, friendId: '200', friendSource: 0, securityId: fixtureJob.securityId } },
        },
      },
    };
    const sendBtn = {
      disabled: false,
      className: 'btn-send',
      hasAttribute: () => false,
      getAttribute: () => null,
      click() {
        clicked.push(editor.textContent);
        selfDomMessages.push({
          querySelector: sel => sel === '.text-content' ? { textContent: editor.textContent }
            : sel.includes('status-delivery') ? { textContent: '送达' } : null,
        });
      },
    };
    const frameDoc = {
      defaultView: {
        _PAGE: { uid: '100' },
        AbortController,
        Event: class FakeEvent { constructor(type, opts) { this.type = type; Object.assign(this, opts); } },
        fetch: async () => ({
          ok: true,
          json: async () => ({ code: 0, zpData: { messages: historyMessages } }),
        }),
      },
      querySelector(sel) {
        if (sel.includes('chat-input')) return editor;
        if (sel === '.btn-send') return sendBtn;
        if (sel.includes('status-read')) return becameRead ? { textContent: '已读' } : null;
        return null;
      },
      querySelectorAll(sel) {
        if (sel === '.message-item.item-myself') return selfDomMessages;
        if (sel === '.message-item.item-myself .message-status') return becameRead ? [{ textContent: '已读' }] : [{ textContent: '送达' }];
        return [];
      },
    };
    const frames = [];
    h.context.document = {
      cookie: 'bst=test-token',
      createElement: () => {
        const el = { style: {}, contentDocument: frameDoc, remove() { this.removed = true; } };
        frames.push(el);
        return el;
      },
      body: { appendChild() {} },
      querySelectorAll: () => [],
    };
    h.context.job = { ...fixtureJob, encryptBossId: 'boss-live', recruiterOnline: true, raw: { bossOnline: true }, contact: true };
    h.context.detail = { ...h.context.detail, encryptBossId: 'boss-live' };
    h.run(`
      config.bossUnreadFollowUpEnabled = true;
      config.bossUnreadFollowUpDays = 3;
      config.bossUnreadFollowUpMaxPerRun = 5;
      config.bossUnreadFollowUpText = '您好，虚构简短复联。';
      autoRecoveryBlockReason = () => '';
      isElementVisible = () => true;
    `);
    if (readRightBeforeClick) {
      h.context.waitForBossOperation = async (kind) => { if (kind === 'send') becameRead = true; };
    }
    return { h, clicked, frames };
  }

  const now = Date.now();
  const fourDaysAgo = now - 4 * 24 * 60 * 60 * 1000;
  const oneDayAgo = now - 24 * 60 * 60 * 1000;
  const baseMsg = (overrides = {}) => ({
    mid: '8801',
    from: { uid: '100' },
    to: { uid: '200', source: 0 },
    body: { type: 1, text: '首次正式招呼' },
    status: 1,
    time: fourDaysAgo,
    ...overrides,
  });

  // 1. 达标发送成功，点击仅 1 次，写入 followUpStatus='sent' 与每日计数，且关闭 iframe
  const okCase = makeChatHarness([baseMsg()]);
  const okRes = await okCase.h.run('tryBossUnreadFollowUp(job, detail)');
  assert.equal(okRes.ok, true);
  assert.equal(okRes.followedUp, true);
  assert.deepEqual(okCase.clicked, ['您好，虚构简短复联。']);
  assert.equal(okCase.frames[0].removed, true);
  assert.equal(okCase.h.run('loadBossGreetingLedger()["boss-live"].followUpStatus'), 'sent');
  assert.equal(okCase.h.run('loadBossFollowUpDaily().count'), 1);
  // 同一招聘者再次尝试复联直接 0 请求跳过
  assert.equal(okCase.h.run('canAttemptBossUnreadFollowUp(job, {detail}).ok'), false);

  // 2. 发送前最后一刻对方突然已读 -> 中止不点击发送，且标记永久 ineligible
  const raceCase = makeChatHarness([baseMsg()], { readRightBeforeClick: true });
  const raceRes = await raceCase.h.run('tryBossUnreadFollowUp(job, detail)');
  assert.equal(raceRes.ok, false);
  assert.equal(raceRes.skipped, true);
  assert.deepEqual(raceCase.clicked, []);
  assert.equal(raceCase.h.run('loadBossGreetingLedger()["boss-live"].followUpStatus'), 'ineligible');
  assert.equal(raceCase.h.run('loadBossFollowUpDaily().count'), 0);

  // 3. 服务端记录显示仅 1 天前发过 -> 不点击发送，且缓存 firstGreetingAt 让下次 0 请求跳过
  const youngCase = makeChatHarness([baseMsg({ time: oneDayAgo })]);
  const youngRes = await youngCase.h.run('tryBossUnreadFollowUp(job, detail)');
  assert.equal(youngRes.ok, false);
  assert.equal(youngRes.skipped, true);
  assert.deepEqual(youngCase.clicked, []);
  assert.equal(youngCase.h.run('loadBossGreetingLedger()["boss-live"].firstGreetingAt'), oneDayAgo);
  assert.equal(youngCase.h.run('canAttemptBossUnreadFollowUp(job).ok'), false);
});
