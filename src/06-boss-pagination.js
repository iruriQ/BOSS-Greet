// 不以滚动像素变化代表加载结果。BOSS 每次异步追加15个岗位；
// 到底后即使 scrollTop 不再变化，也可能还在等待下一批响应。
const BOSS_INTENT_SELECTORS = [
  ".recommend-job-expect .expect-item",
  ".expect-list .expect-item",
  ".job-expect-list .expect-item",
  ".expect-tab-list .expect-item",
  ".expect-wrapper .expect-item",
  ".expect-item",
  ".recommend-tab .tab-item",
  ".job-recommend-tab .tab-item",
  "[class*='expect-list'] [class*='item']",
  "[class*='expect'] [role='tab']",
  "[class*='job-tab'] [role='tab']",
];

function isBossControlSelected(node) {
  if (!node) return false;
  return node.getAttribute?.("aria-selected") === "true" ||
    node.getAttribute?.("aria-pressed") === "true" ||
    /(^|[\s_-])(active|selected|cur|current|is-active|is-selected)([\s_-]|$)/i.test(String(node.className || ""));
}

function getBossIntentControls() {
  if (typeof document.querySelectorAll !== "function") return [];
  const seen = new Set();
  const result = [];
  for (const selector of BOSS_INTENT_SELECTORS) {
    for (const node of document.querySelectorAll(selector)) {
      if (seen.has(node) || cachedPanel?.contains(node) || !isElementVisible(node)) continue;
      const text = normalizeText(node.textContent);
      if (!text || text.length > 40) continue;
      seen.add(node);
      result.push(node);
    }
  }
  return result.filter(node => !result.some(other => other !== node && other.contains(node)));
}

function getBossActiveIntentControl() {
  return getBossIntentControls().find(isBossControlSelected) || null;
}

function getBossActiveIntentLabel() {
  const active = getBossActiveIntentControl();
  return active ? normalizeText(active.textContent) : "";
}

function getBossSearchInput() {
  if (typeof document.querySelectorAll !== "function") return null;
  const selectors = [
    ".search-input-box input",
    ".ipt-search",
    "input.search-input",
    "input[name='query']",
    "input[placeholder*='搜索职位']",
    "input[placeholder*='职位']",
  ];
  for (const selector of selectors) {
    for (const input of document.querySelectorAll(selector)) {
      if (!cachedPanel?.contains(input) && isElementVisible(input)) return input;
    }
  }
  return null;
}

function getBossSearchQuery() {
  const inputVal = normalizeText(getBossSearchInput()?.value || "");
  if (inputVal) return inputVal;
  try {
    return normalizeText(new URL(location.href).searchParams.get("query") || "");
  } catch (_) { return ""; }
}

function getBossSearchButton() {
  if (typeof document.querySelectorAll !== "function") return null;
  const selectors = [
    ".btn-search",
    ".search-btn",
    ".search-box button",
    ".search-form button",
    ".job-search-box button",
    "button[class*='search']",
    "a[class*='search']",
  ];
  for (const selector of selectors) {
    for (const btn of document.querySelectorAll(selector)) {
      if (cachedPanel?.contains(btn) || !isElementVisible(btn) || isDisabled(btn)) continue;
      const text = normalizeText(btn.textContent);
      if (!text || /^搜索$/.test(text)) return btn;
    }
  }
  return null;
}

function scrollBossListToTop(snapshot) {
  const isHidden = Boolean(document.hidden || document.visibilityState === "hidden");
  const behavior = isHidden ? "auto" : "smooth";
  let node = snapshot?.cards?.[0]?.parentElement;
  for (let depth = 0; node && depth < 16; depth++, node = node.parentElement) {
    try {
      const overflow = window.getComputedStyle(node).overflowY;
      if (node.clientHeight > 0 && node.scrollHeight > node.clientHeight + 2 && /auto|scroll/.test(overflow)) {
        if (isHidden) { try { node.scrollTop = 0; } catch (_) {} }
        node.scrollTo?.({ top: 0, behavior });
      }
    } catch (_) {}
  }
  if (isHidden) {
    try { if (document.scrollingElement) document.scrollingElement.scrollTop = 0; } catch (_) {}
    try { if (document.documentElement) document.documentElement.scrollTop = 0; } catch (_) {}
  }
  try { window.scrollTo?.({ top: 0, behavior }); } catch (_) {}
}

