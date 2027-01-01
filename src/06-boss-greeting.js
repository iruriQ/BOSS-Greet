// 使用 BOSS 原生聊天页的输入框发送，避免依赖未核实的“自定义招呼语保存”接口。
// 当前网页的路由参数为 id（encryptBossId）；编辑器 conversation$ 提供当前招聘者和岗位身份。
function bossGreetingRecipientKey(job) {
  return normalizeText(job.encryptBossId);
}

function loadBossGreetingLedger() {
  const saved = gmGet(GREETING_LEDGER_KEY, {});
  return saved && typeof saved === "object" && !Array.isArray(saved) ? saved : {};
}

function recordBossGreeting(job, status, extra = {}) {
  const ledger = loadBossGreetingLedger();
  ledger[bossGreetingRecipientKey(job)] = {
    ...ledger[bossGreetingRecipientKey(job)], ...extra,
    jobId: job.encryptJobId, jobName: job.jobName, status, updatedAt: Date.now(),
  };
  gmSet(GREETING_LEDGER_KEY, ledger);
}

function getBossEditor(doc) {
  return doc.querySelector('#chat-input[contenteditable="true"], .chat-input[contenteditable="true"], textarea.chat-input');
}

function getBossEditorConversation(doc) {
  let node = getBossEditor(doc);
  for (let depth = 0; node && depth < 14; depth += 1, node = node.parentElement) {
    const view = node.__vue__;
    if (!view) continue;
    for (const data of [view.conversation$, view.$data?.conversation$, view.conversation]) {
      const value = data?.value || data;
      if (value && typeof value === "object" && value.encryptBossId) return value;
    }
  }
  return null;
}

function isBossGreetingConversation(doc, job) {
  const current = getBossEditorConversation(doc);
  return Boolean(current && String(current.encryptBossId) === String(job.encryptBossId) &&
    String(current.encryptJobId || current.jobId || "") === String(job.encryptJobId));
}

function findConfirmedBossGreeting(doc, text) {
  for (const node of doc.querySelectorAll(".message-item.item-myself")) {
    let view = node.__vue__;
    for (let depth = 0; view && depth < 3; depth += 1, view = view.$parent) {
      const message = view.message || view.$props?.message;
      // 当前站点：0 为本地待发送，1 为服务器投递确认，2 为已读，4 为发送失败。
      if (message?.isSelf && [1, 2].includes(Number(message.status)) &&
        normalizeText(message.text) === normalizeText(text)) return true;
    }
    // BOSS 当前 MessageStatus 将服务器状态 1/2 分别渲染为
    // status-delivery/status-read。部分列表节点没有挂载 message Vue 属性，
    // 此时核对同一条本人消息的完整正文及平台回执，不能只凭气泡出现算成功。
    const content = node.querySelector?.(".text-content");
    const confirmed = node.querySelector?.(".message-status.status-delivery, .message-status.status-read");
    const pendingOrFailed = node.querySelector?.(".message-status.status-loading, .message-status.status-error");
    if (content && confirmed && !pendingOrFailed &&
        normalizeText(content.textContent) === normalizeText(text)) return true;
  }
  return false;
}

function bossGreetingChatURL(job) {
  const params = new URLSearchParams({ id: job.encryptBossId, jobId: job.encryptJobId, securityId: job.securityId || "", lid: job.lid || "", source: "0" });
  return `/web/geek/chat?${params.toString()}`;
}

function isInformationalBossQuotaReminder(contact) {
  const message = normalizeText(contact?.message || "");
  const remaining = parseRemainingQuota(message);
  return contact?.ok === true && contact.softSuccess === true && !contact.limited &&
    Number.isInteger(remaining) && remaining > 0 && remaining === contact.remainingQuota &&
    /今天已与\s*\d+\s*位\s*BOSS\s*沟通/i.test(message) &&
    /(?:还剩|剩余)\s*\d+\s*次\s*沟通机会/.test(message) && !isHardLimitMessage(message);
}

const BOSS_QUOTA_CONFIRM_TEXT = /^(?:好|好的|确定|确认|继续|继续沟通|继续开聊|确认沟通|我知道了|知道了)$/;
const BOSS_QUOTA_FORBIDDEN_TEXT = /购买|升级|会员|VIP|充值|付费|取消|放弃|验证|安全|登录/i;
const BOSS_QUOTA_ALLOWED_REMIND_TYPES = new Set([1, 2, 3, 4, 5, 524288]);
const BOSS_QUOTA_BUTTON_URL_KEYS = ["webUrl", "url", "actionUrl", "jumpUrl", "confirmUrl", "href", "link"];

function pickBossQuotaButtonRawUrl(btn) {
  if (!btn || typeof btn !== "object") return "";
  for (const key of BOSS_QUOTA_BUTTON_URL_KEYS) {
    if (typeof btn[key] === "string" && btn[key].trim()) return btn[key].trim();
  }
  return "";
}

function parseSafeBossQuotaConfirmUrl(rawUrl, job) {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) return null;
  let url;
  try { url = new URL(rawUrl, "https://www.zhipin.com"); }
  catch { return null; }
  if (url.origin !== "https://www.zhipin.com" || url.username || url.password || url.hash ||
      url.pathname !== "/wapi/zpgeek/friend/add.json" ||
      url.searchParams.getAll("jobId").length !== 1 || url.searchParams.get("jobId") !== String(job.encryptJobId) ||
      url.searchParams.getAll("securityId").length !== 1 || url.searchParams.get("securityId") !== String(job.securityId)) {
    return null;
  }
  return url;
}

function summarizeBossQuotaDialog(dialog) {
  const buttons = Array.isArray(dialog?.buttonList)
    ? dialog.buttonList.slice(0, 4).map(btn => {
        const hasUrl = Boolean(pickBossQuotaButtonRawUrl(btn));
        const keys = btn && typeof btn === "object" ? Object.keys(btn).slice(0, 6).join(",") : "";
        return `${normalizeText(btn?.text) || "(无文案)"}${hasUrl ? "[有链接]" : "[无链接]"}${keys ? `(${keys})` : ""}`;
      })
    : [];
  return `remindType=${dialog?.remindType ?? "无"}，按钮=${buttons.length ? buttons.join("/") : "无"}`;
}

