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
const reply = (who, text) => `<article data-testid="tweet"><a href="/${who}/status/${who.length}"><time>1h</time></a>
  <div data-testid="tweetText" lang="en"><span>${text}</span></div></article>`;
const X_PAGE = `<!doctype html><html lang="zh"><head><meta charset="utf-8"><title>X</title></head><body>
${reply("prasdud", "crazy that the only thing that will kill ghostty is rex")}
${reply("bananjeans", "good terminal is when flashy colors and animations")}
${reply("garvinc", "yes! im surprised not alot of people talked about this")}
</body></html>`;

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
    await ctx.route(/^https:\/\/x\.com\//, r => r.fulfill({ contentType: "text/html; charset=utf-8", body: X_PAGE }));
    const page = await ctx.newPage();
    await page.goto("https://x.com/abdushbag/status/1");

    // The page: every reply is sent off and comes back in Chinese.
    await page.waitForFunction(() => document.querySelectorAll('[data-xrf-tr="done"]').length === 3, null, { timeout: 15000 })
      .catch(async () => assert.fail("replies were not translated: " + await page.evaluate(() => [...document.querySelectorAll('[data-testid="tweetText"]')].map(e => e.dataset.xrfTr || "untouched").join(","))));
    assert.match(await page.locator('[data-testid="tweetText"]').first().innerText(), /译文/);
    console.log("PASS real extension on x.com: replies come back translated");

    // The popup: it has to be able to read the tab's address to know this is X.
    const tabs = await sw.evaluate(() => chrome.tabs.query({}));
    assert.ok(tabs.some(t => /^https:\/\/x\.com\//.test(t.url || "")), "the extension cannot read the X tab's address: " + JSON.stringify(tabs.map(t => t.url || null)));
    console.log("PASS real extension: the X tab's address is readable");

    // Opened as a window of its own (Dia), with the X page as the active tab of the browser window behind it.
    const opened = ctx.waitForEvent("page");
    await sw.evaluate(() => chrome.windows.create({ url: chrome.runtime.getURL("popup.html"), type: "popup", width: 380, height: 420 }));
    const popup = await opened;
    await popup.locator(".big").waitFor({ timeout: 10000 }).catch(async () => assert.fail("popup did not recognise the X page: " + await popup.locator("#trBody").innerText()));
    assert.match(await popup.locator(".big").innerText(), /3\s*段已翻译/);
    console.log("PASS real extension: popup in its own window counts the X page's translations");

    const diag = await sw.evaluate(async () => { const [t] = await chrome.tabs.query({ url: "https://x.com/*" }); return chrome.tabs.sendMessage(t.id, { type: "trDiag" }); });
    assert.equal(diag.site, "x");
    assert.equal(diag.counts.done, 3);
    assert.deepEqual(diag.trace.errors, []);
    console.log("PASS real extension: 诊断 answers from the X page");
  } finally {
    await ctx.close();
    server.close();
    fs.rmSync(profile, { recursive: true, force: true });
  }
})().catch(e => { console.error("FAIL", e.message || e); process.exit(1); });
