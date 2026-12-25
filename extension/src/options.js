import { normalizeExtension, normalizeHost, parseRules } from "./rules.js";
import { evaluateDownload } from "./interceptor.js";
import { describeIgnoredReason } from "./reasons.js";
import { isDownloadableMagnet, isMagnetUrl } from "./links.js";

const $ = (id) => document.getElementById(id);
const fields = ["allowHosts", "blockHosts", "extensions", "snifferHosts", "customMediaDomains"];

const EXTENSION_PRESETS = {
  installer: { label: "安装包", exts: ["exe", "msi", "apk", "dmg", "deb", "rpm", "pkg"] },
  archive: { label: "压缩包", exts: ["zip", "rar", "7z", "tar", "gz", "bz2", "xz", "tgz"] },
  media: { label: "音视频", exts: ["mp4", "mkv", "mov", "webm", "avi", "mp3", "flac", "m4a", "wav"] },
  image: { label: "系统镜像", exts: ["iso", "img", "vhd", "vhdx", "ova", "qcow2"] },
};

function syncExtensionPresetChips() {
  const container = $("extensionPresets");
  const textarea = $("extensions");
  if (!container || !textarea) return;
  const currentSet = new Set(parseRules(textarea.value, normalizeExtension).values);
  container.querySelectorAll(".preset-chip[data-preset]").forEach((btn) => {
    const preset = EXTENSION_PRESETS[btn.dataset.preset];
    if (!preset) return;
    const allPresent = preset.exts.every((ext) => currentSet.has(ext));
    btn.classList.toggle("applied", allPresent);
    btn.setAttribute("aria-pressed", allPresent ? "true" : "false");
  });
}

function appendExtensionPreset(presetKey) {
  const preset = EXTENSION_PRESETS[presetKey];
  const textarea = $("extensions");
  if (!preset || !textarea) return;
  const { values, invalid } = parseRules(textarea.value, normalizeExtension);
  const existing = new Set(values);
  const added = [];
  for (const ext of preset.exts) {
    if (!existing.has(ext)) {
      existing.add(ext);
      values.push(ext);
      added.push(ext);
    }
  }
  const mergedLines = [...values, ...invalid];
  textarea.value = mergedLines.join("\n");
  validateLive();
  syncExtensionPresetChips();
  if (added.length) {
    showMessage(`已追加「${preset.label}」预设（新增 ${added.length} 项），点击「保存规则」生效。`, false);
  } else {
    showMessage(`「${preset.label}」预设中的扩展名已全部包含。`, false);
  }
}

function showMessage(text, error = false) {
  $("message").textContent = text;
  $("message").classList.toggle("error", error);
}

function render(settings) {
  for (const field of fields) {
    if (field in settings) $(field).value = (settings[field] || []).join("\n");
  }
  // 磁力接管开关：默认开启（与 background.js defaults 保持一致）。
  // 导入的规则文件可能不含此字段——仅在字段存在时更新开关状态，
  // 避免导入旧版规则文件时把用户已关闭的开关在界面上错误地显示为开启。
  if ("interceptMagnet" in settings) {
    $("interceptMagnet").checked = settings.interceptMagnet !== false;
  }
  syncExtensionPresetChips();
}

function collect() {
  const allowHosts = parseRules($("allowHosts").value, normalizeHost);
  const blockHosts = parseRules($("blockHosts").value, normalizeHost);
  const extensions = parseRules($("extensions").value, normalizeExtension);
  const snifferHosts = parseRules($("snifferHosts").value, normalizeHost);
  const customMediaDomains = parseRules($("customMediaDomains").value, normalizeHost);
  const invalid = [...allowHosts.invalid, ...blockHosts.invalid, ...extensions.invalid, ...snifferHosts.invalid, ...customMediaDomains.invalid];
  if (invalid.length) throw new Error(`以下规则格式无效：${invalid.slice(0, 5).join("、")}`);
  return {
    allowHosts: allowHosts.values, blockHosts: blockHosts.values, extensions: extensions.values,
    snifferHosts: snifferHosts.values, customMediaDomains: customMediaDomains.values,
  };
}