function findBossNativeStartChatControl(job) {
  if (typeof document.querySelectorAll !== "function") return null;
  const view = typeof getBossJobDetailView === "function" ? getBossJobDetailView(job) : null;
  const currentId = view?.currentJob?.encryptJobId || view?.jobDetail?.jobInfo?.encryptId || view?.jobDetail?.jobInfo?.encryptJobId || "";
  const detailMatchesJob = !view || !currentId || String(currentId) === String(job.encryptJobId);
  const scopes = [];
  if (detailMatchesJob) {
    for (const sel of [".job-detail-box", ".job-detail-section", ".job-detail-header", ".job-detail-op", ".job-detail-area", ".job-banner"]) {
      for (const node of document.querySelectorAll(sel)) {
        if (!cachedPanel?.contains(node) && isElementVisible(node)) scopes.push(node);
      }
    }
  }
  if (job?.card && typeof job.card.querySelectorAll === "function") scopes.push(job.card);
  const btnSelectors = "a.op-btn-chat, button.op-btn-chat, .btn-startchat, .start-chat-btn, .job-detail-op a, .job-detail-op button, a[class*='chat'], button[class*='chat']";
  for (const scope of scopes) {
    for (const btn of scope.querySelectorAll(btnSelectors)) {
      if (cachedPanel?.contains(btn) || !isElementVisible(btn) || isDisabled(btn)) continue;
      const text = normalizeText(btn.textContent);
      if (/^(?:立即沟通|继续沟通)$/.test(text)) return { button: btn, label: text };
    }
  }
  return null;
}

function findBossVisibleQuotaModal() {
  if (typeof document.querySelectorAll !== "function") return null;
  const selectors = ".dialog-wrap, .boss-dialog, .ui-dialog, .dialog-container, .greet-boss-dialog, [role='dialog']";
  for (const modal of document.querySelectorAll(selectors)) {
    if (cachedPanel?.contains(modal) || !isElementVisible(modal)) continue;
    const text = normalizeText(modal.innerText || modal.textContent || "");
    if (!/今天已与\s*\d+\s*位\s*BOSS\s*沟通/i.test(text) || !/(?:还剩|剩余)\s*\d+\s*次\s*沟通机会/.test(text)) continue;
    if (isHardLimitMessage(text)) return { blocked: true, text };
    const buttons = [...modal.querySelectorAll("button, a, span.btn, div.btn, [role='button']")]
      .filter(node => !cachedPanel?.contains(node) && isElementVisible(node) && !isDisabled(node))
      .filter(node => {
        const label = normalizeText(node.textContent);
        return label && BOSS_QUOTA_CONFIRM_TEXT.test(label) && !BOSS_QUOTA_FORBIDDEN_TEXT.test(label);
      });
    const unique = buttons.filter(node => !buttons.some(other => other !== node && other.contains(node)));
    if (unique.length === 1) return { modal, confirmButton: unique[0], text };
  }
  return null;
}

async function confirmBossQuotaReminderViaNativeModal(job, dialog) {
  const control = findBossNativeStartChatControl(job);
  if (!control) {
    throw new Error(`额度提醒无继续链接且页面未找到当前岗位的原生沟通按钮（${summarizeBossQuotaDialog(dialog)}），未自动确认`);
  }
  if (control.label === "继续沟通") return;
  if (state.stopping) throw new Error("任务已停止，未确认额度提醒");
  await waitForBossOperation("send");
  recordBossGreeting(job, "confirming-quota", { sendAttempted: false });
  const popups = typeof installPopupWatch === "function" ? installPopupWatch() : null;
  try {
    control.button.click();
    let clickedModal = false;
    for (let poll = 0; poll < 16; poll++) {
      assertBossPlatformReady();
      if (state.stopping) throw new Error("任务已停止，未确认额度提醒");
      const found = findBossVisibleQuotaModal();
      if (found?.blocked) throw stopForBossPlatform(`BOSS 额度弹窗出现限制提示：${found.text.slice(0, 120)}`);
      if (found?.confirmButton) {
        // 模拟真人阅读弹窗后点击「好」
        await sleep(randomBetween(1800, 3500));
        assertBossPlatformReady();
        if (state.stopping) throw new Error("任务已停止，未点击额度确认按钮");
        found.confirmButton.click();
        clickedModal = true;
        break;
      }
      const latest = findBossNativeStartChatControl(job);
      if (latest?.label === "继续沟通") { clickedModal = true; break; }
      await sleep(500);
    }
    if (!clickedModal) {
      throw new Error(`已触发原生沟通按钮但未检测到可核实的剩余额度弹窗（${summarizeBossQuotaDialog(dialog)}），未继续发送`);
    }
    for (let poll = 0; poll < 12; poll++) {
      assertBossPlatformReady();
      if (state.stopping) break;
      const latest = findBossNativeStartChatControl(job);
      if (latest?.label === "继续沟通" && !findBossVisibleQuotaModal()) break;
      await sleep(500);
    }
  } finally {
    if (typeof markBossContactFinished === "function") markBossContactFinished();
    popups?.closeAll?.();
    popups?.restore?.();
  }
}

