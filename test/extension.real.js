// The extension itself, loaded unpacked into a real Chromium the way it is in Dia: real manifest, real permissions, real
// service worker, on a page whose address really is x.com (served from here, never fetched). The other browser tests
// run the scripts against a mocked chrome.*; this one catches what a mock cannot: a permission the manifest forgot.
//   PLAYWRIGHT_MODULE=<path to playwright> node test/extension.real.js
const assert = require("assert");
const http = require("http");
const os = require("os");
const fs = require("fs");
const path = require("path");
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || "playwright");

const root = path.resolve(__dirname, "..");
// X's markup as of 2026-12 (taken from a 复制诊断 of a real thread): no data-testid anywhere, <article role="none">, the
// text of a post in a <div lang>. A post X translated itself has no <div lang>, only its label and the Chinese text.
const head = (who, id, name) => `<div><a href="/${who}"><img alt="" width="20" height="20"></a></div>
  <div><a href="/${who}"><span>${name}</span></a> <a href="/${who}"><span>@${who}</span></a> <a href="/${who}/status/${id}"><time>1h</time></a></div>`;
const actions = `<div role="group"><button><svg role="img" width="12" height="12"></svg></button></div>`;
const reply = (who, id, text, name = who) => `<article role="none">${head(who, id, name)}<div><div lang="en" dir="auto"><span>${text}</span></div></div>${actions}</article>`;
const byX = (who, id, zh) => `<article role="none">${head(who, id, who)}<div><div><div><svg role="img"></svg><span>翻译自 英语</span><div><span>显示原文</span></div></div>
  <span class="by-x">${zh}</span></div></div>${actions}</article>`;
// The reader clicked 显示原文 on a post X had translated: the English is back, by their choice.
const shownOriginal = (who, id, text) => `<article role="none">${head(who, id, who)}<div><div><div><svg role="img"></svg><span>翻译自 英语</span><div><span>显示译文</span></div></div>
  <div lang="en" dir="auto" class="kept"><span>${text}</span></div></div></div>${actions}</article>`;
// The same page in the markup X had before, to keep both working.
const old = (who, id, text) => `<article data-testid="tweet"><div data-testid="User-Name"><a href="/${who}"><b>${who}</b></a></div><a href="/${who}/status/${id}"><time>1h</time></a>
  <div data-testid="tweetText" lang="en" dir="auto"><span>${text}</span></div></article>`;
const html = (...posts) => `<!doctype html><html lang="zh-cn"><head><meta charset="utf-8"><title>X</title></head><body><main>${posts.join("\n")}</main></body></html>`;
const X_PAGE = html(
  byX("abdushbag", 1, "就连 rex 里的复制动画都让人很爽"),
  reply("prasdud", 2, "crazy that the only thing that will kill ghostty is rex"),
  reply("bananjeans", 3, "good terminal is when flashy colors and animations"),
  byX("phall249", 4, "rex 的用户体验就是艺术"),
  reply("garvinc", 5, "yes! im surprised not alot of people talked about this"),
  reply("moonboy", 6, "$PEPE to the moon 🚀🚀"),
  shownOriginal("tsixash", 7, "this actually makes me so mad"));
// An article (x.com/<user>/status/<id>) as X serves it since 2026-12, copied from a real one: plain tags, no longform-* classes.
const ARTICLE = `<article><div dir="auto"><span>快来看看最新的版本发布！</span></div><h1 data-article-part="title" dir="auto">Antigravity CLI Releases</h1><span>14 分钟阅读</span>
  <div class="x-article-body"><style>.x{color:red}</style><div>
  <p dir="auto"><b><strong style="white-space: pre-wrap;">TLDR:</strong></b><span style="white-space: pre-wrap;"> Two releases ship many improvements.</span></p>
  <h3 dir="auto"><span style="white-space: pre-wrap;">Parallel execution</span></h3>
  <ul dir="auto"><li value="1"><span style="white-space: pre-wrap;">Tool calls now run concurrently.</span></li><li value="2"><span style="white-space: pre-wrap;">Text reads omit line numbers.</span></li></ul>
  <blockquote dir="auto"><span>Threads should never stop.</span></blockquote><pre dir="auto"><code>npm install something</code></pre>
  </div></div><div dir="auto"><span>🚀 Developer Relations</span></div></article>`;
const X_OLD_PAGE = html(old("abdushbag", 1, "even the copy animation in rex is satisfying"), old("prasdud", 2, "crazy that the only thing that will kill ghostty is rex"));

