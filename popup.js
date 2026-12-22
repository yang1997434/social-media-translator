const $ = id => document.getElementById(id);
const esc = s => String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const fmt = n => n >= 1e6 ? (n / 1e6).toFixed(2) + "M" : n >= 1e5 ? (n / 1e3).toFixed(0) + "k" : n >= 1e3 ? (n / 1e3).toFixed(1) + "k" : String(n);
const yuan = v => v >= 100 ? "¥" + v.toFixed(0) : v >= 1 ? "¥" + v.toFixed(2) : "¥" + v.toFixed(3);

const site = url => /^https:\/\/(x|twitter)\.com\//.test(url || "") ? "x" : /^https:\/\/([\w-]+\.)?reddit\.com\//.test(url || "") ? "reddit" : null;
// The page this popup is about. Usually the active tab of the window the popup hangs from. Dia shows the popup in a
// window of its own, where that tab is the popup itself: then it is the active tab of the last focused browser window,
// or failing that the X / Reddit tab looked at most recently.
async function activeTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (site(tab?.url)) return tab;
  const win = await chrome.windows.getLastFocused({ windowTypes: ["normal"] }).catch(() => null);
  const [front] = win ? await chrome.tabs.query({ active: true, windowId: win.id }) : [];
  if (site(front?.url)) return front;
  const ours = (await chrome.tabs.query({ active: true })).filter(t => site(t.url)).sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0));
  return ours[0] || front || tab;
}
const ask = (tab, msg) => chrome.tabs.sendMessage(tab.id, msg, { frameId: 0 }).catch(() => null);   // the top frame answers for the whole page
const openOptions = () => chrome.runtime.openOptionsPage();
let translateTimer = null;
let price = null;   // [¥/M in, ¥/M out] for the configured model, or null when unknown

const line = (text, cls = "", dot = false) => `<div class="line ${cls}">${dot ? '<span class="dot"></span>' : ""}${text}</div>`;
// Count, then only what needs saying: in-flight, failures, the last error.
const progress = st => `<div class="big">${st.translated}<span class="unit">段已翻译</span></div>`
  + (st.pending || st.failed ? line([st.pending ? `翻译中 ${st.pending}` : "", st.failed ? `<span style="color:var(--bad)">失败 ${st.failed}</span>` : ""].filter(Boolean).join(" · "), "", !!st.pending) : "")
  + (st.lastError ? line(esc(st.lastError), "bad") : "");

async function renderTranslate(tab) {
  clearTimeout(translateTimer);
  const cfg = await chrome.runtime.sendMessage({ type: "trConfig" }).catch(() => null);
  const card = $("trCard"), body = $("trBody");
  price = cfg?.price || null;
  $("trEnabled").checked = !!cfg?.enabled;
  card.classList.toggle("off", !cfg?.enabled);
  if (!cfg?.configured) {
    $("usage").hidden = true;
    $("trSub").textContent = "还没配置翻译 API";
    body.innerHTML = `<div class="cta"><button class="tr" id="setup">填写 API Key</button></div>`;
    $("setup").onclick = openOptions;
    return;
  }
  renderUsage();
  const model = (cfg.model || "").split("/").pop();
  $("trSub").innerHTML = `<span>${esc(cfg.providerName || "")}</span><span>·</span><span class="model" title="${esc(cfg.model || "")}">${esc(model)}</span>${cfg.mode === "replace" ? "" : "<span>·</span><span>双语</span>"}`;
  const s = site(tab?.url);
  if (!s) { body.innerHTML = line("只在 X 和 Reddit 上翻译"); return; }
  if (!cfg.enabled) { body.innerHTML = line("已关闭"); return; }
  if (cfg.sites?.[s] === false) { body.innerHTML = line(`${s === "x" ? "X" : "Reddit"} 已在设置中关闭`); return; }
  const st = await ask(tab, { type: "getTrStats" });
  if (!st) { body.innerHTML = line("刷新页面后生效"); return; }
  body.innerHTML = progress(st);
  if (st.pending) translateTimer = setTimeout(() => renderTranslate(tab), 1500);
}

// 复制诊断: the page's own account of what it translated, skipped and why, for working out why a post was left alone.
async function copyDiag(tab) {
  const link = $("diagLink");
  const d = site(tab?.url) ? await ask(tab, { type: "trDiag" }) : null;
  if (!site(tab?.url)) { link.textContent = "先切到 X 或 Reddit 的页面"; return; }
  if (!d) { link.textContent = "刷新页面后再试"; return; }
  await navigator.clipboard.writeText(JSON.stringify(d));
  link.textContent = "已复制";
  setTimeout(() => { link.textContent = "复制诊断"; }, 2000);
}

// Usage strip: cost when the model's price is known, tokens otherwise. Summed over every device on this Chrome account.
async function renderUsage() {
  const { tstats, devices } = await chrome.runtime.sendMessage({ type: "usage" }).catch(() => null) || {};
  const strip = $("usage");
  if (!tstats) { strip.hidden = true; return; }
  $("dev").textContent = devices.tstats > 1 ? ` · ${devices.tstats} 台设备合计` : "";   // same Chrome account, summed
  const buckets = { Today: tstats.today, Month: tstats.mon, Total: tstats.total };
  for (const [k, b] of Object.entries(buckets)) {
    const v = $("u" + k), s = $("u" + k + "S");
    if (!b || !b.n) { v.textContent = price ? "¥0" : "0"; s.innerHTML = "尚无翻译"; continue; }
    const tokens = (b.in || 0) + (b.out || 0);
    const booked = typeof b.cost === "number";   // pre-0.6.3 buckets only have tokens
    if (booked || price) { v.textContent = yuan(booked ? b.cost : ((b.in || 0) * price[0] + (b.out || 0) * price[1]) / 1e6); s.innerHTML = `${fmt(b.n)} 段<br>${fmt(tokens)} tokens`; }
    else { v.textContent = fmt(tokens); s.innerHTML = `${fmt(b.n)} 段<br><a>填单价算钱</a>`; s.querySelector("a").onclick = openOptions; }
  }
  strip.hidden = false;
}

async function init() {
  $("ver").textContent = "v" + chrome.runtime.getManifest().version;
  $("gear").onclick = openOptions; $("optLink").onclick = openOptions;
  const tab = await activeTab();
  $("diagLink").onclick = () => copyDiag(tab);
  $("trEnabled").onchange = async e => { const { tr } = await chrome.storage.sync.get({ tr: {} }); await chrome.storage.sync.set({ tr: { ...tr, enabled: e.target.checked } }); renderTranslate(tab); };
  chrome.storage.onChanged.addListener((ch, area) => { if (ch.tstats || Object.keys(ch).some(k => k.startsWith("tstats_"))) renderUsage(); });
  renderTranslate(tab);
}
init();