function parseImportedRules(payload) {
  if (payload?.schema_version !== 1) throw new Error("不支持此规则文件版本");
  const rules = {};
  for (const field of fields) {
    if (!(field in payload)) continue;
    const entries = payload[field];
    if (!Array.isArray(entries) || entries.some((entry) => typeof entry !== "string")) {
      throw new Error("规则列表格式无效，请检查导入的 JSON 文件");
    }
    const normalize = field === "extensions" ? normalizeExtension : normalizeHost;
    const { values, invalid } = parseRules(entries.join("\n"), normalize);
    if (invalid.length) throw new Error(`以下规则格式无效：${invalid.slice(0, 5).join("、")}`);
    rules[field] = values;
  }
  if ("interceptMagnet" in payload) {
    if (typeof payload.interceptMagnet !== "boolean") throw new Error("磁力接管规则格式无效");
    rules.interceptMagnet = payload.interceptMagnet;
  }
  if (!Object.keys(rules).length) throw new Error("文件中没有可导入的规则");
  return rules;
}

/// 逐字段解析（不抛错），供即时校验展示无效行。
function inspectField(fieldId, normalize) {
  return parseRules($(fieldId).value, normalize);
}

render(await chrome.storage.local.get([...fields, "interceptMagnet"]));

// ---- 即时校验（P3-18）：输入停顿 300ms 后逐字段标出无效条目 ----
// 此前只有点"保存规则"才报错；即时反馈让用户在离开输入框前就能改正。
let validateTimer = 0;
function validateLive() {
  const checks = [
    ["allowHosts", normalizeHost, "allowHostsHint"],
    ["blockHosts", normalizeHost, "blockHostsHint"],
    ["extensions", normalizeExtension, "extensionsHint"],
    ["snifferHosts", normalizeHost, "snifferHostsHint"],
    ["customMediaDomains", normalizeHost, "customMediaDomainsHint"],
  ];
  for (const [fieldId, normalize, hintId] of checks) {
    const { values, invalid } = inspectField(fieldId, normalize);
    const hint = $(hintId);
    if (!hint) continue;
    if (invalid.length) {
      hint.textContent = `请在保存前修正：${invalid.slice(0, 4).join("、")}${invalid.length > 4 ? " 等" : ""}`;
      hint.classList.remove("hidden", "ok");
      hint.classList.add("bad");
    } else if (values.length) {
      hint.textContent = `已识别 ${values.length} 条有效规则`;
      hint.classList.remove("hidden", "bad");
      hint.classList.add("ok");
    } else {
      hint.classList.add("hidden");
    }
  }
}
for (const fieldId of fields) {
  $(fieldId).addEventListener("input", () => {
    clearTimeout(validateTimer);
    validateTimer = setTimeout(() => {
      validateLive();
      if (fieldId === "extensions") syncExtensionPresetChips();
    }, 300);
  });
}
const extensionPresetsEl = $("extensionPresets");
if (extensionPresetsEl) {
  extensionPresetsEl.addEventListener("click", (event) => {
    const btn = event.target.closest?.(".preset-chip[data-preset]");
    if (!btn) return;
    appendExtensionPreset(btn.dataset.preset);
  });
}
validateLive();
syncExtensionPresetChips();

// 磁力接管开关即时保存（独立于下方"保存规则"按钮的域名/类型规则）。
$("interceptMagnet").onchange = async (event) => {
  const toggle = event.target;
  toggle.disabled = true;
  try {
    await chrome.storage.local.set({ interceptMagnet: toggle.checked });
    showMessage(toggle.checked ? "已开启磁力链接接管。" : "已关闭磁力链接接管，将使用浏览器默认处理。", false);
  } catch {
    toggle.checked = !toggle.checked;
    showMessage("磁力接管设置未保存，请重试。", true);
  } finally {
    toggle.disabled = false;
  }
};

