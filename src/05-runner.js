// =====================================================================
  // 通用运行流程
  // =====================================================================

  function bossStableJobId(job) {
    return job.encryptJobId ? `job:${job.encryptJobId}` : getJobUniqueKey(job);
  }

  function getJobUniqueKey(job) {
    if (job?.key) return job.key;
    // Boss 保持原有 key 结构，兼容历史记录。
    return [
      job.securityId,
      job.encryptJobId,
      job.lid,
      job.jobName,
      job.brandName,
    ]
      .map((item) => normalizeText(item))
      .join("|");
  }

  const SKIP_REASON_ORDER = [
    "已投过/老HR",
    "标题排除",
    "详情排除",
    "超距",
    "猎头",
    "规模/在线/活跃",
    "其他",
  ];

  function categorizeSkipReason(reason) {
    const text = normalizeText(reason);
    if (!text) return "其他";
    if (/已经沟通过|已沟通|已投递|已有处理记录|无需重复投递|今日历史/.test(text)) return "已投过/老HR";
    if (/岗位名称|名称筛选/.test(text)) return "标题排除";
    if (/岗位详情|详情不包含|详情命中|完整岗位详情/.test(text)) return "详情排除";
    if (/距家|直线距离|工作地址坐标|公里/.test(text)) return "超距";
    if (/猎头/.test(text)) return "猎头";
    if (/公司规模|在线|活跃度/.test(text)) return "规模/在线/活跃";
    return "其他";
  }

  function recordSkipReason(reason) {
    const category = categorizeSkipReason(reason);
    if (!state.skipReasons || typeof state.skipReasons !== "object") state.skipReasons = {};
    state.skipReasons[category] = (Number(state.skipReasons[category]) || 0) + 1;
    return category;
  }

  function formatSkipReasonsSummary(skipReasons) {
    if (!skipReasons || typeof skipReasons !== "object") return "";
    const entries = Object.entries(skipReasons)
      .filter(([, count]) => Number(count) > 0)
      .sort(([a], [b]) => {
        const ia = SKIP_REASON_ORDER.indexOf(a);
        const ib = SKIP_REASON_ORDER.indexOf(b);
        return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
      });
    return entries.map(([label, count]) => `${label} ${count}`).join("、");
  }

  function resetRunCounters() {
    state.scanned = 0;
    state.matched = 0;
    state.applied = 0;
    state.submitted = 0;
    state.roundLimit = config.maxApplyCount;
    state.skipped = 0;
    state.skipReasons = {};
    state.failed = 0;
    state.previewed = 0;
    state.followedUp = 0;
    state.followUpChecked = 0;
    state.platformRemainingQuota = null;
    state.current = "准备开始";
    state.processedKeys = new Set();
    state.bossSeenJobIds = new Set();
    state.bossListReloading = false;
    state.bossListRefresh = null;
    if (typeof resetBossNativeGreetingCheck === "function") resetBossNativeGreetingCheck();
    if (config.bossListRefreshEnabled && typeof createBossListRefreshPlan === "function") {
      state.bossListRefresh = createBossListRefreshPlan();
    }
  }

  async function startApply(options = {}) {
    if (state.running || state.resumeImport.busy) return;
    if (!Number.isInteger(config.maxApplyCount) || config.maxApplyCount < 1 || config.maxApplyCount > 150) {
      log("warn", "本轮投递数量请填写 1 至 150 的整数");
      return;
    }
    const adapter = getAdapter();
    if (adapter?.id === "boss") {
      try {
        if (options.resume) assertBossPlatformReady();
        else beginManualBossAction();
      } catch (error) { log("warn", error.message); renderPanel(); return; }
    }
    if (state.previewing) return;
    if (!adapter || !adapter.isListPage()) {
      log(
        "warn",
        `请先打开 ${adapter?.label || "招聘网站"} 的职位列表页面，例如 ${adapter?.exampleUrl || ""}`,
      );
      return;
    }

    let login;
    try {
      login = adapter.ensureLogin();
    } catch (error) {
      login = { ok: false, reason: `登录状态检查失败：${error.message || error}` };
    }
    if (!login.ok) {
      log("error", login.reason || "登录状态不可用，请先登录。");
      return;
    }

    if (adapter.id === "boss") {
      try { validateBossDistanceConfig(config); } catch (error) {
        log("error", error.message);
        return;
      }
    }
    if (adapter.id === "boss" && config.bossPersonalizedGreeting && config.bossGreetingMode === "fixed") {
      try { validateFixedBossGreeting(config, !config.bossGreetingPreviewOnly); } catch (error) {
        log("error", error.message);
        return;
      }
    }
    if (adapter.id === "boss" && usesBossAIGreeting() && !getGreetingFacts().length) {
      log("error", "请先填写我的简介与真实经历，再生成岗位招呼语");
      return;
    }
    if (adapter.id === "boss" && usesBossAIGreeting() && !config.bossGreetingPreviewOnly) {
      try { validateGreetingReviewConfig(config); } catch (error) {
        log("error", `尚不能自动发送：${error.message || error}。配置后即可按“生成→校对→发送”自动处理。`);
        return;
      }
    }

    const history = loadHistory();
    if (!isGreetingPreviewRun(adapter) && history.dailyCount >= getDailyLimit(adapter)) {
      log("warn", `已达每日上限（${getDailyLimit(adapter)} 次）`);
      return;
    }

    const resume = options.resume || state.pendingResume || null;
    if (needsGreetingKey(adapter)) {
      if (!resume) resetRunCounters();
      if (canAutomaticallyResumeRun(resume)) deferRunForGreetingKey(resume || createRunSnapshot());
      else { state.current = "请先设置 AI 密钥，再开始"; log("warn", state.current); renderPanel(); }
      return;
    }
    state.pendingResume = null;
    clearResumeState();
    state.running = true;
    state.stopping = false;

    if (resume) {
      state.scanned = Number(resume.scanned) || 0;
      state.matched = Number(resume.matched) || 0;
      state.applied = Number(resume.applied) || 0;
      state.submitted = Math.max(state.applied, Number.isInteger(resume.submitted) ? resume.submitted : 0);
      state.roundLimit = Math.min(config.maxApplyCount, resume.roundLimit == null
        ? config.maxApplyCount : normalizeApplyLimit(resume.roundLimit));
      state.skipped = Number(resume.skipped) || 0;
      state.skipReasons = resume.skipReasons && typeof resume.skipReasons === "object"
        ? { ...resume.skipReasons } : {};
      state.failed = Number(resume.failed) || 0;
      state.previewed = Number(resume.previewed) || 0;
      state.followedUp = Number(resume.followedUp) || 0;
      state.followUpChecked = Number(resume.followUpChecked) || 0;
      state.platformRemainingQuota = null;
      state.processedKeys = new Set(
        Array.isArray(resume.processedKeys) ? resume.processedKeys : [],
      );
      state.bossSeenJobIds = new Set(Array.isArray(resume.bossSeenJobIds) ? resume.bossSeenJobIds : []);
      state.bossListRefresh = resume.bossListRefresh || null;
      state.bossListReloading = false;
      state.current = "继续上次任务";
      log(
        "success",
        `已恢复上次任务：已成功 ${state.applied}，跳过 ${state.skipped}，失败 ${state.failed}`,
      );
    } else {
      resetRunCounters();
      log("success", `开始自动投递（${adapter.label}）`);
    }

    let applySession;
    try {
      applySession = adapter.createApplySession?.();
      if (adapter.createApplySession && !applySession) {
        state.current = "无法打开投递页面";
        log("error", "浏览器阻止了投递页面，请允许本站弹出窗口后重试。");
        return;
      }
      await runApplyLoop(adapter, applySession);
    } finally {
      adapter.closeApplySession?.(applySession);
      state.running = false;
      state.stopping = false;
      state.current = state.current || "已结束";
      if (state.bossListReloading) {
        // The next document consumes this snapshot. Do not erase it during unload.
        renderPanel();
      } else if (state.pendingResume && canAutomaticallyResumeRun(state.pendingResume)) {
        gmSet(RESUME_KEY, { ...state.pendingResume, phase: "awaiting-key", updatedAt: Date.now() });
        log("warn", "任务已暂停，等待更新 AI 密钥；设置后自动继续，投递记录已保留");
      } else {
        clearResumeState();
        const skipSummary = formatSkipReasonsSummary(state.skipReasons);
        const followUpSummary = state.followedUp > 0 ? `，未读复联 ${state.followedUp}` : "";
        log(
          "success",
          `任务结束：扫描 ${state.scanned}，匹配 ${state.matched}，预览 ${state.previewed}，成功 ${state.applied}${followUpSummary}，跳过 ${state.skipped}，失败 ${state.failed}${skipSummary ? `（跳过分布：${skipSummary}）` : ""}`,
        );
        notify(`${adapter.label} 自动投递助手`, `任务结束：成功 ${state.applied} 条`);
      }
      renderPanel();
    }
  }

  function stopApply() {
    if (state.previewing && !state.running) {
      state.stopping = true;
      state.greetingPreviewProgress = "正在停止筛选预览，等待当前请求结束";
      renderPanel();
      return;
    }
    if (!state.running && !state.pendingResume) return;
    state.pendingResume = null;
    clearResumeState();
    state.stopping = state.running;
    state.current = state.running ? "正在停止，等待当前请求结束" : "已手动停止";
    log("warn", "已请求停止");
    renderPanel();
  }

  function roundUsedCount(adapter) {
    return isGreetingPreviewRun(adapter) ? state.previewed : Math.max(state.applied, state.submitted);
  }

  function stopAtRoundLimit(adapter) {
    const limit = state.roundLimit || config.maxApplyCount;
    if (roundUsedCount(adapter) < limit) return false;
    state.current = isGreetingPreviewRun(adapter)
      ? `本轮已预览 ${state.previewed} 个，达到设定数量 ${limit} 个，已停止；未实际投递`
      : `本轮已使用 ${roundUsedCount(adapter)} 个投递名额，达到设定数量 ${limit} 个，已停止`;
    log("info", state.current);
    return true;
  }

  async function runApplyLoop(adapter, applySession) {
    let pageRound = 1;
    const platformLatestOrder = adapter.id === "boss" && typeof prepareBossLatestOrder === "function"
      ? await prepareBossLatestOrder() : false;
    let reportedPublicationOrder = false;

    while (!state.stopping) {
      if (stopAtRoundLimit(adapter)) return;
      state.current = `读取第 ${pageRound} 页职位`;
      renderPanel();
      let jobs = await collectJobsWithWait(adapter);
      if (adapter.id === "boss" && typeof orderBossJobsByPublication === "function") {
        const known = jobs.filter(job => getBossPublishedAt(job) !== null || getBossPublishedAt(job.raw) !== null).length;
        jobs = orderBossJobsByPublication(jobs);
        if (jobs.length && !reportedPublicationOrder && !platformLatestOrder) {
          log(known ? "info" : "warn", known
            ? `已加载岗位中 ${known} 个可确认发布时间，按新到旧处理；其他岗位保留平台顺序。未提供全列表时间，不能保证跨页排序。`
            : "平台当前列表未提供可确认的岗位发布时间或最新排序入口，沿用平台顺序；不会用招聘方活跃时间代替发布时间。");
          reportedPublicationOrder = true;
        }
      }
      if (jobs.length === 0) {
        if (adapter.getCards().length === 0) {
          log("warn", "当前页未找到可读取的职位卡片。");
        } else {
          log("debug", "当前页职位均已处理。");
        }
      }

      for (const job of jobs) {
        if (state.stopping) break;
        if (stopAtRoundLimit(adapter)) return;
        if (adapter.id === "boss" && state.bossSeenJobIds.has(bossStableJobId(job))) continue;

        const history = loadHistory();
        if (!isGreetingPreviewRun(adapter) && history.dailyCount >= getDailyLimit(adapter)) {
          state.current = "已达每日上限";
          log("warn", `已达每日上限（${getDailyLimit(adapter)} 次）`);
          return;
        }

        await handleOneJob(job, adapter, applySession);
        saveResumeState();
      }

      if (state.stopping) break;
      if (stopAtRoundLimit(adapter)) return;
      if (adapter.id === "boss" && typeof refreshBossListWhenDue === "function") {
        const refreshed = await refreshBossListWhenDue(adapter);
        if (refreshed === "in-place") { pageRound = 1; continue; }
        if (refreshed) return;
      }
      if (!config.autoNextPage) {
        state.current = "当前页处理完成（未开启自动翻页）";
        return;
      }

      state.paginationStopReason = "";
      state.paginationExhausted = false;
      const moved = await nextPageWithAutoRecovery(adapter);
      if (!moved) {
        if (state.stopping) {
          if (state.current === "正在停止，等待当前请求结束") state.current = "已手动停止";
          return;
        }
        if (adapter.id === "boss" && state.paginationExhausted && typeof refreshBossListWhenDue === "function") {
          const refreshed = await refreshBossListWhenDue(adapter, { wait: true });
          if (refreshed === "in-place") { pageRound = 1; continue; }
          if (refreshed) return;
        }
        state.current = state.paginationStopReason || "没有更多职位";
        return;
      }

      saveResumeState({ phase: "pagination" });
      pageRound += 1;
      if (adapter.id === "boss") {
        try { await waitForBossOperation("page"); }
        catch (error) {
          if (state.stopping) break;
          throw error;
        }
      } else {
        await sleep(config.pageDelaySec * 1000);
      }
    }

    // 平台限额/登录风控也会设置 stopping，保留其具体原因，不要覆盖成“手动停止”。
    if (state.current === "正在停止，等待当前请求结束") {
      state.current = "已手动停止";
    }
  }

  async function collectJobsWithWait(adapter) {
    for (let attempt = 0; attempt < 20; attempt += 1) {
      const cards = adapter.getCards();
      if (cards.length > 0) {
        const jobs = cards
          .map((card, index) => adapter.buildJob(card, index))
          .filter(Boolean);
        return dedupeJobs(jobs).filter(
          (job) => !state.processedKeys.has(getJobUniqueKey(job)) &&
            !(adapter.id === "boss" && state.bossSeenJobIds.has(bossStableJobId(job))),
        );
      }
      await sleep(500);
    }
    return [];
  }

  function dedupeJobs(jobs) {
    const result = [];
    const seen = new Set();
    for (const job of jobs) {
      const key = getJobUniqueKey(job);
      if (seen.has(key)) continue;
      seen.add(key);
      result.push(job);
    }
    return result;
  }

  async function handleOneJob(job, adapter, applySession) {
    const key = getJobUniqueKey(job);
    state.processedKeys.add(key);
    if (adapter.id === "boss" && typeof bossStableJobId === "function") state.bossSeenJobIds.add(bossStableJobId(job));
    state.scanned += 1;
    state.current = formatJob(job);
    renderPanel();

    let startedJob = false;
    try {
      const preFilter = filterJobBeforeDetail(job, adapter);
      if (!preFilter.ok) {
        state.skipped += 1;
        recordSkipReason(preFilter.reason);
        log("warn", `跳过【${formatJob(job)}】：${preFilter.reason}`);
        return;
      }
      if (adapter.id === "boss") await waitForBossJobGap();
      if (state.stopping) return;
      startedJob = true;
      // BOSS 保留活跃度、已沟通和距离等详情筛选；固定话术不要求 JD 或 AI 服务。
      const needJobDetail =
        config.fetchDetail &&
        ((adapter.id === "boss") ||
          splitKeywords(config.includeDescriptionKeywords).length > 0 ||
          splitKeywords(config.excludeDescriptionKeywords).length > 0);
      const detail = needJobDetail
        ? await safeFetchJobDetail(job, adapter)
        : null;
      const allowFollowUp =
        adapter.id === "boss" &&
        config.bossUnreadFollowUpEnabled === true &&
        !config.bossGreetingPreviewOnly;
      const filter = applyFilters(job, detail, adapter, { allowFollowUp });
      if (!filter.ok) {
        state.skipped += 1;
        recordSkipReason(filter.reason);
        log("warn", `跳过【${formatJob(job)}】：${filter.reason}`);
        // 猎聘需要额外请求详情页做关键词过滤，跳过时稍作停顿，避免请求过密。
        if (adapter.id === "liepin") {
          await sleep(randomBetween(500, 1200));
        }
        return;
      }

      if (filter.followUpCandidate && adapter.id === "boss" && typeof tryBossUnreadFollowUp === "function") {
        if (state.stopping) return;
        const fuResult = await tryBossUnreadFollowUp(job, detail);
        if (state.stopping && !fuResult.ok) return;
        if (fuResult.followedUp) {
          state.followedUp += 1;
          log("success", `未读复联成功【${formatJob(job)}】：${fuResult.message || "已发送简短复联"}`);
        } else if (fuResult.skipped) {
          state.skipped += 1;
          recordSkipReason(`已经沟通过（${fuResult.message || "无需复联"}）`);
          log("info", `跳过未读复联【${formatJob(job)}】：${fuResult.message || "无需复联"}`);
        } else if (fuResult.limited || fuResult.needsAttention) {
          state.failed += 1;
          log("error", `未读复联受阻需人工处理【${formatJob(job)}】：${fuResult.message}`);
          state.current = fuResult.message || "平台限制";
          state.stopping = true;
        } else {
          state.failed += 1;
          log("error", `未读复联失败【${formatJob(job)}】：${fuResult.message}`);
        }
        return;
      }

      state.matched += 1;

      if (state.stopping) return;
      const result = await applyWithAutoRecovery(job, detail, adapter, applySession);
      if (state.stopping && !result.ok) return;
      if (adapter.id === "boss" && config.autoRecoveryEnabled && result.recoveryKind === "credentials") {
        // 鉴权失败发生在开聊前；保留本岗位用于更新密钥后的续跑。
        state.processedKeys.delete(key);
        state.scanned -= 1;
        state.matched -= 1;
        greetingAPIKey = "";
        storeGreetingKey();
        deferRunForGreetingKey(createRunSnapshot());
        state.stopping = true;
        return;
      }
      if (result.preview) {
        state.previewed += 1;
      } else if (result.ok) {
        state.applied += 1;
        recordApplied(job);
        if (Number.isFinite(result.remainingQuota)) {
          state.platformRemainingQuota = result.remainingQuota;
        }
        if (result.softSuccess) {
          const quotaNote = Number.isFinite(result.remainingQuota)
            ? `（平台剩余 ${result.remainingQuota} 次）`
            : "";
          log(
            "success",
            `投递成功${quotaNote}【${formatJob(job)}】：${result.message || ""}`,
          );
        } else {
          log("success", `投递成功【${formatJob(job)}】`);
        }
        if (
          Number.isFinite(result.remainingQuota) &&
          result.remainingQuota <= 3
        ) {
          log("warn", `平台沟通机会仅剩 ${result.remainingQuota} 次`);
        }
      } else if (result.pendingReview) {
        log("warn", `待检查【${formatJob(job)}】：${result.message}`);
        return;
      } else if (result.skipped) {
        state.skipped += 1;
        recordSkipReason(result.message || "无需重复投递");
        log(
          "warn",
          `跳过【${formatJob(job)}】：${result.message || "无需重复投递"}`,
        );
        if (adapter.id !== "boss") await sleep(randomBetween(500, 1200));
        return;
      } else if (result.limited || result.needsAttention) {
        // No conversation was opened: keep this job eligible for a manual retry.
        if (result.retryableJob) state.processedKeys.delete(key);
        state.failed += 1;
        log(
          "error",
          `平台限制或需人工处理【${formatJob(job)}】：${result.message}`,
        );
        state.current = result.message || "平台限制";
        state.stopping = true;
        return;
      } else {
        state.failed += 1;
        log("error", `投递失败【${formatJob(job)}】：${result.message}`);
      }

      if (adapter.id !== "boss") await sleepHumanDelay();
    } catch (error) {
      if (state.stopping) return;
      state.failed += 1;
      if (adapter.id === "boss" && error.stopPreview) {
        state.stopping = true;
        state.current = "BOSS 岗位读取受限，请在网页检查后手动重试";
        log("error", `${state.current}：${error.message || error}`);
        return;
      }
      log(
        "error",
        `处理失败【${formatJob(job)}】：${error.message || error}`,
        error,
      );
      if (adapter.id !== "boss") await sleepHumanDelay();
    } finally {
      if (adapter.id === "boss" && startedJob) markBossJobFinished();
      renderPanel();
    }
  }

  async function safeFetchJobDetail(job, adapter) {
    try {
      return await adapter.fetchDetail(job);
    } catch (error) {
      if (adapter.id === "boss" && error.stopPreview) throw error;
      log(
        "warn",
        `获取详情失败，将跳过无法确认的筛选条件【${formatJob(job)}】：${error.message || error}`,
      );
      return null;
    }
  }

  function filterJobTitle(job) {
    const required = normalizeKeywordEntries(config.includeTitleKeywords);
    const keywords = normalizeKeywordEntries(config.excludeTitleKeywords);
    if (!required.length && !keywords.length) return { ok: true, reason: "" };
    const title = normalizeText(job?.jobName);
    if (!title) return { ok: false, reason: "无法读取岗位名称，不能确认名称筛选条件" };
    const matched = findEffectiveTitleExclusion(title, keywords, config.excludeTitleProtectSupport === true);
    if (matched) return { ok: false, reason: `岗位名称命中排除关键词「${matched}」` };
    if (required.length && !textHasAny(title, required.map(word => word.toLowerCase()))) {
      return { ok: false, reason: "岗位名称不包含任一必须包含的关键词" };
    }
    return { ok: true, reason: "" };
  }

  // Filter out cards already disqualified by list-level data before triggering
  // a BOSS detail click or API fetch. Unknown card fields fall through to detail.
  function filterJobBeforeDetail(job, adapter, { preview = false } = {}) {
    const titleFilter = filterJobTitle(job);
    if (!titleFilter.ok) return titleFilter;
    if (typeof adapter?.canApply === "function" && !adapter.canApply(job)) {
      return { ok: false, reason: adapter.noApplyReason || "缺少投递所需字段" };
    }
    if (config.skipAppliedHistory && typeof getHistoryKey === "function" && hasAppliedToday(job)) {
      return { ok: false, reason: "今日历史中已投递" };
    }
    if (config.skipHeadhunter && job.isHeadhunter) {
      return { ok: false, reason: "过滤猎头" };
    }
    let alreadyContactedReason = job.contact ? "已经沟通过或已投递" : "";
    if (adapter?.id === "boss") {
      if (config.onlyOnlineBoss && adapter.supportsOnlineFilter) {
        const online = getBossRecruiterOnline(job, null);
        if (online === false) return { ok: false, reason: "招聘者当前不在线" };
      }
      const selectedSizes = normalizeCompanySizes(config.bossCompanySizes);
      if (selectedSizes.length) {
        const size = getBossCompanySize(job, null);
        if (size && !selectedSizes.includes(size)) {
          return { ok: false, reason: `公司规模 ${size} 不在选中范围` };
        }
      }
      if (config.bossDistanceEnabled && getBossWorkPoint(job, null)) {
        const distance = filterBossHomeDistance(job, null, config);
        if (!distance.ok) return distance;
      }
      if (!preview && !config.bossGreetingPreviewOnly && config.bossPersonalizedGreeting &&
          job.encryptBossId && typeof loadBossGreetingLedger === "function" &&
          typeof bossGreetingRecipientKey === "function") {
        const previous = loadBossGreetingLedger()[bossGreetingRecipientKey(job)];
        if (previous && !alreadyContactedReason) {
          alreadyContactedReason = `该招聘者已有处理记录（${previous.status}），不自动重复发送`;
        }
      }
    }
    if (alreadyContactedReason) {
      if (!preview && adapter?.id === "boss" && typeof canAttemptBossUnreadFollowUp === "function") {
        const fu = canAttemptBossUnreadFollowUp(job);
        if (fu.ok) return { ok: true, reason: "", followUpCandidate: true };
        if (fu.reason) return { ok: false, reason: `已经沟通过（${fu.reason}）` };
      }
      return { ok: false, reason: alreadyContactedReason };
    }
    return { ok: true, reason: "" };
  }

  function applyFilters(job, detail, adapter, { allowFollowUp = false } = {}) {
    const titleFilter = filterJobTitle(job);
    if (!titleFilter.ok) return titleFilter;
    if (!adapter.canApply(job)) {
      return { ok: false, reason: adapter.noApplyReason || "缺少投递所需字段" };
    }

    if (config.skipAppliedHistory && hasAppliedToday(job)) {
      return { ok: false, reason: "今日历史中已投递" };
    }

    if (config.skipHeadhunter && job.isHeadhunter) {
      return { ok: false, reason: "过滤猎头" };
    }

    let followUpCandidate = false;
    const bossKey = adapter.id === "boss"
      ? normalizeText((detail && typeof pickFirstString === "function" && pickFirstString(detail, ["encryptBossId", "encryptUserId"])) || job.encryptBossId)
      : "";
    const ledgerPrev = bossKey && typeof loadBossGreetingLedger === "function"
      ? loadBossGreetingLedger()[bossKey] : null;
    const detailContacted = adapter.id === "boss" && (detail?.friendStatus === 1 || detail?.friendStatus === "1");
    const alreadyContacted = Boolean(job.contact || detailContacted || (allowFollowUp && ledgerPrev));

    if (alreadyContacted) {
      if (allowFollowUp && adapter.id === "boss" && typeof canAttemptBossUnreadFollowUp === "function") {
        const fu = canAttemptBossUnreadFollowUp(job, { detail });
        if (!fu.ok) {
          if (fu.reason) return { ok: false, reason: `已经沟通过（${fu.reason}）` };
          return { ok: false, reason: job.contact ? "已经沟通过或已投递" : detailContacted ? "详情接口显示已沟通" : `该招聘者已有处理记录（${ledgerPrev?.status}），不自动重复发送` };
        }
        followUpCandidate = true;
      } else if (job.contact) {
        return { ok: false, reason: "已经沟通过或已投递" };
      }
    }

    if ((config.onlyOnlineBoss || followUpCandidate) && adapter.supportsOnlineFilter) {
      const online = adapter.id === "boss" ? getBossRecruiterOnline(job, detail) : job.recruiterOnline;
      if (online !== true) {
        return { ok: false, reason: online === false ? "招聘者当前不在线" : "平台未提供可确认的招聘者在线状态" };
      }
    }

    if (adapter.id === "boss") {
      const scale = filterBossCompanySize(job, detail);
      if (!scale.ok) return scale;
      const distance = filterBossHomeDistance(job, detail);
      if (!distance.ok) return distance;
    }

    const platformSkip = adapter.shouldSkip?.(job, detail);
    if (platformSkip?.skip) {
      if (!(followUpCandidate && /详情接口显示已沟通/.test(platformSkip.reason || ""))) {
        return { ok: false, reason: platformSkip.reason };
      }
    }

    const includeDesc = splitKeywords(config.includeDescriptionKeywords);
    const excludeDescRaw = normalizeKeywordEntries(config.excludeDescriptionKeywords);
    if (includeDesc.length || excludeDescRaw.length) {
      if (adapter.id === "boss" && !getGreetingJD(detail))
        return { ok: false, reason: "无法读取完整岗位详情，不能确认关键词条件" };
      const text = fuzzyText(job, detail);
      if (!textHasInclude(text, includeDesc))
        return { ok: false, reason: "岗位详情不包含指定关键词" };
      if (!includeDesc.length && excludeDescRaw.length) {
        const descText = fuzzyTextParts(job, detail).join("\n");
        const matchedDesc = findEffectiveDescriptionExclusion(
          descText,
          excludeDescRaw,
          config.excludeDescriptionSmartContext === true,
        );
        if (matchedDesc) {
          return { ok: false, reason: `岗位详情命中排除关键词「${matchedDesc}」` };
        }
      }
    }

    return { ok: true, reason: "", ...(followUpCandidate ? { followUpCandidate: true } : {}) };
  }

  function formatJob(job) {
    const title = normalizeText(job?.jobName) || "未知职位";
    const company = normalizeText(job?.brandName) || "未知公司";
    const salary = normalizeText(job?.salaryDesc);
    return `${title} - ${company}${salary ? ` - ${salary}` : ""}`;
  }

  function isGreetingPreviewRun(adapter) {
    return adapter?.id === "boss" && config.bossPersonalizedGreeting && config.bossGreetingPreviewOnly;
  }
