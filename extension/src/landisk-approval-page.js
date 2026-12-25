const id = decodeURIComponent(location.hash.slice(1));
const status = document.getElementById("status");
const accept = document.getElementById("accept");
const decline = document.getElementById("decline");
let countdownTimer = 0;
function stopCountdown() {
  clearInterval(countdownTimer);
  countdownTimer = 0;
}
async function choose(accepted, event) {
  if (event && !event.isTrusted) return;
  stopCountdown();
  accept.disabled = decline.disabled = true;
  try {
    const result = await chrome.runtime.sendMessage({ type: "landisk-approval-choice", id, accepted });
    if (!result?.ok) { status.textContent = result?.error || "确认失败，请返回网页重新下载"; }
  } catch { status.textContent = "扩展连接已断开，请使用网页下载"; }
}
accept.addEventListener("click", (event) => void choose(true, event));
decline.addEventListener("click", (event) => void choose(false, event));
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && !decline.disabled) {
    event.preventDefault();
    void choose(false, event);
  }
});
try {
  const details = await chrome.runtime.sendMessage({ type: "landisk-approval-details", id });
  if (!details?.ok) throw new Error(details?.error || "请求已失效");
  const totalCount = Number(details.result.fileCount) || 0;
  document.getElementById("summary").textContent = `${details.result.fileName}（${totalCount} 个文件）`;
  document.getElementById("origin").textContent = details.result.origin;
  const shown = details.result.files || [];
  for (const file of shown) {
    const item = document.createElement("li");
    item.textContent = file;
    document.getElementById("files").append(item);
  }
  const omitted = Math.max(0, totalCount - shown.length);
  if (omitted > 0) {
    const more = document.createElement("li");
    more.textContent = `……及其他 ${omitted} 个文件`;
    more.style.opacity = "0.75";
    document.getElementById("files").append(more);
  }
  const deadline = Date.now() + Math.max(1000, Number(details.result.timeoutMs) || 45_000);
  const updateTimer = () => {
    const secs = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
    status.textContent = secs > 0 ? `请在 ${secs} 秒内确认（超时自动拒绝，按 Esc 拒绝）` : "确认已超时";
    if (secs <= 0) stopCountdown();
  };
  updateTimer();
  countdownTimer = setInterval(updateTimer, 1000);
  accept.disabled = false;
  decline.focus();
} catch (error) { status.textContent = error.message; }
