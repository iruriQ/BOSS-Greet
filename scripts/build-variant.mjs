// 私人数据只在显式 --personal 构建时进入 dist-private，普通构建不读取私人文件。
export function applyBuildVariant(header, config, profile = null) {
  if (profile === null) return { header, config };
  if (typeof profile.intro !== "string" || typeof profile.profile !== "string" || !profile.profile.trim()) {
    throw new Error("candidate.private.json 需要 intro 和非空 profile 字符串");
  }
  const replaceRequired = (source, marker, value) => {
    if (!source.includes(marker)) throw new Error(`构建标记缺失：${marker}`);
    return source.replace(marker, () => value);
  };
  header = replaceRequired(header, "// @name         BOSS 岗位定制招呼助手\n", "// @name         BOSS 岗位定制招呼助手（个人副本）\n");
  header = replaceRequired(header, "local.boss-auto-apply.custom", "local.boss-auto-apply.personal-copy");
  // 既有个人副本只在 BOSS、猎聘、智联运行，修复更新不追加其他网站范围。
  header = header.replace(/^\/\/ @match\s+https:\/\/(?:we\.51job\.com\/pc\/search\*|(?:www|resume)\.shixiseng\.com\/interns\*)\n/gm, "");
  config = replaceRequired(config, 'const APP_ID = "boss-auto-apply-custom"; // @build-identity', 'const APP_ID = "boss-auto-apply-personal-copy"; // @build-identity');
  config = replaceRequired(config, "const PERSONAL_BUILD = false; // @build-variant", "const PERSONAL_BUILD = true; // @build-variant");
  config = replaceRequired(config,
    'const DEFAULT_CANDIDATE = { intro: "", profile: "" }; // @personal-profile',
    `const DEFAULT_CANDIDATE = ${JSON.stringify({ intro: profile.intro, profile: profile.profile, experience: typeof profile.experience === "string" ? profile.experience : "" })}; // @personal-profile`);
  const service = profile.service || {};
  config = replaceRequired(config,
    'const DEFAULT_AI_SERVICE = { endpoint: "", model: "", httpOrigin: "" }; // @personal-service',
    `const DEFAULT_AI_SERVICE = ${JSON.stringify({ endpoint: service.endpoint || "", model: service.model || "", httpOrigin: service.httpOrigin || "" })}; // @personal-service`);
  const workflows = profile.aiWorkflows || [];
  const footer = profile.greetingFooter ?? "";
  if (typeof footer !== "string" || Array.from(footer).length > 120 || /[\u0000-\u001f\u007f\u200b-\u200f\ufffd]/.test(footer)) {
    throw new Error("私人话术结尾须为不超过 120 字的单行文字");
  }
  config = replaceRequired(config, 'const PERSONAL_GREETING_FOOTER = ""; // @personal-greeting-footer',
    `const PERSONAL_GREETING_FOOTER = ${JSON.stringify(footer.trim())}; // @personal-greeting-footer`);
  const followUpText = profile.unreadFollowUpText ?? "";
  if (typeof followUpText !== "string" || Array.from(followUpText).length > 500 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u200b-\u200f\ufffd]/.test(followUpText)) {
    throw new Error("私人未读复联文案须为不超过 500 字的有效文字");
  }
  config = replaceRequired(config, 'const PERSONAL_UNREAD_FOLLOWUP_TEXT = ""; // @personal-unread-followup',
    `const PERSONAL_UNREAD_FOLLOWUP_TEXT = ${JSON.stringify(followUpText.trim())}; // @personal-unread-followup`);
  if (!Array.isArray(workflows) || workflows.length > 10 || workflows.some(item =>
    !item || typeof item.text !== "string" || !item.text.trim() || item.text.length > 2000 ||
    !Array.isArray(item.matchTerms) || item.matchTerms.length > 30 ||
    item.matchTerms.some(term => typeof term !== "string" || !term.trim() || term.length > 40))) {
    throw new Error("私人 AI 工作流需要有效正文和岗位匹配词");
  }
  config = replaceRequired(config, 'const PERSONAL_AI_WORKFLOWS = []; // @personal-ai-workflows',
    `const PERSONAL_AI_WORKFLOWS = ${JSON.stringify(workflows.map(item => ({
      text: item.text.trim(), matchTerms: item.matchTerms.map(term => term.trim()), fallback: item.fallback === true,
    })))}; // @personal-ai-workflows`);
  return { header, config };
}