// BOSS 网页额度提醒：优先使用平台返回、属于本岗位的同源 friend/add 确认按钮；
// 若为无链接纯前端提醒弹窗（如 remindType=524288 仅含「好」按钮），则通过页面原生
// 沟通按钮与官方提醒弹窗完成一次拟人确认，随后仍在聊天页只读核验会话。
async function confirmBossQuotaReminder(job, contact) {
  if (!isInformationalBossQuotaReminder(contact)) throw new Error("不是可继续的剩余额度提醒");
  const dialog = getChatRemindDialog(contact.raw);
  const buttons = dialog?.buttonList;
  const remindType = dialog?.remindType;
  const remindTypeOk = remindType === undefined || remindType === null ||
    (Number.isInteger(Number(remindType)) && BOSS_QUOTA_ALLOWED_REMIND_TYPES.has(Number(remindType)));
  if (!remindTypeOk || !Array.isArray(buttons) || !buttons.length || buttons.length > 4) {
    throw new Error(`额度提醒的确认按钮无法核实（${summarizeBossQuotaDialog(dialog)}），未自动确认`);
  }
  const textMatched = buttons.filter(btn => {
    const label = normalizeText(btn?.text);
    return label && BOSS_QUOTA_CONFIRM_TEXT.test(label) && !BOSS_QUOTA_FORBIDDEN_TEXT.test(label);
  });
  if (!textMatched.length) {
    throw new Error(`额度提醒的确认按钮无法核实（${summarizeBossQuotaDialog(dialog)}），未自动确认`);
  }
  const hasAnyButtonUrl = textMatched.some(btn => Boolean(pickBossQuotaButtonRawUrl(btn)));
  if (!hasAnyButtonUrl) {
    await confirmBossQuotaReminderViaNativeModal(job, dialog);
    return;
  }
  const validCandidates = textMatched
    .map(btn => ({ btn, url: parseSafeBossQuotaConfirmUrl(pickBossQuotaButtonRawUrl(btn), job) }))
    .filter(item => item.url);
  if (validCandidates.length !== 1) {
    throw new Error(`额度提醒的继续地址与当前岗位不符或无法唯一核实（${summarizeBossQuotaDialog(dialog)}），未自动确认`);
  }
  const url = validCandidates[0].url;
  if (state.stopping) throw new Error("任务已停止，未确认额度提醒");
  await waitForBossOperation("send");
  recordBossGreeting(job, "confirming-quota", { sendAttempted: false });
  let response;
  try {
    response = await fetch(url.pathname + url.search, {
      method: "POST", credentials: "include", headers: buildBossHeaders(),
    });
  } finally {
    if (typeof markBossContactFinished === "function") markBossContactFinished();
  }
  const data = await parseResponse(response);
  assertBossPlatformReady();
  if (!response.ok || data?.code !== 0) {
    throw new Error(`额度提醒确认未成功：${extractBossMessage(data) || `HTTP ${response.status}`}；不重复确认`);
  }
}

function bossHistoryMessageDelivered(message, identity, text) {
  if (!identity?.selfId || !identity?.bossId || !message || message.newSubmit === true ||
      !/^\d+$/.test(String(message.mid || "")) || Number(message.mid) <= 0 ||
      String(message.from?.uid) !== identity.selfId || String(message.to?.uid) !== identity.bossId ||
      Number(message.to?.source || 0) !== identity.source || Number(message.body?.type) !== 1 ||
      normalizeText(message.body?.text) !== normalizeText(text)) return false;
  // BOSS 原生历史记录转换：已存服务端消息 !newSubmit 且本人 status=0，
  // 按 DELIVERED=1 展示；只在真实 historyMsg 响应中应用，不用于本地气泡。
  return [0, 1, 2].includes(Number(message.status));
}

async function readBossGreetingHistory(doc, job) {
  if (!isBossGreetingConversation(doc, job)) throw new Error("聊天身份未确认，未读取历史");
  const current = getBossEditorConversation(doc);
  const selfId = String(doc.defaultView?._PAGE?.uid || "");
  const bossId = String(current.friendId || current.uid || "");
  const source = Number(current.friendSource || 0);
  if (!/^\d+$/.test(selfId) || !/^\d+$/.test(bossId) || selfId === bossId || !Number.isInteger(source) || source < 0) {
    throw new Error("缺少收发双方身份，不能用聊天记录确认投递");
  }
  await waitForBossOperation("read", { root: doc });
  const params = new URLSearchParams({ bossId: job.encryptBossId, groupId: "", maxMsgId: "0", c: "20", page: "1",
    src: String(source), securityId: current.securityId || job.securityId || "", gid: "" });
  const controller = new doc.defaultView.AbortController();
  const timer = window.setTimeout(() => controller.abort(), 6000);
  try {
    const response = await doc.defaultView.fetch(`/wapi/zpchat/geek/historyMsg?${params}`, {
      method: "GET", credentials: "include", headers: buildBossHeaders(), signal: controller.signal,
    });
    if (!response.ok) throw new Error(`服务端记录请求返回 HTTP ${response.status}`);
    const data = await response.json();
    if (data?.code !== 0 || !Array.isArray(data?.zpData?.messages)) throw new Error("服务端记录不可用或格式未确认");
    if (!isBossGreetingConversation(doc, job)) throw new Error("核查时聊天身份发生变化");
    return { messages: data.zpData.messages, identity: { selfId, bossId, source } };
  } finally { window.clearTimeout(timer); }
}

async function auditLatestBossGreeting() {
  if (state.running || state.previewing) return;
  const pending = Object.entries(loadBossGreetingLedger()).filter(([, value]) => value?.status === "unconfirmed")
    .sort((a, b) => b[1].updatedAt - a[1].updatedAt)[0];
  if (!pending) { log("success", "没有待核查的未确认发送记录"); return; }
  const [bossId, record] = pending;
  const job = { encryptBossId: bossId, encryptJobId: record.jobId, jobName: record.jobName };
  state.previewing = true;
  state.current = "只读核查最近一次未确认发送";
  renderPanel();
  const frame = document.createElement("iframe");
  frame.title = "只读核查发送记录";
  frame.style.cssText = "position:fixed;left:-12000px;top:0;width:1100px;height:800px;border:0;";
  frame.src = bossGreetingChatURL(job);
  document.body.appendChild(frame);
  try {
    let doc;
    const waitStartedAt = Date.now();
    for (let attempt = 0; attempt < 40; attempt++) {
      doc = frame.contentDocument;
      if (doc && isBossGreetingConversation(doc, job)) break;
      if (attempt > 0 && Date.now() - waitStartedAt >= 20000) break;
      await sleep(500);
    }
    const result = await readBossGreetingHistory(doc, job);
    if (record.expectedText && result.messages.some((message) => bossHistoryMessageDelivered(message, result.identity, record.expectedText))) {
      if (loadBossGreetingLedger()[bossId]?.updatedAt === record.updatedAt) recordBossGreeting(job, "sent", { confirmationSource: "server-history" });
      log("success", `服务端确认【${record.jobName}】话术已投递，未再次发送`);
    } else {
      const ownDelivered = result.messages.filter((message) => bossHistoryMessageDelivered(message, result.identity, message.body?.text || "")).length;
      log("warn", `已读取【${record.jobName}】服务端记录：最近20条中有${ownDelivered}条本人已投递文字。${record.expectedText ? "未找到完整一致的话术，保留未确认记录" : "旧版未保存完整待核查话术，保留原记录；请结合聊天页核查"}。本次未发送消息。`);
    }
  } catch (error) { log("warn", `只读核查未完成：${error.message || error}；未重发`); }
  finally {
    frame.remove(); state.previewing = false; state.current = "核查结束，未发送新消息"; renderPanel();
  }
}

