# Social Media Translator

> 看 X / Reddit 时，外文帖子和评论**原地**变成中文——译文直接出现在原文的位置、用原文的字体字号，像帖子本来就是中文写的。只在 X 和 Reddit 上工作，其他网页不注入、不读取。

Chrome 扩展，MV3，无构建步骤，自带 Key（国内外 20 多家服务商，粘贴 Key 自动认出是哪家；也能接任意 OpenAI 兼容接口），本地缓存，不经任何中转。

魔改自 [Jason Zhu 的 Reply Filter for X](https://github.com/zhuyansen/x-reply-filter)（MIT）。上游是评论过滤器；这个分支把重心换成了**翻译**：原地翻译引擎、多家服务商与 Key 自动识别、卡死自愈、玻璃质感的弹窗，评论过滤功能原样保留。

<p align="center"><img src="docs/timeline.png" width="560" alt="X 时间线原地翻译示意：译文占据原文位置，悬停出现「原文」按钮；X 自带 Grok 翻译的推文不重复翻"></p>

## 它做了什么

| | |
|---|---|
| **原地替换** | 译文继承原元素的字号行高，@用户名、链接、表情原样保留可点击；悬停出现「原文」一键切回。也可选「双语对照」 |
| **滚到哪翻到哪** | 提前 600px 预取，流式返回、哪条先好先显示；6 条推文一批 0.5–1.5 秒 |
| **不做无用功** | 已是简体中文不发请求；X 自带的 Grok 翻译（「翻译自 英语 · 显示原文」）完全交给 X，点「显示原文」也不会被翻回去；`r/xxx`、纯链接、纯表情、数字不发请求 |
| **Key 自动识别** | 粘贴任意一家的 Key，自动认出服务商和账号所在区域（国内 / 国际站），填好默认模型。支持硅基流动、DeepSeek、阿里云百炼、Kimi、智谱、豆包、千帆、MiniMax、OpenAI、Gemini、Claude、Grok、Groq、Cerebras、OpenRouter、Mistral 等；其他 OpenAI 兼容接口填地址即可。各家分别记住 Key 和模型 |
| **卡死自愈** | 8 秒无首字节 / 流中 15 秒无新内容立刻断开重连；429/5xx 退避重试；页面侧对瞬时错误 3s、6s 自动重试 |
| **不漏译** | 模型把 `W`、`ratio` 这类短梗原样返回时，自动再发一次强提示请求 |
| **覆盖面** | X 推文、简介、趋势栏、探索页；Reddit 帖子、正文、评论、右栏「近期帖子」、搜索结果、社区侧栏介绍（在 shadow DOM 里）、「管理社区」 |
| **花费透明** | 弹窗显示今日 / 本月 / 累计的段数、tokens 和金额；金额按每次请求当时的模型单价记账，换模型不串账；同一 Chrome 账号下多台电脑的用量自动合计 |

<p align="center"><img src="docs/popup.png" width="300" alt="弹窗"></p>

## 安装

1. 下载 [Releases](../../releases) 里的 zip 解压，或直接 clone 本仓库
2. Chrome 打开 `chrome://extensions`，开启右上角「开发者模式」，「加载已解压的扩展程序」选这个目录
3. 首次安装会自动打开设置页：粘贴任意一家的 API Key（自动识别服务商），点「测试」看到 ✓ 就行

0.10.0 起只请求 X 和 Reddit 两个站点的权限，其他网页**不注入、不读取、不发送任何内容**。弹窗底部的「复制诊断」会把当前页每条帖子的翻译状态和跳过原因复制到剪贴板，某条没被翻译时用它查原因。

## 服务商：选哪个

| | 硅基流动（默认） | Cerebras | OpenRouter |
|---|---|---|---|
| 默认模型 | `Qwen/Qwen3.6-35B-A3B` | `qwen-3.8-27b` | `google/gemini-3.1-flash-lite` |
| 第一条推文出现 | 0.75 s | **0.46 s** | 1.2 s |
| 6 条推文一批 | 1.1–1.5 s | **0.53 s** | 1.5 s |
| 每千条推文 | ≈ ¥0.3 | ≈ ¥0.6 | ≈ ¥0.4 |
| 拿 Key | [cloud.siliconflow.cn](https://cloud.siliconflow.cn/account/ak) | [cloud.cerebras.ai](https://cloud.cerebras.ai)（免费层 5 次/分钟不够用，需付费层） | [openrouter.ai/keys](https://openrouter.ai/keys) |
| 适合 | 国内直连、便宜省心 | 要最快最丝滑，译文也最地道（1850 tok/s 专用芯片） | 想试任何模型、或前两家都不通时兜底 |

<p align="center"><img src="docs/speed.png" width="640" alt="6 条推文翻完要多久：Cerebras 0.53s，硅基流动 1.3s，OpenRouter 1.5s，Gemini 3.8 Flash 2.7s，旧默认 Qwen3.5-35B 经常超时"></p>

表里三家是实测过的。其余服务商的默认模型取自各家 2026-09 的官方文档（快、便宜、关掉思考），没有逐一实测速度；换用后点「测试」看一眼延迟和译文。

> 数字是 2026-09 从日本家宽实测（同一批 6 条推文，各 6–12 轮，思考全部关闭）。为什么不是 Gemini 3.8 Flash / GPT / DeepSeek？Gemini 3 强制思考、首字节 1.6 秒且译文不如 Qwen；OpenRouter 每多一跳约 +1 秒；Groq / SambaNova 上的 gpt-oss、DeepSeek 要么强制思考要么中文一般。硅基流动上旧默认的 `Qwen3.5-35B-A3B` 约 30% 请求无响应，已自动迁移到 3.6。完整对比见下文。

<p align="center"><img src="docs/options.png" width="560" alt="设置页：服务商切换、Key、模型、显示方式、站点"></p>

### Key 自动识别怎么做的

- **看格式**：`csk-` 是 Cerebras，`gsk_` 是 Groq，`sk-or-` 是 OpenRouter，`sk-ant-` 是 Claude，`AIza` 是 Gemini，`32位十六进制.16位` 是智谱，UUID 是火山方舟……有独特格式的直接认出。
- **Key 只发给发它的那家公司**：`sk-` + 32 位十六进制既可能是 DeepSeek 也可能是阿里云百炼，这种格式撞车的情况会让你点一下选，**不会拿你的 Key 去别家试**。
- **国内 / 国际站自动判断**：同一家公司的国内站和国际站账号不通用（硅基流动、百炼、Kimi、智谱 / Z.ai、MiniMax），就在这家公司的两个站点各请求一次免费的 `/models`，哪个认这个 Key 就是哪个区，顺便拿到模型列表挑默认模型。
- 认不出的格式会提示手动选服务商；「其他（OpenAI 兼容）」可以填任意接口地址。

## 翻译是怎么做的

- **统一翻成简体中文**：所有外语（包括短句）及繁体中文均送译，简体中文保留；混排内容中的外语也送译。简体中文中仅夹有 LLM、API、macOS 等已知技术名称时不重复送译。
- **原地替换不破坏站点**：不动 React / Lit 管理的节点。原文子节点用 CSS 收成零尺寸，译文作为新节点追加，继承元素自己的字号行高。链接 / @ / 表情在发给模型前换成 `[[n]]` 占位符，译文回来后把克隆的原节点放回对应位置，点击时转发到原节点，站内跳转照常工作。站点重渲染（「显示更多」）时自动检测并重翻。
- **流式立即显示**：模型按 JSON 数组流式输出，哪一段先返回就立即显示；请求优先当前屏幕内、再按页面顺序。
- **异常批次自动恢复**：模型偶尔返回数量不对或格式损坏时，自动把这一批拆成单条并发重试；最终结果覆盖可能提前显示的不完整片段。
- **卡死与繁忙自愈**：每个请求两道看门狗——8 秒内没有首字节、或流式返回中途 15 秒没有新内容，立刻断开重连（硅基流动网关偶尔接受连接后不回任何数据，以前要干等 40 秒）；HTTP / 流内 429/502/503/504 和网络错误退避重试，遵守服务端 Retry-After；单次翻译连同重试最多 40 秒。页面侧对超时、繁忙等瞬时错误 3 秒、6 秒后自动重试两次。所有网页合计最多同时 3 个请求。
- **不和 X 自带的 Grok 翻译打架**：推文旁边有「翻译自 英语 · 显示原文」时这条推文完全交给 X。
- **按各家要求关思考**：`enable_thinking:false`（硅基流动、百炼）、`reasoning_effort:"none"`（Cerebras、OpenAI、Grok、Groq、Mistral，gpt-oss 最低 `low`）、`thinking:{type:"disabled"}`（DeepSeek、Kimi、智谱、豆包、MiniMax——DeepSeek 和豆包默认开着思考）、OpenRouter 的 `reasoning` 对象；Gemini 的接口遇到不认识的字段直接 400，所以什么都不发。Kimi、OpenAI、Claude 不接受自定义 temperature，就不发。个别接口不认 `stream_options` 时自动去掉重试。服务商表在 `providers.js`，再加一家只需加一行和 `manifest.json` 的 `host_permissions`。
- **本地缓存**：`chrome.storage.local` LRU 2000 条，刷新页面不重复扣费；后台进程内常驻内存、改动后 0.8 秒写回。

### 2026-09 实测

同一批 6 条推文（长推、俚语、中英混排、占位符、全大写），硅基流动顺序 8 次 + 3 路并发 12 批：`Qwen3.6-35B-A3B` 0 失败、平均 1.4–1.6 秒，¥1.8/¥10.8；`Qwen3.5-122B-A10B` 0 失败、2.3–2.6 秒、口语更地道，¥0.8/¥6.4；`GLM-4.5-Air` 0 失败、1.4 秒但偶有整条不翻，¥1/¥6；`Qwen3.8-27B` 3.5 秒；`DeepSeek-V4-Flash` 首字节 0.6–6 秒不稳；`Qwen3.5-35B-A3B` / `Qwen3.5-9B` 约 30% 请求无响应；`GLM-5.3`、`Kimi-K2.6` 慢或超时。跨服务商：Cerebras `qwen-3.8-27b` 首字节 0.37 秒、第一条推文 0.46 秒、整批 0.53 秒；OpenRouter 多一跳，同一个 Qwen3.6 从 1.1 秒变 2.1 秒，Gemini 3.8 Flash 强制思考 2.7 秒，Gemini 3.1 Flash-Lite 1.5 秒尚可。

## 评论过滤

0.11.0 起移除：不再折叠回复，帖子上也不再出现「隐藏」按钮，只保留翻译。

## 测试

```bash
node test/translate.test.js                               # 语言识别 + 模型输出解析 + 占位符
node test/sw.load.test.js                                 # 后台实际请求链：多脚本加载、排队/并发、流式、缓存、错误
# 启动下方本地服务器后，安装了 playwright 的环境可运行：
node test/browser.acceptance.js                          # 浏览器模拟验收（不调用真实 API）
node test/extension.real.js                              # 真实 Chromium 里解压加载整个扩展：权限、x.com 上翻译、独立窗口的弹窗
node test/providers.test.js                               # Key 识别只发给对应公司、国内/国际站判断、各家请求体、stream_options 回退
node test/stream-timeout.test.js                         # 流式返回卡住时正确超时
node test/stream.test.js                                 # SSE 尾帧、UTF-8 分块、JSON 兼容及服务错误
node test/retry.test.js                                  # 503 有限重试及 Retry-After
node test/stall.test.js                                  # 首字节 / 流中断看门狗断开重连，次数与总时限有界
SILICONFLOW_API_KEY=sk-... node test/translate.e2e.js     # 真实调用：译成中文、占位符保留、流式解析（CEREBRAS_API_KEY= / OPENROUTER_API_KEY= 同理）
python3 -m http.server 8766
open http://localhost:8766/test/translate.fixture.html    # 仿 X DOM，看原地翻译 / 原文切换 / 链接转发
open http://localhost:8766/test/ui.fixture.html           # 真实 popup.html / options.html + mock chrome
```

## 隐私

- **翻译**：只发段落文本（链接、@ 已换成占位符）到你填的接口；API Key 存 `chrome.storage.sync`；译文缓存在本机。内容脚本只注入 X 和 Reddit
- **本机**：译文缓存在 `chrome.storage.local`；key、各设备的用量计数在 `chrome.storage.sync`
- 完整隐私政策见 [PRIVACY.md](PRIVACY.md)

## 已知限制

- X 的帖子正文靠 `article` 里带 `lang` 的 `div` 识别（2026-12 起 X 去掉了 `data-testid`，旧结构仍兼容）；右栏热搜、个人简介还只认旧结构
- 拿不到粉丝数、注册时间等 DOM 里没有的信号
- Key 存在 `chrome.storage.sync`，随 Chrome 账号同步；不想同步就改成 `local`
- 无语言标记且只含中日共用汉字的短文本无法可靠区分

## 致谢与许可

- 上游：[zhuyansen/x-reply-filter](https://github.com/zhuyansen/x-reply-filter)（Jason Zhu，MIT）——评论过滤的规则、jev 判定和反馈闭环都来自那里
- 翻译引擎、三家服务商、卡死自愈、弹窗为本分支新增
- MIT License，见 [LICENSE](LICENSE)。仓库和安装包里不含任何 API Key，Key 只存在你浏览器的扩展存储里