async function waitForBossInPlaceRefresh(before) {
  let sawLoading = false;
  for (let poll = 0; poll < 30; poll++) {
    assertBossPlatformReady();
    if (state.stopping) return false;
    await sleep(500);
    const current = getBossPaginationSnapshot();
    if (current.known && current.loading) { sawLoading = true; continue; }
    const hasNewCards = [...current.ids].some(id => !before.ids.has(id));
    if (sawLoading || hasNewCards || (before.page > 1 && current.known && current.page === 1)) {
      return true;
    }
    if (poll >= 5 && current.cardCount > 0) return true;
  }
  return true;
}

async function triggerBossInPlaceRefresh(plan) {
  // 1. 意向岗位标签页：只在原意向标签原地刷新，绝不整页 reload 导致跳回默认「推荐职位」。
  if (plan.intentText) {
    const target = getBossIntentControls().find(node => normalizeText(node.textContent) === plan.intentText);
    if (!target) {
      return { ok: false, allowReload: false, reason: `未找到原意向标签「${plan.intentText}」，已停止刷新以免跳转回推荐职位` };
    }
    const before = getBossPaginationSnapshot();
    await waitForBossOperation("read");
    scrollBossListToTop(before);
    target.click();
    await waitForBossInPlaceRefresh(before);
    const activeAfter = getBossActiveIntentLabel();
    if (activeAfter && activeAfter !== plan.intentText) {
      return { ok: false, allowReload: false, reason: `刷新后意向标签变为「${activeAfter}」（原为「${plan.intentText}」），已停止以免误投其他列表` };
    }
    return { ok: true, mode: "in-place", label: `意向岗位「${plan.intentText}」` };
  }

  // 2. 搜索结果页：优先点击页面原生「搜索」按钮原地刷新当前搜索结果，不重载整个网页。
  const searchBtn = plan.searchQuery ? getBossSearchButton() : null;
  if (searchBtn) {
    const input = getBossSearchInput();
    const currentInput = normalizeText(input?.value || "");
    if (currentInput && currentInput !== plan.searchQuery) {
      return { ok: false, allowReload: false, reason: `搜索关键词已变为「${currentInput}」，已取消本轮自动刷新` };
    }
    const before = getBossPaginationSnapshot();
    await waitForBossOperation("read");
    scrollBossListToTop(before);
    searchBtn.click();
    await waitForBossInPlaceRefresh(before);
    return { ok: true, mode: "in-place", label: `搜索页「${plan.searchQuery}」` };
  }

  // 3. 推荐/意向路由没有可点击的意向标签时，仍禁止整页 reload（防止切回默认推荐职位）。
  if (/\/web\/geek\/job-recommend/.test(location.pathname || "")) {
    return { ok: false, allowReload: false, reason: "当前在推荐/意向页且未定位到可原地刷新的意向标签，已停止，避免整页刷新跳转回默认推荐职位" };
  }

  // 4. 仅在 URL 已明确携带搜索关键词且页面无原生搜索按钮时，才回退整页刷新。
  return { ok: false, allowReload: Boolean(plan.searchQuery) };
}

function bossListRefreshScope() {
  return JSON.stringify([location.href, getBossActiveIntentLabel(), getBossSearchQuery(),
    config.includeTitleKeywords, config.excludeTitleKeywords, config.excludeTitleProtectSupport,
    config.includeDescriptionKeywords, config.excludeDescriptionKeywords, config.excludeDescriptionSmartContext,
    config.bossCompanySizes,
    config.onlyOnlineBoss, config.bossDistanceEnabled, config.bossMaxDistanceKm, config.bossHomeLocation,
    config.bossGreetingMode, config.bossGreetingPreviewOnly,
    config.bossUnreadFollowUpEnabled, config.bossUnreadFollowUpDays, config.bossUnreadFollowUpMaxPerRun]);
}