function bossGreetingNotSentError(reason) {
  const error = new Error(`发送前状态未就绪：${reason}，未点击发送`);
  error.code = "BOSS_GREETING_NOT_SENT";
  return error;
}

async function prepareBossGreetingInput(doc, job, text) {
  const expected = normalizeText(text);
  let insertions = 0, lastInputPoll = -6, stable = 0, reason = "输入框未就绪";
  for (let poll = 0; poll <= 20; poll++) {
    if (state.stopping || !isBossGreetingConversation(doc, job)) throw new Error("发送前会话已变化或任务已停止");
    const blocked = autoRecoveryBlockReason(doc) || autoRecoveryBlockReason();
    if (blocked) throw new Error(`${blocked}，未点击发送`);
    const editor = getBossEditor(doc);
    const current = normalizeText(editor?.value || editor?.textContent);
    if (current && current !== expected) throw new Error("输入框出现其他内容，保留原文并暂停，请人工核查");
    if (editor && !current && insertions < 3 && poll - lastInputPoll >= 6) {
      const win = doc.defaultView;
      editor.focus();
      if (editor.tagName === "TEXTAREA") {
        Object.getOwnPropertyDescriptor(win.HTMLTextAreaElement.prototype, "value").set.call(editor, text);
      } else { editor.textContent = text; }
      const InputEventClass = win.InputEvent || win.Event;
      editor.dispatchEvent(new InputEventClass("input", { bubbles: true, inputType: "insertText", data: text }));
      insertions++;
      lastInputPoll = poll;
    }
    const button = doc.querySelector(".btn-send");
    const inputMatches = editor && normalizeText(editor.value || editor.textContent) === expected;
    reason = !editor ? "输入框未就绪" : !inputMatches ? "完整话术尚未保留在输入框" : !button ? "未找到发送按钮" : "发送按钮仍不可用";
    if (inputMatches && button && !isDisabled(button)) {
      // 连续两次确认，等待前端渲染稳定；期间只填写空输入框，不点击发送。
      if (++stable >= 2) return { editor, button };
    } else { stable = 0; }
    if (poll < 20) await sleep(500);
  }
  throw bossGreetingNotSentError(`已等待10秒，${reason}；尝试填写${insertions}次`);
}

async function sendBossGreetingInChat(job, text, review, { confirmQuotaReminder = false, onConversationConfirmed, settings = config } = {}) {
  assertBossGreetingAuthorized(text, review, settings);
  await waitForBossOperation("read");
  const frame = document.createElement("iframe");
  frame.title = "岗位招呼语发送";
  frame.src = bossGreetingChatURL(job);
  frame.style.cssText = "position:fixed;left:-12000px;top:0;width:1100px;height:800px;border:0;";
  document.body.appendChild(frame);
  let sendAttempted = false;
  try {
    let doc = null;
    const waitStartedAt = Date.now();
    for (let attempt = 0; attempt < 60; attempt += 1) {
      if (state.stopping) throw new Error("已停止，未发送岗位招呼语");
      try { doc = frame.contentDocument; } catch { doc = null; }
      if (doc && autoRecoveryBlockReason(doc)) throw stopForBossPlatform(autoRecoveryBlockReason(doc));
      if (doc && isBossGreetingConversation(doc, job) && getBossEditor(doc)) break;
      if (attempt > 0 && Date.now() - waitStartedAt >= 30000) break;
      await sleep(500);
    }
    if (!doc || !isBossGreetingConversation(doc, job)) throw new Error("无法核实聊天窗口的招聘者及岗位身份，请在聊天页人工处理");
    if (confirmQuotaReminder) {
      // 额度提示本身不是开聊成功回执；复用同一聊天页只读核验，不再次调用开聊接口。
      const blocked = autoRecoveryBlockReason(doc) || autoRecoveryBlockReason();
      if (blocked) throw new Error(blocked);
      try { await readBossGreetingHistory(doc, job); }
      catch (error) { throw new Error(`额度提醒后的会话核验未完成：${error.message || error}`); }
      if (state.stopping || !isBossGreetingConversation(doc, job)) throw new Error("额度提醒核验后任务停止或会话变化，未发送");
      onConversationConfirmed?.();
    }
    if (findConfirmedBossGreeting(doc, text)) return { confirmed: true, existing: true };
    assertNoOtherBossGreeting(doc);
    const editor = getBossEditor(doc);
    const draft = normalizeText(editor.value || editor.textContent);
    if (draft) throw new Error("聊天框已有草稿，保留原文并停止发送");
    const ready = await prepareBossGreetingInput(doc, job, text);
    await waitForBossOperation("send", { root: doc, settings });
    assertNoOtherBossGreeting(doc);
    const button = doc.querySelector(".btn-send");
    const finalEditor = getBossEditor(doc);
    if (state.stopping || !isBossGreetingConversation(doc, job)) throw new Error("发送前会话已变化或任务已停止");
    if (button !== ready.button || finalEditor !== ready.editor || !button || isDisabled(button) ||
        normalizeText(finalEditor?.value || finalEditor?.textContent) !== normalizeText(text)) {
      throw bossGreetingNotSentError("最终检查时输入框或按钮发生变化");
    }
    recordBossGreeting(job, "sending", { expectedText: text, sendAttempted: true });
    assertBossGreetingAuthorized(text, review, settings);
    sendAttempted = true; // 调用点击前标记；即使 click 抛错也按结果不明处理，绝不自动补发。
    button.click(); // 唯一一次发送动作；超时不再点击，也不切换通道补发。
    for (let attempt = 0; attempt < 90; attempt += 1) {
      const blocked = autoRecoveryBlockReason(doc) || autoRecoveryBlockReason();
      if (blocked) throw stopForBossPlatform(blocked);
      if (!isBossGreetingConversation(doc, job)) throw new Error("发送后会话身份发生变化，无法确认结果");
      if (findConfirmedBossGreeting(doc, text)) return { confirmed: true };
      if (attempt === 30) {
        try {
          const history = await readBossGreetingHistory(doc, job);
          if (history.messages.some((message) => bossHistoryMessageDelivered(message, history.identity, text))) {
            return { confirmed: true, source: "server-history" };
          }
        } catch (error) {
          log("debug", `只读确认暂不可用：${error.message || error}`);
        }
      }
      await sleep(500);
    }
    throw new Error("已点击发送，但未收到消息投递确认，请人工核查；程序不会自动重发");
  } catch (error) {
    error.sendAttempted = sendAttempted;
    throw error;
  } finally {
    frame.remove();
  }
}

