// =====================================================================
  // 通用工具
  // =====================================================================

  function getPageWindow() {
    try {
      if (typeof unsafeWindow !== "undefined" && unsafeWindow) {
        return unsafeWindow;
      }
    } catch (error) {
      // ignore
    }
    return window;
  }

  function getPageGlobal(name) {
    try {
      const pageWindow = getPageWindow();
      if (pageWindow && pageWindow[name] !== undefined) return pageWindow[name];
    } catch (error) {
      // ignore
    }
    try {
      return window[name];
    } catch (error) {
      return undefined;
    }
  }

  function getCookie(name) {
    const escapedName = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const match = document.cookie.match(
      new RegExp(`(?:^|; )${escapedName}=([^;]*)`),
    );
    return match ? decodeURIComponent(match[1]) : "";
  }

  let timerWorker = null;
  let timerWorkerFailed = false;
  let timerSeq = 0;
  const timerResolvers = new Map();

  function getTimerWorker() {
    if (timerWorker || timerWorkerFailed) return timerWorker;
    if (
      typeof window === "undefined" ||
      typeof window.Worker !== "function" ||
      typeof Blob !== "function" ||
      typeof URL === "undefined" ||
      typeof URL.createObjectURL !== "function"
    ) {
      timerWorkerFailed = true;
      return null;
    }
    try {
      const blob = new Blob(
        ["self.onmessage=function(e){var d=e.data;setTimeout(function(){self.postMessage(d.id);},d.ms);};"],
        { type: "application/javascript" },
      );
      const url = URL.createObjectURL(blob);
      const worker = new window.Worker(url);
      try { URL.revokeObjectURL(url); } catch (_) {}
      worker.onmessage = (event) => {
        const resolve = timerResolvers.get(event.data);
        if (resolve) {
          timerResolvers.delete(event.data);
          resolve();
        }
      };
      worker.onerror = () => {
        timerWorkerFailed = true;
        timerWorker = null;
        for (const [id, resolve] of timerResolvers.entries()) {
          timerResolvers.delete(id);
          resolve();
        }
      };
      timerWorker = worker;
    } catch (_) {
      timerWorkerFailed = true;
    }
    return timerWorker;
  }

  function sleep(ms) {
    const delay = Math.max(0, Number(ms) || 0);
    const worker = getTimerWorker();
    if (worker && delay >= 50) {
      return new Promise((resolve) => {
        const id = ++timerSeq;
        timerResolvers.set(id, resolve);
        worker.postMessage({ id, ms: delay });
      });
    }
    return new Promise((resolve) => window.setTimeout(resolve, delay));
  }

  function randomBetween(min, max) {
    if (max <= min) return min;
    return min + Math.random() * (max - min);
  }

  async function sleepHumanDelay() {
    const seconds = randomBetween(config.delayMinSec, config.delayMaxSec);
    await sleep(seconds * 1000);
  }

  function normalizeText(value) {
    return String(value || "")
      .replace(/\s+/g, " ")
      .trim();
  }

  function splitKeywords(value) {
    return normalizeKeywordEntries(value).map(item => item.toLowerCase());
  }

  function textHasAny(text, keywords) {
    const normalized = normalizeText(text).toLowerCase();
    return keywords.some((keyword) => normalized.includes(keyword));
  }

  function textHasInclude(text, keywords) {
    if (keywords.length === 0) return true;
    return textHasAny(text, keywords);
  }

  const SUPPORT_ROLE_TITLE_RE = /(?:助理|支持|运营|内勤|文员)/;
  const ASSISTANT_ROLE_TITLE_RE = /助理/;
  const PROTECTABLE_SALES_KEYWORD_RE =
    /^(?:销售|销售岗|销售类|销售代表|客户销售|大客户销售|渠道销售|bd|商务bd|商务拓展|拓展)$/i;
  const PROTECTABLE_MANAGEMENT_KEYWORD_RE = /^(?:经理|主管|总监|总经理)$/i;
  const DESC_INSURANCE_BENEFIT_BEFORE_RE =
    /(?:社会|商业|补充|医疗|意外|团体|养老|工伤|生育|失业|雇主责任|人身|重大疾病|大病|员工|法定|全额|足额|缴纳|购买|提供|享有|包含|配套|五险|六险|七险)[^，,。！？；;!\?\n\r]{0,6}$/;
  const DESC_INSURANCE_BENEFIT_AFTER_RE = /^(?:齐全|福利|保障|补贴|补助)/;
  const DESC_CLAUSE_SPLIT_RE = /[，,。！？；;!\?\n\r/／|｜+＋（）()【】\[\]：:]+/;
  const DESC_STRONG_NEGATION_RE =
    /(?:不做|不涉及|不需要|不要求|不含|不偏|无需|无须|不必|不用|不是|并非|绝非|没有)([^，,。！？；;!\?\n\r]{0,9})$/;
  const DESC_SHORT_NEGATION_RE =
    /(?:(?:^|[^除是莫])非|(?:^|[^有])无)([^，,。！？；;!\?\n\r]{0,2})$/;
  const DESC_NEGATION_BREAK_RE =
    /(?:但|但是|不过|然而|却|需|需要|要求|负责|承担|主要|独立|高|责|经验|比|限|论)/;
  const DESC_COLLAB_PREFIX_RE =
    /(?:配合|协助|对接|支持|服务|协同|辅助|支撑|赋能)([^，,。！？；;!\?\n\r]{0,4})$/;
  const DESC_FOR_TEAM_PREFIX_RE = /(?:为|向|给)([^，,。！？；;!\?\n\r]{0,3})$/;
  const DESC_SUPPORT_ACTION_AFTER_RE =
    /^(?:团队|部门|同事|人员)?[^，,。！？；;!\?\n\r]{0,4}(?:提供)?(?:支持|服务|协助|配合|整理|跟进|对接|支撑|赋能|数据|合同|资料)/;

  function isProtectableSalesKeyword(keyword) {
    return PROTECTABLE_SALES_KEYWORD_RE.test(normalizeText(keyword));
  }

  function isProtectableManagementKeyword(keyword) {
    return PROTECTABLE_MANAGEMENT_KEYWORD_RE.test(normalizeText(keyword));
  }

  function textContainsKeywordWithBoundary(lowerText, needle) {
    if (!needle) return false;
    const asciiBoundary = /^[a-z0-9]+$/i.test(needle);
    if (!asciiBoundary) return lowerText.includes(needle);
    let pos = lowerText.indexOf(needle);
    while (pos !== -1) {
      const prevChar = pos > 0 ? lowerText[pos - 1] : "";
      const nextChar = pos + needle.length < lowerText.length ? lowerText[pos + needle.length] : "";
      if (!isAsciiWordChar(prevChar) && !isAsciiWordChar(nextChar)) return true;
      pos = lowerText.indexOf(needle, pos + 1);
    }
    return false;
  }

  function findEffectiveTitleExclusion(title, keywords, protectSupport = false) {
    const normalizedTitle = normalizeText(title);
    const lowerTitle = normalizedTitle.toLowerCase();
    const isSupportRole = Boolean(protectSupport) && SUPPORT_ROLE_TITLE_RE.test(normalizedTitle);
    const isAssistantRole = Boolean(protectSupport) && ASSISTANT_ROLE_TITLE_RE.test(normalizedTitle);
    for (const word of keywords) {
      const needle = normalizeText(word).toLowerCase();
      if (!textContainsKeywordWithBoundary(lowerTitle, needle)) continue;
      if (isSupportRole && isProtectableSalesKeyword(word)) continue;
      if (isAssistantRole && isProtectableManagementKeyword(word)) continue;
      return word;
    }
    return "";
  }

  function isAsciiWordChar(ch) {
    return Boolean(ch) && /[a-z0-9]/i.test(ch);
  }

  function isIgnoredDescriptionMatch(clause, index, needle, rawKeyword) {
    const before = clause.slice(0, index).trim();
    const after = clause.slice(index + needle.length).trim();

    const strongNeg = DESC_STRONG_NEGATION_RE.exec(before);
    if (strongNeg && !DESC_NEGATION_BREAK_RE.test(strongNeg[1])) return true;

    const shortNeg = DESC_SHORT_NEGATION_RE.exec(before);
    if (shortNeg && !DESC_NEGATION_BREAK_RE.test(shortNeg[1])) return true;

    if (needle === "保险" && (DESC_INSURANCE_BENEFIT_BEFORE_RE.test(before) || DESC_INSURANCE_BENEFIT_AFTER_RE.test(after))) {
      return true;
    }

    if (isProtectableSalesKeyword(rawKeyword)) {
      if (new RegExp(`^${SUPPORT_ROLE_TITLE_RE.source}`).test(after)) return true;
      const collab = DESC_COLLAB_PREFIX_RE.exec(before);
      if (collab && !DESC_NEGATION_BREAK_RE.test(collab[1])) return true;
      const forTeam = DESC_FOR_TEAM_PREFIX_RE.exec(before);
      if (forTeam && !DESC_NEGATION_BREAK_RE.test(forTeam[1]) && DESC_SUPPORT_ACTION_AFTER_RE.test(after)) {
        return true;
      }
    }
    return false;
  }

  function findEffectiveDescriptionExclusion(text, keywords, smartContext = false) {
    const rawText = String(text || "");
    if (!smartContext) {
      const normalized = normalizeText(rawText).toLowerCase();
      return keywords.find((word) => {
        const needle = normalizeText(word).toLowerCase();
        return Boolean(needle) && normalized.includes(needle);
      }) || "";
    }

    const clauses = rawText
      .split(DESC_CLAUSE_SPLIT_RE)
      .map((clause) => normalizeText(clause).toLowerCase())
      .filter(Boolean);

    for (const word of keywords) {
      const needle = normalizeText(word).toLowerCase();
      if (!needle) continue;
      const asciiBoundary = /^[a-z0-9]+$/i.test(needle);
      for (const clause of clauses) {
        let pos = clause.indexOf(needle);
        while (pos !== -1) {
          const prevChar = pos > 0 ? clause[pos - 1] : "";
          const nextChar = pos + needle.length < clause.length ? clause[pos + needle.length] : "";
          const boundaryOk = !asciiBoundary || (!isAsciiWordChar(prevChar) && !isAsciiWordChar(nextChar));
          if (boundaryOk && !isIgnoredDescriptionMatch(clause, pos, needle, word)) {
            return word;
          }
          pos = clause.indexOf(needle, pos + 1);
        }
      }
    }
    return "";
  }

  function fuzzyTextParts(job, detail) {
    return [
      job.jobName,
      job.brandName,
      job.salaryDesc,
      job.cityName,
      job.areaDistrict,
      job.businessDistrict,
      job.brandScaleName,
      job.brandIndustry,
      job.filterText,
      Array.isArray(job.jobLabels) ? job.jobLabels.join(" ") : job.jobLabels,
      Array.isArray(job.skills) ? job.skills.join(" ") : job.skills,
      detail?.postDescription || getGreetingJD(detail),
      detail?.address,
      detail?.activeTimeDesc,
    ]
      .map(normalizeText)
      .filter(Boolean);
  }

  function fuzzyText(job, detail) {
    return fuzzyTextParts(job, detail).join(" ");
  }

  function toHttps(url) {
    return String(url || "").replace(/^http:\/\//i, "https://");
  }

  function isElementVisible(element) {
    if (
      !element ||
      typeof element !== "object" ||
      typeof element.getClientRects !== "function"
    ) {
      return false;
    }
    try {
      if (!element.getClientRects().length) return false;
      const rect = element.getBoundingClientRect();
      // 过滤掉 1px 视觉隐藏节点，避免把预渲染/读屏文本误判为弹窗。
      if (rect.width < 2 && rect.height < 2) return false;
      if (typeof element.checkVisibility === "function") {
        try {
          if (
            !element.checkVisibility({
              checkOpacity: true,
              checkVisibilityCSS: true,
            })
          ) {
            return false;
          }
        } catch (error) {
          // ignore
        }
      }
      const style = window.getComputedStyle(element);
      return (
        style.display !== "none" &&
        style.visibility !== "hidden" &&
        Number(style.opacity || 1) > 0
      );
    } catch (error) {
      return true;
    }
  }

  function isDisabled(element) {
    if (!element) return true;
    if (element.disabled) return true;
    if (element.hasAttribute("disabled")) return true;
    if (element.getAttribute("aria-disabled") === "true") return true;
    return /(^|[\s-])(disabled|disable|is-disabled|is-disable)([\s-]|$)/.test(
      String(element.className || ""),
    );
  }

  function hasVisibleLoginSurface() {
    const selectors = [
      "iframe[src*='passport']",
      "iframe[src*='login']",
      ".passport-login",
      ".login-dialog",
      ".login-modal",
      "#loginname",
      ".login-submit-btn",
      // 智联新版左右分栏页的登录遮罩
      ".job-list-login-gate",
      ".job-list-login-gate__btn",
    ];
    return selectors.some((selector) =>
      Array.from(document.querySelectorAll(selector)).some(isElementVisible),
    );
  }

  function pickDomText(root, selectors) {
    for (const selector of selectors) {
      const element = root.querySelector(selector);
      const text = normalizeText(
        element?.innerText || element?.textContent || "",
      );
      if (text) return text;
    }
    return "";
  }

  function pickDomAttr(root, selectors, attr) {
    for (const selector of selectors) {
      const element = root.querySelector(selector);
      const value = normalizeText(element?.getAttribute(attr) || "");
      if (value) return value;
    }
    return "";
  }

  function pickFirstString(obj, keys) {
    for (const key of keys) {
      const value = getDeepValue(obj, key);
      if (value !== undefined && value !== null && String(value).trim() !== "")
        return String(value).trim();
    }
    return "";
  }

  function pickBoolean(obj, keys) {
    for (const key of keys) {
      const value = getDeepValue(obj, key);
      if (typeof value === "boolean") return value;
      if (value === 0 || value === 1) return Boolean(value);
      if (value === "true") return true;
      if (value === "false") return false;
    }
    return undefined;
  }

  function getDeepValue(obj, wantedKey) {
    if (!obj || typeof obj !== "object") return undefined;
    if (Object.prototype.hasOwnProperty.call(obj, wantedKey))
      return obj[wantedKey];

    const queue = [obj];
    const seen = new WeakSet();
    let depthGuard = 0;
    while (queue.length && depthGuard < 120) {
      depthGuard += 1;
      const current = queue.shift();
      if (!current || typeof current !== "object" || seen.has(current))
        continue;
      seen.add(current);
      if (Object.prototype.hasOwnProperty.call(current, wantedKey))
        return current[wantedKey];
      for (const value of Object.values(current).slice(0, 40)) {
        if (value && typeof value === "object") queue.push(value);
      }
    }
    return undefined;
  }

  function findObjectByPredicate(seedList, predicate, maxDepth = 5) {
    const queue = (seedList || [])
      .filter(Boolean)
      .map((value) => ({ value, depth: 0 }));
    const seen = new WeakSet();

    while (queue.length) {
      const { value, depth } = queue.shift();
      if (!value || typeof value !== "object") continue;
      if (seen.has(value)) continue;
      seen.add(value);

      if (predicate(value)) return value;
      if (depth >= maxDepth) continue;

      for (const child of Object.values(value).slice(0, 60)) {
        if (child && typeof child === "object") {
          queue.push({ value: child, depth: depth + 1 });
        }
      }
    }
    return null;
  }

  function collectCardsBySelectors(
    selectors,
    { preferVisible = true, firstNonEmpty = false } = {},
  ) {
    const rawElements = [];

    if (firstNonEmpty) {
      // 猎聘/智联使用“首个命中即停”，避免宽泛兜底选择器把侧栏推荐卡片混进来。
      for (const selector of selectors) {
        const nodes = Array.from(document.querySelectorAll(selector));
        if (nodes.length) {
          rawElements.push(...nodes);
          break;
        }
      }
    } else {
      const seen = new Set();
      for (const selector of selectors) {
        for (const item of document.querySelectorAll(selector)) {
          if (!seen.has(item)) {
            seen.add(item);
            rawElements.push(item);
          }
        }
      }
    }

    const result = rawElements.filter(
      (item) =>
        !rawElements.some((other) => other !== item && other.contains(item)),
    );

    if (!preferVisible) return result;
    const visible = result.filter(isElementVisible);
    return visible.length ? visible : result;
  }

  function collectVisibleText(selectors, extraFilter) {
    const roots = [];
    const seenText = new Set();
    for (const selector of selectors) {
      for (const element of document.querySelectorAll(selector)) {
        if (!isElementVisible(element)) continue;
        const text = normalizeText(
          element.innerText || element.textContent || "",
        );
        if (!text || text.length > 2000) continue;
        if (extraFilter && !extraFilter(text, element)) continue;
        if (seenText.has(text)) continue;
        seenText.add(text);
        roots.push({ element, text });
      }
    }
    return roots;
  }

  function findButtonByText(root, labels) {
    if (!root) return null;
    const nodes = root.querySelectorAll("button, a, [role='button']");
    let fallback = null;
    for (const node of nodes) {
      if (isDisabled(node) || !isElementVisible(node)) continue;
      const text = normalizeText(node.innerText || node.textContent || "");
      if (!text) continue;
      if (labels.some((label) => text === label)) return node;
      if (!fallback && labels.some((label) => text.includes(label)))
        fallback = node;
    }
    return fallback;
  }

  function installPopupWatch() {
    const opened = [];
    const targetWindow = getPageWindow();
    const originalOpen = targetWindow.open;
    let restored = false;

    const restore = () => {
      if (restored) return;
      restored = true;
      try {
        targetWindow.open = originalOpen;
      } catch (error) {
        // ignore
      }
    };

    try {
      targetWindow.open = function patchedOpen(...args) {
        try {
          const popup = originalOpen.apply(this, args);
          if (popup) opened.push(popup);
          return popup;
        } catch (error) {
          return null;
        }
      };
    } catch (error) {
      // ignore
    }

    return {
      opened,
      restore,
      closeAll() {
        for (const popup of opened) {
          try {
            popup.close();
          } catch (error) {
            // ignore
          }
        }
      },
    };
  }

  function isLimitText(text) {
    const normalized = normalizeText(text);
    if (!normalized) return false;
    return /今日.*(投递|申请|沟通).*(上限|已达|用完|超过)|(投递|申请|沟通).*(次数|数量).*(上限|已达|用完)|已达.*(上限|限制)|上限.*次|操作(过于)?频繁|请求频繁|访问频繁|非会员|开通会员|升级会员/.test(
      normalized,
    );
  }

  function isLoginOrVerifyText(text) {
    const normalized = normalizeText(text);
    if (!normalized) return false;
    return /请先登录|登录后|扫码登录|验证码|安全验证|身份验证|异常登录|登录异常|环境.*异常|异地登录|账号.*异常|行为异常|临时封禁|封禁/.test(
      normalized,
    );
  }

  function isResumeIssueText(text) {
    const normalized = normalizeText(text);
    if (!normalized) return false;
    return /完善简历|创建简历|上传简历|简历.*(不完整|未通过)|附件.*(未通过|异常)|请选择简历/.test(
      normalized,
    );
  }