function bossListRefreshTabId() {
  const key = `${APP_ID}:list-refresh-tab`;
  // Same-tab reloads keep their budget; another open BOSS tab must not consume it.
  try {
    let id = window.sessionStorage.getItem(key);
    if (!id) { id = `${Date.now()}-${Math.random()}`; window.sessionStorage.setItem(key, id); }
    return id;
  } catch (_) { return ""; }
}

function createBossListRefreshPlan() {
  if (getPlatformId() !== "boss") return null;
  const tabId = bossListRefreshTabId();
  return tabId ? {
    count: 0, lastAt: Date.now(), scope: bossListRefreshScope(), tabId,
    intentText: getBossActiveIntentLabel(), searchQuery: getBossSearchQuery(),
  } : null;
}

function canResumeBossListRefresh(saved) {
  const plan = saved?.bossListRefresh;
  return config.bossListRefreshEnabled && plan && Number.isInteger(plan.count) &&
    plan.count >= 1 && plan.count <= config.bossListRefreshMax &&
    Number.isFinite(plan.lastAt) && plan.lastAt <= Date.now() &&
    plan.scope === bossListRefreshScope() && plan.tabId === bossListRefreshTabId();
}

async function refreshBossListWhenDue(adapter, { wait = false } = {}) {
  if (!config.bossListRefreshEnabled || state.stopping) return false;
  const plan = state.bossListRefresh;
  if (!plan) {
    state.current = "无法保留当前标签页的刷新进度，已停止；请检查浏览器存储";
    log("warn", state.current);
    return "stopped";
  }
  const dueAt = plan.lastAt + config.bossListRefreshMinutes * 60000;
  if (!wait && Date.now() < dueAt) return false;
  if (plan.count >= config.bossListRefreshMax) {
    state.current = `本轮已刷新 ${plan.count} 次，达到刷新上限，已停止`;
    log("info", state.current);
    return "stopped";
  }
  log("info", `等待定时刷新岗位列表：间隔 ${config.bossListRefreshMinutes} 分钟，本轮还可刷新 ${config.bossListRefreshMax - plan.count} 次；新出现不代表新发布`);
  while (!state.stopping) {
    // Do not reload into a different search, a quota error or a verification page.
    assertBossPlatformReady();
    if (plan.scope !== bossListRefreshScope() || !adapter.isListPage()) {
      state.current = "岗位意向、搜索或筛选已改变，已取消本轮定时刷新，请手动重新开始";
      log("warn", state.current);
      return "stopped";
    }
    if (stopAtRoundLimit(adapter)) return "stopped";
    if (!isGreetingPreviewRun(adapter) && loadHistory().dailyCount >= getDailyLimit(adapter)) {
      state.current = "已达每日上限，已取消定时刷新";
      log("warn", state.current);
      return "stopped";
    }
    const remaining = dueAt - Date.now();
    if (remaining <= 0) break;
    state.current = `${Math.ceil(remaining / 1000)} 秒后原地刷新岗位列表（${plan.count}/${config.bossListRefreshMax} 次），可点击停止`;
    renderPanel();
    await sleep(Math.min(1000, remaining));
  }
  if (state.stopping) { state.current = "已手动停止，已取消定时刷新"; return "stopped"; }
  const nextPlan = { ...plan, count: plan.count + 1, lastAt: Date.now() };
  const inPlace = await triggerBossInPlaceRefresh(plan);
  if (inPlace.ok) {
    state.bossListRefresh = nextPlan;
    state.current = `已在${inPlace.label}原地刷新列表（${nextPlan.count}/${config.bossListRefreshMax} 次），继续筛选新岗位`;
    log("success", state.current);
    saveResumeState({ phase: "boss-list-refresh" });
    renderPanel();
    return "in-place";
  }
  if (!inPlace.allowReload) {
    state.current = inPlace.reason || "当前页面不支持安全原地刷新，已停止以免切回推荐职位";
    log("warn", state.current);
    return "stopped";
  }
  state.bossListRefresh = nextPlan;
  state.current = `正在刷新当前搜索结果页（${state.bossListRefresh.count}/${config.bossListRefreshMax} 次），保留本轮数量和已处理岗位`;
  saveResumeState({ phase: "boss-list-refresh" });
  state.bossListReloading = true;
  try { location.reload(); }
  catch (error) {
    state.bossListReloading = false;
    clearResumeState();
    throw error;
  }
  return "reloaded";
}