async function applyBossJob(job, detail) {
  const settings = { ...config };
  const distance = filterBossHomeDistance(job, detail, settings);
  if (!distance.ok) return { ok: false, skipped: true, message: distance.reason };
  if (!settings.bossPersonalizedGreeting) return openBossConversation(job);
  if (state.stopping) return { ok: false, skipped: true, message: "已停止，未发送" };
  job.encryptBossId = pickFirstString(detail, ["encryptBossId", "encryptUserId"]) || job.encryptBossId;
  // 提前去重以免对已处理招聘者重复调用模型；发送锁内仍再次核对。
  const previous = !settings.bossGreetingPreviewOnly && job.encryptBossId && loadBossGreetingLedger()[bossGreetingRecipientKey(job)];
  if (previous) return { ok: false, skipped: true, message: `该招聘者已有处理记录（${previous.status}），不自动重复发送` };
  let greeting;
  try {
    greeting = await prepareBossGreeting(job, detail, settings);
  } catch (error) {
    if (state.stopping) return { ok: false, skipped: true, message: "已停止，未发送" };
    if (["GREETING_REPAIR_EXHAUSTED", "GREETING_JOB_CONTENT"].includes(error.code)) {
      queueBossGreetingReview(job, error.message);
      return { ok: false, pendingReview: true, message: `话术待检查，继续后续岗位，未开聊或发送：${error.message}` };
    }
    return { ok: false, needsAttention: true,
      recoveryKind: error.code === "AI_TRANSIENT" ? "ai-transient" : error.code === "AI_AUTH" ? "credentials" : "",
      message: `话术准备未完成：${error.message || error}` };
  }
  state.lastGreeting = { ...greeting, job: formatJob(job) };
  renderPanel();
  if (settings.bossGreetingPreviewOnly) {
    log("success", `仅预览【${formatJob(job)}】（${greeting.source}）：${greeting.text}`);
    return { ok: false, preview: true, message: "仅预览，未发送" };
  }
  if (state.stopping) return { ok: false, skipped: true, message: "已停止，未发送" };
  assertBossGreetingAuthorized(greeting.text, greeting.proofread, settings);
  if (!job.encryptBossId) return { ok: false, skipped: true, message: "缺少招聘者身份，未发起沟通" };
  const locks = window.navigator?.locks;
  if (!locks?.request) return { ok: false, needsAttention: true, message: "浏览器不支持跨标签页互斥，请使用新版 Chrome/Edge 后重试" };
  return locks.request(`${APP_ID}:boss-greeting-send`, { ifAvailable: true }, async (lock) => {
    if (!lock) return { ok: false, skipped: true, message: "另一个标签页正在发送招呼语" };
    if (state.stopping) return { ok: false, skipped: true, message: "已停止，未发送" };
    const previous = loadBossGreetingLedger()[bossGreetingRecipientKey(job)];
    if (previous) return { ok: false, skipped: true, message: `该招聘者已有处理记录（${previous.status}），不自动重复发送` };
    try { await ensureBossNativeGreetingDisabled(settings); }
    catch (error) {
      if (state.stopping) return { ok: false, skipped: true, message: "已停止，未开聊或发送" };
      return { ok: false, needsAttention: true, message: `未开聊或发送：无法确认 BOSS 自动招呼已关闭；${error.message || error}` };
    }
    if (state.stopping) return { ok: false, skipped: true, message: "已停止，未开聊或发送" };
    // 建立沟通之前记录，网络中断、刷新或跨标签页重跑都不会盲目重发。
    recordBossGreeting(job, "opening");
    try {
      const contact = await openBossConversation(job);
      if (contact.jobMismatch && contact.skipped && !contact.ok && !contact.limited) {
        recordBossGreeting(job, "job-mismatch", { sendAttempted: false, reason: contact.message });
        return contact;
      }
      const quotaReminder = isInformationalBossQuotaReminder(contact);
      if (!contact.ok || (contact.softSuccess && !quotaReminder)) {
        recordBossGreeting(job, "contact-unconfirmed");
        return { ...contact, ok: false, needsAttention: true, message: `沟通未确认，未发送专属话术：${contact.message || "请人工核查"}` };
      }
      const markContactConfirmed = () => {
        // 已建立沟通会消耗平台额度，即便后续话术失败也保留每日投递记录。
        recordApplied(job);
        recordBossGreeting(job, "contact-opened", { expectedText: greeting.text, sendAttempted: false });
      };
      if (quotaReminder) {
        recordBossGreeting(job, "checking-contact", { expectedText: greeting.text, sendAttempted: false });
        log("info", `平台提示剩余 ${contact.remainingQuota} 次沟通机会，正在确认该提醒`);
        await confirmBossQuotaReminder(job, contact);
        log("info", "额度提醒已确认，正在核验对应岗位会话");
      } else { markContactConfirmed(); }
      await sendBossGreetingInChat(job, greeting.text, greeting.proofread, {
        settings,
        confirmQuotaReminder: quotaReminder,
        onConversationConfirmed: () => {
          markContactConfirmed();
          log("success", `额度提醒后的会话已确认，继续发送已校对话术（剩余 ${contact.remainingQuota} 次）`);
        },
      });
      recordBossGreeting(job, "sent");
      return { ...contact, ok: true, softSuccess: false, message: "岗位招呼语已确认投递" };
    } catch (error) {
      if (error.code === "BOSS_GREETING_CONFLICT") {
        if (typeof resetBossNativeGreetingCheck === "function") resetBossNativeGreetingCheck();
        recordBossGreeting(job, "greeting-conflict", { expectedText: greeting.text, sendAttempted: false, reason: error.message });
        return { ok: false, needsAttention: true, message: error.message };
      }
      if (error.code === "BOSS_GREETING_NOT_SENT" && error.sendAttempted === false) {
        recordBossGreeting(job, "not-sent", { expectedText: greeting.text, sendAttempted: false, reason: error.message });
        return { ok: false, skipped: true, message: `已建立沟通，确认未点击发送；保留记录并继续后续岗位：${error.message}` };
      }
      recordBossGreeting(job, "unconfirmed");
      return { ok: false, needsAttention: true, message: `招呼语发送未完成：${error.message || error}` };
    }
  });
}