(async () => {
  // A stand-in for the model: answers every batch with one Chinese line per text.
  const calls = [];
  const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "*" };
  const server = http.createServer((req, res) => {
    if (req.method === "OPTIONS") return res.writeHead(204, cors).end();
    let body = "";
    req.on("data", c => { body += c; }).on("end", () => {
      if (req.method !== "POST") return res.writeHead(200, { ...cors, "content-type": "application/json" }).end('{"data":[]}');   // model list
      const texts = JSON.parse(JSON.parse(body).messages[1].content.replace(/\][^\]]*$/, "]"));
      calls.push(texts);
      res.writeHead(200, { ...cors, "content-type": "application/json" });
      res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(texts.map((_, i) => `译文${calls.length}-${i}`)) } }], usage: { prompt_tokens: 10, completion_tokens: 5 } }));
    });
  });
  await new Promise(r => server.listen(0, "127.0.0.1", r));
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "xrf-real-"));
  const ctx = await chromium.launchPersistentContext(profile, { headless: true, channel: "chromium", args: [`--disable-extensions-except=${root}`, `--load-extension=${root}`] });
  try {
    const sw = ctx.serviceWorkers()[0] || await ctx.waitForEvent("serviceworker", { timeout: 15000 });
    await sw.evaluate(port => chrome.storage.sync.set({ tr: { enabled: true, provider: "custom", customBase: `http://127.0.0.1:${port}/v1`, keys: { custom: "test" }, models: { custom: "stand-in" } } }), server.address().port);
    await ctx.route(/^https:\/\/x\.com\//, r => r.fulfill({ contentType: "text/html; charset=utf-8", body: /\/old\//.test(r.request().url()) ? X_OLD_PAGE : /\/article\//.test(r.request().url()) ? html(ARTICLE) : X_PAGE }));
    const art = await ctx.newPage();
    await art.goto("https://x.com/erintwalsh_/article/8");
    await art.waitForFunction(() => document.querySelectorAll('[data-xrf-tr="done"]').length >= 6, null, { timeout: 15000 })
      .catch(async () => assert.fail("the article was not translated: " + JSON.stringify(await art.evaluate(() => [...document.querySelectorAll("[data-xrf-tr]")].map(e => e.tagName + ":" + e.dataset.xrfTr)))));
    assert.deepEqual(await art.evaluate(() => [...document.querySelectorAll('[data-xrf-tr="done"]')].map(e => e.tagName)), ["H1", "P", "H3", "LI", "LI", "BLOCKQUOTE"]);
    assert.match(await art.locator("article li").first().innerText(), /译文/);
    assert.equal(await art.locator("article pre").innerText(), "npm install something", "a code block stays as written");
    assert.equal(calls.flat().some(t => /npm install|tailwind|color:red|Developer Relations/.test(t)), false, "something that is not article text was sent");
    console.log("PASS real extension on an X article: title, paragraph, heading, list, quote; code block untouched");
    await art.close();
    const page = await ctx.newPage();
    await page.goto("https://x.com/abdushbag/status/1");

    // The page: every reply X left in English is sent off and comes back in Chinese; what X translated itself is left alone.
    const texts = 'article div[lang]';
    const states = () => page.evaluate(sel => [...document.querySelectorAll(sel)].map(e => e.dataset.xrfTr || "untouched").join(","), texts);
    await page.waitForFunction(() => document.querySelectorAll('[data-xrf-tr="done"]').length >= 4, null, { timeout: 15000 })
      .catch(async () => assert.fail("replies were not translated: " + await states()));
    assert.match(await page.locator(texts).first().innerText(), /译文/);
    assert.deepEqual(await page.locator(".by-x").allInnerTexts(), ["就连 rex 里的复制动画都让人很爽", "rex 的用户体验就是艺术"]);
    assert.equal(calls.flat().some(t => /rex 的用户体验/.test(t)), false, "X's own translation was sent to the model");
    assert.equal(await page.locator(".kept").getAttribute("data-xrf-why"), "site-translated");
    assert.equal(await page.locator(".kept").innerText(), "this actually makes me so mad", "an original the reader asked X to show was translated again");
    console.log("PASS real extension on x.com (no data-testid): replies come back translated, X's own translations are left alone");

    // Translation only: nothing is folded away and no 隐藏 button appears over a post (the reply filter was removed in 0.11).
    await page.locator("article").nth(1).hover();
    await page.waitForTimeout(1500);
    assert.equal(await page.locator(".xrf-bar, .xrf-mark, .xrf-pill, article.xrf-hidden, article[data-xrf]").count(), 0, "the reply filter is still on the page");
    assert.match(await page.locator('article:has(a[href="/moonboy/status/6"]) div[lang]').innerText(), /译文/, "a post the filter used to fold is translated like any other");
    console.log("PASS real extension on x.com: no 隐藏 button, nothing folded, every post translated");

    const before = await ctx.newPage();
    await before.goto("https://x.com/old/status/1");
    await before.waitForFunction(() => document.querySelectorAll('[data-xrf-tr="done"]').length === 2, null, { timeout: 15000 }).catch(() => assert.fail("the previous X markup stopped working"));
    await before.close();
    console.log("PASS real extension on x.com (data-testid markup): still translated");

    // The popup: it has to be able to read the tab's address to know this is X.
    const tabs = await sw.evaluate(() => chrome.tabs.query({}));
    assert.ok(tabs.some(t => /^https:\/\/x\.com\//.test(t.url || "")), "the extension cannot read the X tab's address: " + JSON.stringify(tabs.map(t => t.url || null)));
    console.log("PASS real extension: the X tab's address is readable");

    // Opened as a window of its own (Dia), with the X page as the active tab of the browser window behind it.
    const opened = ctx.waitForEvent("page");
    await sw.evaluate(() => chrome.windows.create({ url: chrome.runtime.getURL("popup.html"), type: "popup", width: 380, height: 420 }));
    const popup = await opened;
    await popup.locator(".big").waitFor({ timeout: 10000 }).catch(async () => assert.fail("popup did not recognise the X page: " + await popup.locator("#trBody").innerText()));
    assert.match(await popup.locator(".big").innerText(), /4\s*段已翻译/);
    console.log("PASS real extension: popup in its own window counts the X page's translations");

    const diag = await sw.evaluate(async () => { const [t] = await chrome.tabs.query({ url: "https://x.com/*" }); return chrome.tabs.sendMessage(t.id, { type: "trDiag" }); });
    assert.equal(diag.site, "x");
    assert.ok(diag.counts.done >= 3 && diag.onPage >= 3, JSON.stringify(diag.counts));
    assert.deepEqual(diag.trace.errors, []);
    console.log("PASS real extension: 诊断 answers from the X page");
  } finally {
    await ctx.close();
    server.close();
    fs.rmSync(profile, { recursive: true, force: true });
  }
})().catch(e => { console.error("FAIL", e.message || e); process.exit(1); });