function getBossListLoadState(cards) {
  const seen = new Set();
  let node = cards[0];
  for (let depth = 0; node && depth < 16; depth++, node = node.parentElement) {
    let view = node.__vue__;
    for (let parent = 0; view && parent < 16 && !seen.has(view); parent++, view = view.$parent) {
      seen.add(view);
      if (Array.isArray(view.jobList) && typeof view.hasMore === "boolean" &&
          Number.isFinite(Number(view.pageVo?.page))) {
        return { known: true, hasMore: view.hasMore,
          loading: Boolean(view.loading || view.moreLoading), page: Number(view.pageVo.page) };
      }
    }
  }
  return { known: false, hasMore: null, loading: null, page: null };
}

function getBossPaginationSnapshot() {
  const cards = getBossJobCardElements();
  const jobs = cards.map((card, index) => buildBossJobDetail(card, index)).filter(Boolean);
  return {
    cards, cardCount: cards.length,
    ids: new Set(jobs.map((job) => job.encryptJobId || `${job.jobName}|${job.brandName}`)),
    pending: jobs.filter((job) => !state.processedKeys.has(getJobUniqueKey(job)) &&
      !state.bossSeenJobIds.has(bossStableJobId(job))).length,
    ...getBossListLoadState(cards),
  };
}

function bossPaginationLabel(snapshot) {
  return `卡片${snapshot.cardCount}，待处理${snapshot.pending}，平台页${snapshot.page ?? "未知"}，hasMore=${snapshot.hasMore ?? "未知"}，加载中=${snapshot.loading ?? "未知"}`;
}

async function triggerBossListScroll(snapshot, { instant = false } = {}) {
  await waitForBossOperation("read");
  const targets = new Set();
  let node = snapshot.cards[0]?.parentElement;
  for (let depth = 0; node && depth < 16; depth++, node = node.parentElement) {
    const overflow = window.getComputedStyle(node).overflowY;
    if (node.clientHeight > 0 && node.scrollHeight > node.clientHeight + 2 && /auto|scroll/.test(overflow)) targets.add(node);
  }
  const page = document.scrollingElement || document.documentElement;
  if (page) targets.add(page);
  const isHidden = Boolean(document.hidden || document.visibilityState === "hidden");
  const useInstant = Boolean(instant || isHidden);
  const behavior = useInstant ? "auto" : "smooth";
  for (const target of targets) {
    const isPage = target === page;
    const bottom = target.scrollHeight;
    if (isPage) {
      if (useInstant) {
        try { target.scrollTop = bottom; } catch (_) {}
        try { if (document.documentElement) document.documentElement.scrollTop = bottom; } catch (_) {}
      }
      window.scrollTo({ top: bottom, behavior });
      // 已到底时 scrollTo 不会触发新事件，仍需让站点原生加载器检查 hasMore。
      window.dispatchEvent(new window.Event("scroll"));
    } else {
      if (useInstant) {
        try { target.scrollTop = bottom; } catch (_) {}
      }
      target.scrollTo({ top: bottom, behavior });
      target.dispatchEvent(new window.Event("scroll"));
    }
  }
  return targets.size;
}

function getBossNextPageButton() {
  const icon = document.querySelector('.options-pages .ui-icon-arrow-right, .pagination .ui-icon-arrow-right, .page-next');
  const button = icon?.closest("button, a, li, .btn, .page-next") || icon?.parentElement;
  return button && !isDisabled(button) ? button : null;
}