const BOSS_FOLLOWUP_REJECTION_RE =
  /不合适|暂不考虑|已关闭|已下线|停止招聘|已停招|已招满|婉拒|退回|拒收|结束沟通|取消面试/;

function parseBossMessageTimestamp(message, now = Date.now()) {
  if (!message || typeof message !== "object") return null;
  for (const field of ["time", "createTime", "sendTime", "timestamp", "gmtCreate", "msgTime"]) {
    const value = message[field];
    if (value === null || value === undefined || value === "") continue;
    let ts = NaN;
    if (typeof value === "number" || /^\d{10}(?:\d{3})?$/.test(String(value))) {
      const n = Number(value);
      ts = n < 1e12 ? n * 1000 : n;
    } else if (/^\d{4}[-/]\d{1,2}[-/]\d{1,2}(?:[T\s]|$)/.test(String(value))) {
      ts = Date.parse(String(value));
    }
    if (Number.isFinite(ts) && ts >= 1577836800000 && ts <= now + 60000) return ts;
  }
  return null;
}

function inspectBossUnreadFollowUpEligibility(
  messages,
  identity,
  doc,
  { minDays = 3, followUpText = "", fallbackSentAt = 0, now = Date.now() } = {},
) {
  if (!Array.isArray(messages) || !identity?.selfId || !identity?.bossId) {
    return { ok: false, permanent: false, reason: "聊天记录或双方身份不完整，未复联" };
  }

  if (doc && typeof doc.querySelectorAll === "function") {
    if (doc.querySelector(".message-item.item-friend")) {
      return { ok: false, permanent: true, reason: "对方已回复或存在沟通记录" };
    }
    for (const node of doc.querySelectorAll(".message-item.item-system, .item-system, .message-item .notice-text")) {
      const notice = normalizeText(node.textContent);
      if (notice && BOSS_FOLLOWUP_REJECTION_RE.test(notice)) {
        return { ok: false, permanent: true, reason: "会话包含不合适或停招提示" };
      }
    }
  }

  const selfTexts = [];
  for (const msg of messages) {
    if (!msg || typeof msg !== "object" || msg.newSubmit === true) continue;
    const fromUid = String(msg.from?.uid ?? "");
    const bodyType = Number(msg.body?.type);
    const bodyText = normalizeText(msg.body?.text || msg.body?.headTitle || msg.pushText || "");
    if (fromUid === String(identity.bossId)) {
      return { ok: false, permanent: true, reason: "对方已回复或存在沟通记录" };
    }
    if (bodyText && BOSS_FOLLOWUP_REJECTION_RE.test(bodyText)) {
      return { ok: false, permanent: true, reason: "会话包含不合适或停招提示" };
    }
    if (fromUid === String(identity.selfId) && bodyType === 1 && normalizeText(msg.body?.text)) {
      selfTexts.push(msg);
    }
  }

  if (selfTexts.length === 0) {
    return { ok: false, permanent: false, reason: "未找到我方历史打招呼文字记录" };
  }
  if (selfTexts.length > 1) {
    return { ok: false, permanent: true, reason: "我方已发送过多条消息，不再重复复联" };
  }

  if (doc && typeof doc.querySelectorAll === "function") {
    const domSelfNodes = Array.from(doc.querySelectorAll(".message-item.item-myself"));
    const domSelfTexts = domSelfNodes.filter(node => normalizeText(node.querySelector?.(".text-content")?.textContent));
    if (domSelfTexts.length > 1) {
      return { ok: false, permanent: true, reason: "我方已发送过多条消息，不再重复复联" };
    }
    if (doc.querySelector(".message-item.item-myself .message-status.status-read")) {
      return { ok: false, permanent: true, reason: "对方已读打招呼语" };
    }
    for (const statusNode of doc.querySelectorAll(".message-item.item-myself .message-status")) {
      if (/已读/.test(normalizeText(statusNode.textContent))) {
        return { ok: false, permanent: true, reason: "对方已读打招呼语" };
      }
    }
  }

  const first = selfTexts[0];
  const status = Number(first.status);
  if (status === 2) {
    return { ok: false, permanent: true, reason: "对方已读打招呼语" };
  }
  if (![0, 1].includes(status)) {
    return { ok: false, permanent: false, reason: "原打招呼消息状态异常，未复联" };
  }
  if (followUpText && normalizeText(first.body?.text) === normalizeText(followUpText)) {
    return { ok: false, permanent: true, reason: "原消息已是当前复联文案" };
  }

  let sentAt = parseBossMessageTimestamp(first, now);
  if (!sentAt && Number.isFinite(Number(fallbackSentAt)) && Number(fallbackSentAt) >= 1577836800000 && Number(fallbackSentAt) <= now + 60000) {
    sentAt = Number(fallbackSentAt);
  }
  if (!sentAt) {
    return { ok: false, permanent: false, reason: "无法确认首次打招呼时间，保守跳过" };
  }

  const requiredDays = Math.max(1, Number(minDays) || 3);
  const minAgeMs = requiredDays * 24 * 60 * 60 * 1000;
  const ageMs = now - sentAt;
  if (ageMs < minAgeMs) {
    const ageDays = Math.max(0, ageMs / (24 * 60 * 60 * 1000));
    return {
      ok: false,
      permanent: false,
      sentAt,
      reason: `首次打招呼距今仅 ${ageDays.toFixed(1)} 天（未满 ${requiredDays} 天），暂不复联`,
    };
  }

  return { ok: true, sentAt, ageDays: ageMs / (24 * 60 * 60 * 1000) };
}

