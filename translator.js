// Content script: viewport-lazy translation of X / Reddit into Chinese. Default mode replaces the text in place so the
// page reads as if it were written in Chinese; the original stays in the DOM (hidden) and is one hover+click away.
(() => {
  if (window.__xrfTr) return;
  window.__xrfTr = true;

  const host = location.hostname;
  // Only X and Reddit: the manifest injects this script there (top frame only) and nowhere else.
  const SITE = (host === "localhost" && document.documentElement.dataset.xrfSite)   // fixtures only
    || (/(^|\.)(x\.com|twitter\.com)$/.test(host) ? "x" : /(^|\.)reddit\.com$/.test(host) ? "reddit" : null);
  if (SITE !== "x" && SITE !== "reddit") return;
  const SELECTOR = {
    // Post text: X dropped its data-testid attributes (2026-12), what is left to go by is the <div lang> every post's text
    // sits in. Both are listed; on the older markup they are the same element.
    x: ['[data-testid="tweetText"]', "article div[lang]", '[data-testid="UserDescription"]', '[data-testid="trend"] span',   // trend rows: only the leaf span with the name survives the innermost-only filter
      // Articles (x.com/<user>/article/<id>): the title and each Draft.js block; code blocks stay as written.
      '[data-testid="twitter-article-title"]', ".longform-unstyled", ".longform-header-one", ".longform-header-two", ".longform-header-three",
      ".longform-blockquote", ".longform-ordered-list-item", ".longform-unordered-list-item",
      // Articles since 2026-12: those markers are gone and the text sits in plain tags. Only an article has them inside a
      // post, so the tags are enough; list items carry no dir themselves, their list does.
      "article :is(h1, h2, h3, h4, h5, h6, p, blockquote)[dir]", "article :is(ul, ol)[dir] li",
      ".x-article-body :is(h1, h2, h3, h4, h5, h6, p, blockquote, li)"].join(", "),
    // recent-posts (右栏「近期帖子」) is a shadow host, but its list is slotted light DOM: take the leaf text nodes inside it.
    reddit: ['h1[slot="title"]', 'a[slot="title"]', '[slot="text-body"]', 'shreddit-post-text-body', '[slot="text-body"] p', '[slot="text-body"] li', '[slot="comment"] p', '[slot="comment"] li',
      'recent-posts [slot="posts"] :is(a, span, h1, h2, h3, p, div)', ".community--description",   // 管理社区 list (/user/<me>/communities)
      'a[data-testid="post-title-text"]',   // search results; the post-title link beside it only holds a screen-reader copy
      "a.title", ".usertext-body p", ".usertext-body li"].join(", "),
  }[SITE];
  // Inline pieces we never send to the model: they become [[n]] placeholders and are put back verbatim.
  const ATOM = "a, img, code, video, button, kbd, svg, input, select, textarea, iframe";
  const OURS = ".xrf-tr, .xrf-tr-toggle";
  const OWN = OURS + ", .xrf-css";   // everything we add to a page, for the mutation filter
  // Open shadow roots whose text is the site's own content: Reddit's Lit components render the community sidebar (title,
  // description) inside one. Page stylesheets don't reach in there, so each root gets translator.css as well.
  const SHADOW = { reddit: [["shreddit-subreddit-header", "#title, #description"]] }[SITE] || [];
  const MO_OPTS = { childList: true, characterData: true, subtree: true };
  const roots = new Set();
  let scanTimer = null;

  let cfg = { mode: "replace", concurrency: 3, batch: 6 };
  let enabled = false, inflight = 0, io = null, mo = null, dead = false, generation = 0, routeTimer = null, lastHref = "";
  const activeItems = new WeakMap();
  const queue = [];
  const pending = new Map();           // reqId -> items, for streamed partial results
  const watchdogs = new Map();         // reqId -> reset the lost-worker watchdog
  const autoRetries = new WeakMap();   // el -> automatic retries after transient failures (stall, 5xx, 429, network)
  const TRANSIENT = /超时|无响应|繁忙|限速|网络|后台未响应|\b(?:429|50[0-9])\b/;
  const stats = { translated: 0, failed: 0, lastError: "" };
  // Where the pipeline got to on this page, for 复制诊断: found -> seen on screen -> queued -> sent -> answered.
  const trace = { started: 0, scans: 0, found: 0, intersected: 0, queued: 0, sent: 0, answered: 0, errors: [] };
  const note = e => { if (trace.errors.length < 10) trace.errors.push(String(e?.stack || e?.message || e).slice(0, 300)); };

  const alive = () => !dead && !!chrome.runtime?.id;
  function teardown() {
    if (dead) return;
    dead = true; io?.disconnect(); mo?.disconnect();
    clearTimeout(scanTimer); clearInterval(routeTimer);
  }
  const guard = fn => async (...a) => {
    if (!alive()) return teardown();
    try { return await fn(...a); }
    catch (e) { if (/context invalidated/i.test(String(e?.message || e))) return teardown(); note(e); console.warn("[xrf-tr]", e); }
  };

  // ---- extraction: text with [[n]] placeholders for links / mentions / emoji images ----
  function extract(el) {
    const atoms = [];
    // Source line breaks are real only where the element shows them (X's pre-wrap tweets). Elsewhere they are HTML
    // formatting, and sending them makes the translation show blank lines the page never had. <br> always breaks.
    const cs = getComputedStyle(el);
    const keep = /^(pre|pre-wrap|pre-line|break-spaces|preserve|preserve-breaks)$/.test(cs.whiteSpaceCollapse || cs.whiteSpace);
    let text = "";
    const walk = node => {
      for (const n of node.childNodes) {
        if (n.nodeType === 3) { text += keep ? n.nodeValue : n.nodeValue.replace(/[ \t\n\r\f]+/g, " "); continue; }
        if (n.nodeType !== 1 || n.matches(OURS)) continue;
        if (n.tagName === "BR") { text += "\n"; continue; }
        if (n.matches(ATOM)) { text += `[[${atoms.length}]]`; atoms.push(n); continue; }
        walk(n);
      }
    };
    walk(el);
    text = text.replace(/[ \t]+\n/g, "\n");
    return { text: (keep ? text : text.replace(/\n[ \t]+/g, "\n")).trim(), atoms };
  }

  function collect() {
    const out = [];
    for (const el of [...document.querySelectorAll(SELECTOR), ...shadowTargets()]) {
      if (el.dataset.xrfTr || el.closest(OURS) || el.isContentEditable) continue;   // never inside an editor (article composer, reply box)
      if (el.querySelector(SELECTOR)) continue;                    // innermost only, else nested li>p would be translated twice
      out.push(el);
    }
    return out;
  }

  let shadowCss = null;
  const waitedHosts = new WeakSet();
  function shadowTargets() {
    const out = [];
    for (const [tag, sel] of SHADOW) for (const host of document.querySelectorAll(tag)) {
      const root = host.shadowRoot;
      if (!root) {   // not upgraded yet (content scripts can't see customElements.whenDefined): look again shortly
        if (!waitedHosts.has(host)) { waitedHosts.add(host); setTimeout(scheduleScan, 1500); }
        continue;
      }
      if (!roots.has(root)) { roots.add(root); mo?.observe(root, MO_OPTS); styleRoot(root); }
      out.push(...root.querySelectorAll(sel));
    }
    return out;
  }
  function styleRoot(root) {
    if (root.querySelector(":scope > style.xrf-css")) return;
    const style = document.createElement("style");
    style.className = "xrf-css";
    root.appendChild(style);
    // The worker reads the file: a content script can't fetch its own non-web-accessible resources.
    (shadowCss ||= chrome.runtime.sendMessage({ type: "trCss" }).then(r => r?.css || "", () => "")).then(css => { style.textContent = css; });
  }

  // ---- rendering ----
  function forwardClick(clone, orig) {
    // The clone has no React/Lit handlers; a click on it re-dispatches on the hidden original so SPA navigation still works.
    clone.addEventListener("click", e => { e.preventDefault(); e.stopPropagation(); orig.click(); });
  }

  function build(translated, atoms) {
    const node = document.createElement("span");
    node.className = "xrf-tr";
    const used = new Set();
    translated.split(/\[\[(\d+)\]\]/).forEach((part, i) => {
      if (i % 2 === 0) { if (part) node.appendChild(document.createTextNode(part)); return; }
      const atom = atoms[Number(part)];
      if (!atom || used.has(atom)) return;
      used.add(atom);
      const clone = atom.cloneNode(true);
      forwardClick(clone, atom);
      node.appendChild(clone);
    });
    atoms.forEach(atom => {   // the model dropped a placeholder: keep the link/emoji anyway, at the end
      if (used.has(atom)) return;
      node.appendChild(document.createTextNode(" "));
      const clone = atom.cloneNode(true); forwardClick(clone, atom); node.appendChild(clone);
    });
    return node;
  }

  function render(item, translated) {
    const { el, atoms } = item;
    clearOurs(el);
    el.classList.remove("xrf-tr-loading");
    const node = build(translated, atoms);
    if (cfg.mode === "replace") {
      el.classList.remove("xrf-replaced");   // a re-render (final result over a streamed preview) measures the original again
      const cs = getComputedStyle(el);
      node.style.fontSize = cs.fontSize;
      node.style.lineHeight = cs.lineHeight;
      // ::marker / ::before / ::after size off the element itself: keep bullets and icons visible.
      el.style.setProperty("--xrf-fs", cs.fontSize); el.style.setProperty("--xrf-lh", cs.lineHeight);
      const toggle = document.createElement("span");
      toggle.className = "xrf-tr-toggle"; toggle.textContent = "原文"; toggle.title = "查看原文 / 译文";
      toggle.addEventListener("click", e => { e.preventDefault(); e.stopPropagation(); el.classList.toggle("xrf-show-orig"); toggle.textContent = el.classList.contains("xrf-show-orig") ? "译文" : "原文"; });
      el.classList.add("xrf-replaced");
      el.append(node, toggle);
    } else {
      node.classList.add("xrf-tr-below");
      el.appendChild(node);
    }
    el.dataset.xrfTr = "done";
    item.translation = translated;
    autoRetries.delete(el);
    if (!item.rendered) { item.rendered = true; stats.translated++; }
  }

  function renderError(item, msg) {
    const { el } = item;
    el.classList.remove("xrf-tr-loading");
    el.dataset.xrfTr = "error";
    stats.failed++;
    stats.lastError = msg || "未收到译文";
    const status = String(msg).match(/\b(?:400|401|402|403|404|429|50[0-9])\b/)?.[0];
    const label = status ? `翻译失败 (${status})` : /排队/.test(msg) ? "翻译排队超时" : /超时/.test(msg) ? "翻译超时" : /未配置/.test(msg) ? "未配置翻译 Key" : /格式|解析/.test(msg) ? "译文格式异常" : "翻译失败";
    const n = document.createElement("span");
    n.className = "xrf-tr-toggle xrf-tr-err"; n.textContent = "⟳ " + label; n.title = stats.lastError + "，点击重试";
    n.addEventListener("click", e => { e.preventDefault(); e.stopPropagation(); retry(el); });
    el.appendChild(n);
    // Provider hiccups clear up on their own; retry twice (3s, 6s) before leaving it to the user's click.
    const tries = autoRetries.get(el) || 0;
    if (TRANSIENT.test(msg) && tries < 2) {
      autoRetries.set(el, tries + 1);
      const gen = generation;
      setTimeout(() => { if (enabled && gen === generation && el.isConnected && el.dataset.xrfTr === "error") retry(el); }, 3000 * 2 ** tries);
    }
  }
  function retry(el) { reset(el); el.dataset.xrfTr = "seen"; io?.observe(el); }

  function clearOurs(el) { el.querySelectorAll(":scope > .xrf-tr, :scope > .xrf-tr-toggle").forEach(n => n.remove()); }
  function reset(el) {
    activeItems.delete(el);
    clearOurs(el); el.classList.remove("xrf-replaced", "xrf-show-orig", "xrf-tr-loading");
    el.style.removeProperty("--xrf-fs"); el.style.removeProperty("--xrf-lh"); delete el.dataset.xrfTr; delete el.dataset.xrfWhy;
  }
  const current = it => enabled && it.generation === generation && it.el.isConnected && activeItems.get(it.el) === it;

  // X's own Grok translation ("翻译自 英语 · 显示原文" / "Translated from English · Show original") sits next to the tweet text.
  // Such a tweet is X's to handle in both states: it already reads Chinese, and when the user clicks 显示原文 they want the
  // original — re-translating it would undo the click. The label is a short sibling of the text or of a wrapper or two
  // around it; a long sibling is another post (a quote), whose label says nothing about this one.
  const X_OWN = /翻译自|显示原文|显示译文|显示翻译|Translated (?:from|by)|Show (?:original|translation)/;
  const X_TEXT = '[data-testid="tweetText"], article div[lang]';
  function ownedBySite(el) {
    if (SITE !== "x" || !el.matches(X_TEXT)) return false;
    for (let node = el, up = 0; node.parentElement && up < 3 && node.tagName !== "ARTICLE"; node = node.parentElement, up++)
      for (const sib of node.parentElement.children) { const t = sib === node ? "" : sib.textContent || ""; if (t.length < 60 && X_OWN.test(t)) return true; }
    return false;
  }

  // ---- pipeline: observe -> queue (document order) -> batch -> background -> stream back ----
  function scan() {
    if (!enabled) return;
    trace.scans++;
    for (const el of collect()) { trace.found++; el.dataset.xrfTr = "seen"; io.observe(el); }
  }

  function onIntersect(entries) {
    for (const en of entries) {
      if (!en.isIntersecting) continue;
      io.unobserve(en.target);
      trace.intersected++;
      const el = en.target;
      if (el.dataset.xrfTr !== "seen") continue;
      const { text, atoms } = extract(el);
      const why = !text ? "empty" : ownedBySite(el) ? "site-translated" : !XRF_LANG.shouldTranslate(text, el.getAttribute("lang")) ? "already-chinese" : "";
      if (why) { el.dataset.xrfTr = "skip"; el.dataset.xrfWhy = why; continue; }
      el.dataset.xrfTr = "queued";
      const item = { el, text, atoms, generation };
      activeItems.set(el, item);
      queue.push(item); trace.queued++;
    }
    pump();
  }

  const follows = (a, b) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
  const visible = el => { const r = el.getBoundingClientRect(); return r.bottom > 0 && r.top < innerHeight; };
  function pump() {
    if (queue.length > 1) queue.sort((a, b) => Number(visible(b.el)) - Number(visible(a.el)) || (follows(a.el, b.el) ? -1 : 1));
    while (enabled && inflight < cfg.concurrency && queue.length) {
      const batch = [];
      while (queue.length && batch.length < cfg.batch) {
        const next = queue[0];
        if (!current(next)) { queue.shift(); continue; }
        // What is on screen never waits behind a batch of prefetched, off-screen items.
        if (batch.length && visible(next.el) !== visible(batch[0].el)) break;
        batch.push(queue.shift());
      }
      if (!batch.length) continue;
      inflight++;
      translateBatch(batch).finally(() => { inflight--; pump(); });
    }
  }

  function settle(item, text, err, final = false) {
    if (!current(item)) return;
    // A malformed batch may have streamed one apparently complete item before
    // the worker detects the wrong array length and repairs it with single-item
    // requests. Let the authoritative final result replace that early preview.
    if (item.status !== "waiting") {
      if (final && text && item.status === "done" && text !== item.translation) render(item, text);
      return;
    }
    if (text) { item.status = "done"; render(item, text); }
    else { item.status = "error"; renderError(item, err || "翻译失败"); }
  }

  const translateBatch = guard(async function translateBatchImpl(items) {
    items = items.filter(current);
    if (!items.length) return;
    items.forEach(it => { it.status = "waiting"; it.el.classList.add("xrf-tr-loading"); });
    const reqId = Math.random().toString(36).slice(2);
    pending.set(reqId, items); trace.sent++;
    let resp, timeout;
    const lostWorker = new Promise(resolve => {
      const touch = () => { clearTimeout(timeout); timeout = setTimeout(() => resolve({ error: "翻译后台未响应，请刷新页面后重试" }), 45000); };
      watchdogs.set(reqId, touch);
      touch();
    });
    try { resp = await Promise.race([
      chrome.runtime.sendMessage({ type: "translate", texts: items.map(it => it.text), reqId }),
      lostWorker,
    ]); }
    catch (e) { resp = { error: String(e?.message || e) }; }
    finally { clearTimeout(timeout); watchdogs.delete(reqId); }
    trace.answered++;
    if (resp?.error) note(resp.error);
    pending.delete(reqId);
    items.forEach((it, i) => settle(it, resp?.translations?.[i], resp?.error, true));
  });

  // React/Lit re-rendered a translated node (e.g. "Show more"): drop our copy and translate the new content.
  function onMutations(muts) {
    let dirty = false;
    for (const m of muts) {
      const changed = m.type === "childList" ? [...m.addedNodes, ...m.removedNodes] : [];
      const target = m.target.nodeType === 1 ? m.target : m.target.parentElement;
      if (target?.closest?.(OWN)) continue;                                                 // inside our own nodes (toggle label, side tab, shadow css)
      if (changed.length && changed.every(n => n.nodeType === 1 && n.matches?.(OWN))) continue;  // we added/removed our own nodes
      const host = target?.closest?.("[data-xrf-tr]");
      // X sometimes reuses the same tweetText element and only changes its text node.
      // Invalidate every completed/skipped/in-flight result when its source changes.
      if (host && host.dataset.xrfTr !== "seen") {
        reset(host); host.dataset.xrfTr = "seen"; io?.observe(host);
      }
      dirty = true;
    }
    if (dirty) scheduleScan();
  }
  // Throttle rather than debounce. X mutates continuously (metrics, media and
  // recommendations); resetting the timer on every mutation can starve scanning forever.
  const scheduleScan = () => {
    if (scanTimer || !enabled) return;
    scanTimer = setTimeout(() => { scanTimer = null; scan(); }, 200);
  };

  // Sites pick their own theme independent of the OS. The page's own background decides (body, then html); a page that
  // paints neither is on the browser's white canvas, so it is light (judging by text colour misfired on grey-text sites
  // like HN). Re-checked when the site flips its theme (class / data-theme on html or body) or the OS scheme changes,
  // so the side tab and bilingual tint follow.
  const luminance = c => { const m = String(c || "").match(/[\d.]+/g); if (!m || m.length < 3) return null; if (m.length >= 4 && Number(m[3]) === 0) return null; return (0.299 * m[0] + 0.587 * m[1] + 0.114 * m[2]) / 255; };
  function pageIsDark() {
    try {
      for (const el of [document.body, document.documentElement]) { const l = el && luminance(getComputedStyle(el).backgroundColor); if (l != null) return l < 0.45; }
      return false;
    } catch { return false; }
  }
  function detectTheme() { document.documentElement.classList.toggle("xrf-dark", pageIsDark()); }
  let themeWatch = null;
  function watchTheme() {
    if (themeWatch) return;
    themeWatch = new MutationObserver(detectTheme);
    for (const el of [document.documentElement, document.body]) if (el) themeWatch.observe(el, { attributes: true, attributeFilter: ["class", "style", "data-theme", "data-color-mode", "data-mode"] });
    matchMedia?.("(prefers-color-scheme: dark)").addEventListener?.("change", detectTheme);
  }

  function start() {
    if (enabled || !alive()) return;
    enabled = true; trace.started++;
    stats.translated = 0; stats.failed = 0; stats.lastError = "";
    detectTheme(); watchTheme();
    // ~two tweets ahead: translated before they scroll in.
    io = new IntersectionObserver(onIntersect, { rootMargin: "600px 0px" });
    mo = new MutationObserver(onMutations);
    mo.observe(document.documentElement, MO_OPTS);
    // Route changes (Reddit sidebar, X tabs) as a second trigger in case the swap happened outside what we observed.
    lastHref = location.href;
    routeTimer = setInterval(() => { if (!alive()) return teardown(); if (location.href !== lastHref) { lastHref = location.href; scheduleScan(); } }, 800);
    scan();
  }

  function stop() {
    enabled = false;
    clearTimeout(scanTimer); clearInterval(routeTimer);
    scanTimer = null; routeTimer = null;
    generation++;
    io?.disconnect(); mo?.disconnect(); io = mo = null;
    queue.length = 0; pending.clear(); watchdogs.clear();
    document.querySelectorAll("[data-xrf-tr]").forEach(reset);
    for (const root of roots) root.querySelectorAll("[data-xrf-tr]").forEach(reset);
    roots.clear();   // a restart observes them again with its new MutationObserver
  }

  // ---- what the popup shows ----
  const pendingCount = () => queue.filter(current).length + [...pending.values()].flat().filter(it => current(it) && it.status === "waiting").length;
  const pageStats = () => ({ enabled, translated: stats.translated, failed: stats.failed, lastError: stats.lastError, pending: pendingCount(), busy: enabled && (inflight > 0 || queue.length > 0), site: SITE });

  // ---- diagnostics: the popup's 复制诊断 copies this, to see why a post on the page was left untranslated ----
  // Every post on the page with the state of its text blocks, what sits next to them, and the outline of the posts
  // that were left alone. Text is cut short; nothing here leaves the page until the user pastes it somewhere.
  function diagnose() {
    const cut = (t, n) => String(t || "").replace(/\s+/g, " ").trim().slice(0, n);
    const tag = el => el.tagName.toLowerCase() + (el.dataset.testid ? `[${el.dataset.testid}]` : "") + (el.getAttribute("role") ? `(role=${el.getAttribute("role")})` : "") + (el.getAttribute("lang") ? `{${el.getAttribute("lang")}}` : "")
      + (el.getAttribute("aria-label") ? `<${cut(el.getAttribute("aria-label"), 24)}>` : "") + (el.getAttribute("dir") ? "~" + el.getAttribute("dir") : "");
    const block = el => ({ state: el.dataset.xrfTr || "untouched", why: el.dataset.xrfWhy || undefined, sel: tag(el), text: cut(extract(el).text, 60),
      classes: [...el.classList].filter(c => c.startsWith("xrf-")).join(" ") || undefined, visible: visible(el), size: [el.offsetWidth, el.offsetHeight],
      around: el.parentElement ? [...el.parentElement.children].filter(s => s !== el).map(s => `${tag(s)} ${cut(s.textContent, 40)}`) : [] });
    function outline(el, depth = 0, out = []) {
      if (out.length > 90 || depth > 9 || el.matches(OURS)) return out;
      const own = [...el.childNodes].filter(n => n.nodeType === 3).map(n => n.nodeValue).join(" ");
      if (el.dataset.testid || el.getAttribute("lang") || el.getAttribute("role") || el.getAttribute("aria-label") || el.getAttribute("dir") || cut(own, 1)) out.push(`${" ".repeat(depth)}${tag(el)}${cut(own, 1) ? " " + JSON.stringify(cut(own, 30)) : ""}`);
      for (const c of el.children) outline(c, depth + 1, out);
      return out;
    }
    const post = SITE === "x" ? 'article' : "shreddit-post, shreddit-comment";
    const posts = [...document.querySelectorAll(post)].slice(0, 40).map(el => {
      const blocks = [...el.querySelectorAll(SELECTOR)].map(block);
      const settled = blocks.length && blocks.every(b => b.state === "done" || b.why === "already-chinese");
      return { id: cut((el.querySelector('a[href*="/status/"] time')?.closest("a") || el.querySelector('a[href*="/status/"]'))?.getAttribute("href") || el.getAttribute("permalink") || "", 80), blocks,
        langs: [...el.querySelectorAll("[lang]")].map(l => `${tag(l)} ${cut(l.textContent, 40)}`),
        outline: settled ? undefined : outline(el) };
    });
    const counts = {};
    for (const el of document.querySelectorAll(SELECTOR)) { const k = (el.dataset.xrfTr || "untouched") + (el.dataset.xrfWhy ? ":" + el.dataset.xrfWhy : ""); counts[k] = (counts[k] || 0) + 1; }
    return { version: chrome.runtime.getManifest().version, site: SITE, path: location.pathname, ua: navigator.userAgent, pageLang: document.documentElement.lang,
      enabled, mode: cfg.mode, stats: pageStats(), inflight, queued: queue.length, counts, trace, observing: !!io, watching: !!mo,
      onPage: document.querySelectorAll(SELECTOR).length,
      loose: [...document.querySelectorAll(SELECTOR)].filter(el => !el.closest(post)).slice(0, 20).map(block), posts,
      // What is on the page besides posts (side column, profile header): where trends and bios live.
      regions: [...document.querySelectorAll("aside, section, [role=complementary], [role=region], header")].filter(el => !el.querySelector(post) && !el.closest(post) && cut(el.textContent, 1))
        .filter((el, _i, all) => !all.some(o => o !== el && o.contains(el))).slice(0, 6).map(el => outline(el).slice(0, 60)) };
  }

  const applyConfig = guard(async function applyConfigImpl() {
    const c = await chrome.runtime.sendMessage({ type: "trConfig" });
    if (!c) return;
    const modeChanged = c.mode !== cfg.mode;
    cfg = { mode: c.mode, concurrency: c.concurrency, batch: c.batch };
    const want = c.configured && c.enabled && c.sites?.[SITE] !== false;
    if (want && !enabled) start();
    else if (!want && enabled) stop();
    else if (want && modeChanged) { stop(); start(); }   // re-render from cache in the new mode
  });

  chrome.runtime.onMessage.addListener((msg, _s, sendResponse) => {
    if (msg.type === "trPartial") {
      watchdogs.get(msg.reqId)?.();
      const item = pending.get(msg.reqId)?.[msg.index];
      if (enabled && item) settle(item, msg.text);
    }
    else if (msg.type === "trProgress") watchdogs.get(msg.reqId)?.();
    else if (msg.type === "getTrStats") sendResponse(pageStats());
    else if (msg.type === "trDiag") sendResponse(diagnose());
  });
  chrome.storage.onChanged.addListener((ch, area) => { if (area === "sync" && ch.tr) applyConfig(); });
  applyConfig();
})();