async function goBossNextPageOrScroll({ probe = false } = {}) {
  state.paginationStopReason = "";
  state.paginationRetryable = false;
  state.paginationExhausted = false;
  const before = getBossPaginationSnapshot();
  const hasWork = (snapshot) => probe
    ? [...snapshot.ids].some((id) => !before.ids.has(id)) : snapshot.pending > 0;
  if (!probe && hasWork(before)) {
    log("info", `翻页前已发现待处理岗位，继续处理：${bossPaginationLabel(before)}`);
    return true;
  }
  const nextButton = !before.known && getBossNextPageButton();
  if (nextButton) { await waitForBossOperation("read"); nextButton.click(); }
  let probeScrolled = false;
  if (probe) {
    if (state.stopping) return false;
    assertBossPlatformReady();
    log("info", `只读加载检查开始：${bossPaginationLabel(before)}；待处理表示尚未扫描，不代表不符合条件；本次不筛选、不投递`);
    if (!nextButton) {
      const targets = await triggerBossListScroll(before);
      if (!targets) {
        state.paginationStopReason = "未找到可滚动的岗位列表，无法验证是否还有更多岗位";
        state.paginationRetryable = true;
        log("warn", state.paginationStopReason);
        return false;
      }
      probeScrolled = true;
      log("info", "已触发页面原生滚动，正在观察是否追加新岗位；不修改平台分页状态");
    }
  }
  let endStable = 0;
  let last = before;
  const startedAt = Date.now();
  const maxWaitMs = 30000;
  let scrollAttempts = probeScrolled ? 1 : 0;
  // 最多等待30秒（含后台定时器节流时的真实时钟兜底）；没有新增且状态不明时明确暂停，不假报“没有更多”。
  for (let poll = 0; poll < 60; poll++) {
    assertBossPlatformReady();
    if (state.stopping) return false;
    last = getBossPaginationSnapshot();
    if (hasWork(last)) {
      log("success", `下一批岗位已加载：卡片${before.cardCount}→${last.cardCount}；${bossPaginationLabel(last)}`);
      return true;
    }
    if (last.known && !last.loading && last.hasMore === false) {
      if (++endStable >= (probe ? 12 : 4)) {
        state.paginationExhausted = !probe;
        state.paginationStopReason = probe
          ? `本次加载检查未发现新增岗位，平台仍标记当前列表无更多；已有 ${last.cardCount} 个，尚待扫描 ${last.pending} 个（未投递）`
          : "当前筛选列表已加载完（平台确认无更多岗位）";
        log("info", probe
          ? `${state.paginationStopReason}；${bossPaginationLabel(last)}；仅说明本次当前列表的结果，不代表全站岗位已筛完`
          : `翻页结束依据：${bossPaginationLabel(last)}，连续确认平台 hasMore=false`);
        return false;
      }
    } else {
      endStable = 0;
      const elapsed = Date.now() - startedAt;
      const shouldScroll = !nextButton && !(probeScrolled && poll === 0) && !last.loading &&
        (poll % 20 === 0 || (elapsed >= maxWaitMs && scrollAttempts < 2));
      if (shouldScroll) {
        scrollAttempts++;
        await triggerBossListScroll(last, { instant: scrollAttempts > 1 });
        log("info", `等待加载更多（第${scrollAttempts}次检查）：${bossPaginationLabel(last)}`);
      } else if (elapsed >= maxWaitMs && poll > 0) {
        break;
      }
    }
    await sleep(500);
  }
  state.paginationStopReason = last.known && last.hasMore
    ? "平台仍有更多岗位，但加载超时，已暂停（可稍后继续）"
    : "暂未加载到新岗位，未能确认列表结束（可稍后继续）";
  state.paginationRetryable = true;
  log("warn", `${state.paginationStopReason}；${bossPaginationLabel(last)}`);
  return false;
}

async function probeBossPagination() {
  if (state.running || state.previewing) return;
  state.previewing = true; state.stopping = false;
  state.current = "只读检查列表加载，不投递"; renderPanel();
  try {
    beginManualBossAction();
    const loaded = await goBossNextPageOrScroll({ probe: true });
    state.current = loaded ? "已加载更多岗位，未投递" : state.paginationStopReason;
  } catch (error) { state.current = "列表加载检查失败，未投递"; log("warn", `${state.current}：${error.message || error}`); }
  finally { state.previewing = false; renderPanel(); }
}