function canAttemptBossUnreadFollowUp(job, { detail = null, settings = config, now = Date.now() } = {}) {
  if (!settings?.bossUnreadFollowUpEnabled || settings.bossGreetingPreviewOnly) {
    return { ok: false, reason: "" };
  }
  const followUpText = normalizeText(settings.bossUnreadFollowUpText);
  if (!followUpText || Array.from(followUpText).length > 500) {
    return { ok: false, reason: "未配置有效复联文案" };
  }
  const maxPerRun = Math.max(1, Math.min(10, Number(settings.bossUnreadFollowUpMaxPerRun) || 5));
  if ((Number(state.followedUp) || 0) >= maxPerRun) {
    return { ok: false, reason: `本轮未读复联已达上限（${maxPerRun} 条）` };
  }
  if ((Number(state.followUpChecked) || 0) >= BOSS_UNREAD_FOLLOWUP_MAX_CHECKS_PER_RUN) {
    return { ok: false, reason: "本轮聊天核查已达安全上限" };
  }
  if (typeof loadBossFollowUpDaily === "function" && loadBossFollowUpDaily().count >= BOSS_UNREAD_FOLLOWUP_DAILY_LIMIT) {
    return { ok: false, reason: `今日未读复联已达安全上限（${BOSS_UNREAD_FOLLOWUP_DAILY_LIMIT} 条）` };
  }
  if (typeof getHistoryKey === "function" && hasAppliedToday(job)) {
    return { ok: false, reason: "今日刚打过招呼，未满复联间隔" };
  }
  const online = typeof getBossRecruiterOnline === "function" ? getBossRecruiterOnline(job, detail) : undefined;
  if (detail) {
    if (online !== true) {
      return { ok: false, reason: online === false ? "招聘者当前不在线，不复联" : "无法确认招聘者在线状态，不复联" };
    }
  } else if (online === false) {
    return { ok: false, reason: "招聘者当前不在线，不复联" };
  }

  const bossKey = normalizeText((detail && pickFirstString(detail, ["encryptBossId", "encryptUserId"])) || job?.encryptBossId);
  const prev = bossKey && typeof loadBossGreetingLedger === "function" ? loadBossGreetingLedger()[bossKey] : null;
  if (prev) {
    if (["sent", "sending", "unconfirmed"].includes(prev.followUpStatus)) {
      return { ok: false, reason: "该招聘者已复联过，终身不重复发送" };
    }
    if (prev.followUpStatus === "ineligible") {
      return { ok: false, reason: prev.followUpReason ? `此前核查无需复联（${prev.followUpReason}）` : "此前核查无需复联" };
    }
    if (prev.status && prev.status !== "sent") {
      return { ok: false, reason: `原记录状态为 ${prev.status}，不自动复联` };
    }
    const knownAt = Number(prev.firstGreetingAt || (prev.status === "sent" ? prev.updatedAt : 0)) || 0;
    const minDays = Math.max(1, Number(settings.bossUnreadFollowUpDays) || 3);
    if (knownAt > 0 && now - knownAt < minDays * 24 * 60 * 60 * 1000) {
      return { ok: false, reason: `首次打招呼未满 ${minDays} 天，暂不复联` };
    }
  }
  return { ok: true, reason: "" };
}