// ---- 规则测试器（P3-18）----
// 复用 evaluateDownload 的完整判定链（含站点记忆、大小/类型/主机规则），
// 纯本地模拟，不发起网络请求。输入框回车同样触发。
async function runRuleTest() {
  const resultEl = $("testResult");
  const url = $("testUrl").value.trim();
  resultEl.className = "";
  if (isMagnetUrl(url)) {
    if (!isDownloadableMagnet(url)) {
      resultEl.textContent = `✗ 不会被接管：${describeIgnoredReason("invalid-magnet")}`;
      resultEl.classList.add("bad");
      return;
    }
    let settings;
    try {
      settings = await chrome.storage.local.get({ intercept: true, bypassUntil: 0 });
    } catch {
      resultEl.textContent = "无法读取当前接管设置，请重试";
      resultEl.classList.add("bad");
      return;
    }
    if (!settings.intercept) {
      resultEl.textContent = `✗ 不会被接管：${describeIgnoredReason("disabled")}`;
      resultEl.classList.add("bad");
    } else if (!$("interceptMagnet").checked) {
      resultEl.textContent = `✗ 不会被接管：${describeIgnoredReason("magnet-disabled")}`;
      resultEl.classList.add("bad");
    } else if (Date.now() < Number(settings.bypassUntil || 0)) {
      resultEl.textContent = `✗ 不会被接管：${describeIgnoredReason("bypass")}`;
      resultEl.classList.add("bad");
    } else {
      resultEl.textContent = "✓ 会被猫步下载器接管（磁力链接）";
      resultEl.classList.add("ok");
    }
    return;
  }
  if (!/^https?:\/\//i.test(url)) {
    resultEl.textContent = "请输入以 http://、https:// 或 magnet: 开头的链接";
    resultEl.classList.add("bad");
    return;
  }
  let rules;
  try {
    rules = collect();
  } catch {
    resultEl.textContent = "当前规则中有无效条目，请先修正后再测试";
    resultEl.classList.add("bad");
    return;
  }
  let settings;
  try {
    settings = await chrome.storage.local.get({ intercept: true, bypassUntil: 0, minSizeMb: 0, siteChoices: {} });
  } catch {
    resultEl.textContent = "无法读取当前接管设置，请重试";
    resultEl.classList.add("bad");
    return;
  }
  let filename = $("testFile").value.trim();
  if (!filename) {
    try { filename = new URL(url).pathname.split("/").pop() || ""; } catch { filename = ""; }
  }
  const sizeMb = Math.max(0, Number($("testSize").value) || 0);
  const decision = evaluateDownload(
    {
      url,
      finalUrl: url,
      filename,
      totalBytes: Math.round(sizeMb * 1024 * 1024),
      state: "in_progress",
      paused: false,
      bytesReceived: 0,
    },
    { ...settings, ...rules },
    "rule-tester",
  );
  if (decision.eligible) {
    resultEl.textContent = "✓ 会被猫步下载器接管";
    resultEl.classList.add("ok");
  } else {
    resultEl.textContent = `✗ 不会被接管：${describeIgnoredReason(decision.reason, settings.minSizeMb)}`;
    resultEl.classList.add("bad");
  }
}
$("runTest").onclick = runRuleTest;
$("testUrl").addEventListener("keydown", (event) => {
  if (event.key === "Enter") runRuleTest();
});

let isDirty = false;
function setDirty(next) {
  isDirty = Boolean(next);
}
window.addEventListener("beforeunload", (event) => {
  if (!isDirty) return;
  event.preventDefault();
  event.returnValue = "";
});
document.addEventListener("keydown", (event) => {
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
    event.preventDefault();
    $("saveRules")?.click();
  }
});
for (const id of [...fields, "interceptMagnet"]) {
  const el = $(id);
  if (el) el.addEventListener(id === "interceptMagnet" ? "change" : "input", () => setDirty(true));
}

$("saveRules").onclick = async () => {
  try {
    const rules = collect();
    await chrome.storage.local.set(rules);
    render(rules);
    setDirty(false);
    showMessage("规则已保存，新下载会立即使用。", false);
  } catch (error) { showMessage(error.message || String(error), true); }
};

$("exportRules").onclick = () => {
  try {
    const blob = new Blob([JSON.stringify({ schema_version: 1, ...collect(), interceptMagnet: $("interceptMagnet").checked }, null, 2)], { type: "application/json" });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = "maobu-extension-rules.json";
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1_000);
    showMessage("规则已导出。", false);
  } catch (error) { showMessage(error.message || String(error), true); }
};

$("importRules").onclick = () => $("importFile").click();
$("importFile").onchange = async (event) => {
  const [file] = event.target.files || [];
  if (!file) return;
  try {
    if (file.size > 1024 * 1024) throw new Error("规则文件不能超过 1 MB");
    const rules = parseImportedRules(JSON.parse(await file.text()));
    await chrome.storage.local.set(rules);
    render(rules);
    setDirty(false);
    validateLive();
    showMessage("规则已导入并保存。", false);
  } catch (error) { showMessage(error.message || String(error), true); }
  event.target.value = "";
};