async function sendBossUnreadFollowUpInChat(job, followUpText, { settings = config } = {}) {
  const cleanText = String(followUpText || "").trim();
  if (!cleanText || Array.from(cleanText).length > 500) {
    return { ok: false, skipped: true, message: "未配置有效的复联文案" };
  }
  await waitForBossOperation("read");
  const frame = document.createElement("iframe");
  frame.title = "未读打招呼核查与复联";
  frame.src = bossGreetingChatURL(job);
  frame.style.cssText = "position:fixed;left:-12000px;top:0;width:1100px;height:800px;border:0;";
  document.body.appendChild(frame);
  let sendAttempted = false;
  try {
    let doc = null;
    const waitStartedAt = Date.now();
    for (let attempt = 0; attempt < 60; attempt += 1) {
      if (state.stopping) return { ok: false, skipped: true, message: "已停止，未发送复联" };
      try { doc = frame.contentDocument; } catch { doc = null; }
      if (doc && autoRecoveryBlockReason(doc)) throw stopForBossPlatform(autoRecoveryBlockReason(doc));
      if (doc && isBossGreetingConversation(doc, job) && getBossEditor(doc)) break;
      if (attempt > 0 && Date.now() - waitStartedAt >= 30000) break;
      await sleep(500);
    }
    if (!doc || !isBossGreetingConversation(doc, job)) {
      return { ok: false, skipped: true, message: "无法核实聊天窗口身份，保守跳过复联" };
    }
    const history = await readBossGreetingHistory(doc, job);
    const prev = loadBossGreetingLedger()[bossGreetingRecipientKey(job)] || null;
    const check = inspectBossUnreadFollowUpEligibility(history.messages, history.identity, doc, {
      minDays: settings.bossUnreadFollowUpDays,
      followUpText: cleanText,
      fallbackSentAt: prev?.firstGreetingAt || (prev?.status === "sent" ? prev.updatedAt : 0),
    });
    if (!check.ok) {
      if (check.permanent) {
        recordBossGreeting(job, prev?.status || "sent", {
          followUpStatus: "ineligible",
          followUpReason: check.reason,
          followUpCheckedAt: Date.now(),
        });
      } else if (check.sentAt) {
        recordBossGreeting(job, prev?.status || "sent", {
          firstGreetingAt: check.sentAt,
          followUpCheckedAt: Date.now(),
        });
      }
      return { ok: false, skipped: true, permanent: Boolean(check.permanent), message: check.reason };
    }

    const editor = getBossEditor(doc);
    const draft = normalizeText(editor?.value || editor?.textContent);
    if (draft) return { ok: false, skipped: true, message: "聊天框已有未发草稿，保留原文不复联" };

    // 复联发送同样遵守保守开聊节奏，避免高频触发平台反骚扰风控。
    await waitForBossOperation("contact", { root: doc });
    if (state.stopping || !isBossGreetingConversation(doc, job)) {
      return { ok: false, skipped: true, message: "发送前会话变化或任务停止，未发送复联" };
    }
    const ready = await prepareBossGreetingInput(doc, job, cleanText);
    await waitForBossOperation("send", { root: doc, settings });

    // 发送前最后一刻再核对一次实时页面状态，防止对方刚巧已读或回复。
    const finalSelfTexts = Array.from(doc.querySelectorAll(".message-item.item-myself"))
      .filter(node => normalizeText(node.querySelector?.(".text-content")?.textContent));
    if (doc.querySelector(".message-item.item-friend") ||
        doc.querySelector(".message-item.item-myself .message-status.status-read") ||
        finalSelfTexts.length !== 1) {
      recordBossGreeting(job, prev?.status || "sent", {
        followUpStatus: "ineligible",
        followUpReason: "发送前会话状态变化（已读或已回复）",
        followUpCheckedAt: Date.now(),
      });
      return { ok: false, skipped: true, permanent: true, message: "发送前检测到对方已读或已回复，已取消复联" };
    }

    const button = doc.querySelector(".btn-send");
    const finalEditor = getBossEditor(doc);
    if (state.stopping || !isBossGreetingConversation(doc, job) ||
        button !== ready.button || finalEditor !== ready.editor || !button || isDisabled(button) ||
        normalizeText(finalEditor?.value || finalEditor?.textContent) !== normalizeText(cleanText)) {
      return { ok: false, skipped: true, message: "发送前输入框或按钮变化，未点击发送" };
    }

    recordBossGreeting(job, prev?.status || "sent", {
      firstGreetingAt: check.sentAt,
      followUpStatus: "sending",
      followUpText: cleanText,
      followUpAt: Date.now(),
    });
    sendAttempted = true;
    try {
      button.click();
    } finally {
      if (typeof markBossContactFinished === "function") markBossContactFinished();
    }

    for (let attempt = 0; attempt < 90; attempt += 1) {
      const blocked = autoRecoveryBlockReason(doc) || autoRecoveryBlockReason();
      if (blocked) throw stopForBossPlatform(blocked);
      if (!isBossGreetingConversation(doc, job)) {
        throw new Error("复联发送后会话身份变化，无法确认结果");
      }
      if (findConfirmedBossGreeting(doc, cleanText)) {
        recordBossGreeting(job, prev?.status || "sent", {
          firstGreetingAt: check.sentAt,
          followUpStatus: "sent",
          followUpText: cleanText,
          followUpAt: Date.now(),
        });
        if (typeof recordBossFollowUpDaily === "function") recordBossFollowUpDaily();
        return {
          ok: true,
          followedUp: true,
          message: `原招呼已未读 ${check.ageDays.toFixed(1)} 天且无回复，已发送简短复联（未消耗新开聊额度）`,
        };
      }
      if (attempt === 30) {
        try {
          const latest = await readBossGreetingHistory(doc, job);
          if (latest.messages.some(m => bossHistoryMessageDelivered(m, latest.identity, cleanText))) {
            recordBossGreeting(job, prev?.status || "sent", {
              firstGreetingAt: check.sentAt,
              followUpStatus: "sent",
              followUpText: cleanText,
              followUpAt: Date.now(),
            });
            if (typeof recordBossFollowUpDaily === "function") recordBossFollowUpDaily();
            return {
              ok: true,
              followedUp: true,
              message: `原招呼已未读 ${check.ageDays.toFixed(1)} 天且无回复，服务端确认复联已送达（未消耗新开聊额度）`,
            };
          }
        } catch (error) {
          log("debug", `复联服务端回执暂不可用：${error.message || error}`);
        }
      }
      await sleep(500);
    }
    recordBossGreeting(job, prev?.status || "sent", {
      firstGreetingAt: check.sentAt,
      followUpStatus: "unconfirmed",
      followUpText: cleanText,
      followUpAt: Date.now(),
    });
    return { ok: false, needsAttention: true, message: "复联已点击发送但未收到确认，已暂停防止重复发送" };
  } catch (error) {
    if (error?.code === "BOSS_PLATFORM_BLOCKED") {
      return { ok: false, limited: true, message: error.message || "BOSS 平台提示异常，已停止" };
    }
    if (sendAttempted) {
      const prev = loadBossGreetingLedger()[bossGreetingRecipientKey(job)] || null;
      recordBossGreeting(job, prev?.status || "sent", { followUpStatus: "unconfirmed", followUpAt: Date.now() });
      return { ok: false, needsAttention: true, message: `复联发送结果未确认：${error.message || error}` };
    }
    return { ok: false, skipped: true, message: `复联核查未完成，已跳过：${error.message || error}` };
  } finally {
    frame.remove();
  }
}

async function tryBossUnreadFollowUp(job, detail) {
  const settings = { ...config };
  job.encryptBossId = pickFirstString(detail, ["encryptBossId", "encryptUserId"]) || job.encryptBossId;
  if (!job.encryptBossId) {
    return { ok: false, skipped: true, message: "缺少招聘者身份，跳过复联" };
  }
  const preCheck = canAttemptBossUnreadFollowUp(job, { detail, settings });
  if (!preCheck.ok) {
    return { ok: false, skipped: true, message: preCheck.reason || "不符合未读复联条件" };
  }
  const locks = window.navigator?.locks;
  if (!locks?.request) {
    return { ok: false, skipped: true, message: "浏览器不支持跨标签页互斥，跳过复联" };
  }
  return locks.request(`${APP_ID}:boss-greeting-send`, { ifAvailable: true }, async (lock) => {
    if (!lock) return { ok: false, skipped: true, message: "另一个标签页正在发送消息，跳过复联" };
    if (state.stopping) return { ok: false, skipped: true, message: "已停止，未复联" };
    const recheck = canAttemptBossUnreadFollowUp(job, { detail, settings });
    if (!recheck.ok) return { ok: false, skipped: true, message: recheck.reason || "不符合未读复联条件" };
    state.followUpChecked = (Number(state.followUpChecked) || 0) + 1;
    return sendBossUnreadFollowUpInChat(job, settings.bossUnreadFollowUpText, { settings });
  });
}
