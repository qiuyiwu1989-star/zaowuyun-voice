# @qiuyiwu1989-star/voice · 语音交互能力模组

给造物云生态里任何应用（深脑 / 略懂 / InnoLab / 问道…）加上**打电话一样的语音对话**。

从「问道」抽出来的实战代码。**它的价值不只是省 500 行，是省掉下面那些坑**——
这些每一条都是线上踩出来的，重踩一次少则半天，多则一次事故。

```
听(录音+静音检测) → 识别(ASR) → 你的 LLM → 说(句级流式朗读) → 自动接着听
```

---

## 三层，按需取用

| 层 | 用什么 | 适合 |
|---|---|---|
| **完整通话** | `useVoiceCall()` | 想要"打电话"体验，一个 hook 搞定 |
| **单项能力** | `startVoiceCapture()` / `createSpeechQueue()` | 只要录音、或只要朗读 |
| **服务端** | `server/mimo.ts` | 代理 MiMo，密钥只在服务端 |

---

## 安装（GitHub Packages）

包发布在 GitHub Packages，**装之前要先配 registry 和认证**（私有源必需，一次性）：

```bash
# 1) 在你的项目根目录建 .npmrc（把 <TOKEN> 换成有 read:packages 权限的 GitHub token）
cat >> .npmrc <<'NPMRC'
@qiuyiwu1989-star:registry=https://npm.pkg.github.com
//npm.pkg.github.com/:_authToken=<TOKEN>
NPMRC

# 2) 装
npm i @qiuyiwu1989-star/voice
```

> `.npmrc` 里有 token，**务必加进 .gitignore**。CI 里用 `NODE_AUTH_TOKEN` 环境变量替代。

Next.js 消费方无需额外配置（包已编译为 JS + 类型声明，`"use client"` 已保留）。

---

## 快速接入

### 1. 服务端：两个代理路由（密钥不下发前端）

```ts
// app/api/asr/route.ts
import { transcribe } from "@qiuyiwu1989-star/voice/server/mimo";
export async function POST(req: Request) {
  const wav = await req.arrayBuffer();
  if (wav.byteLength > 8_000_000) return new Response("too large", { status: 413 });
  const text = await transcribe({ apiKey: process.env.LLM_API_KEY! }, wav);
  return Response.json({ text });
}

// app/api/tts/route.ts
import { synthesizeStream, stripForSpeech, SAMPLE_RATE } from "@qiuyiwu1989-star/voice/server/mimo";
export async function POST(req: Request) {
  const { text, voice } = await req.json();
  const stream = await synthesizeStream(
    { apiKey: process.env.LLM_API_KEY! },
    stripForSpeech(text).slice(0, 800),
    voice
  );
  return new Response(stream, {
    headers: { "content-type": "application/octet-stream", "x-sample-rate": String(SAMPLE_RATE) },
  });
}
```

### 2. 前端：一个 hook

```tsx
import { useVoiceCall, takeSentences } from "@qiuyiwu1989-star/voice";

const call = useVoiceCall({
  asrUrl: "/api/asr",
  ttsUrl: "/api/tts",
  voice: "苏打",
  onUserSaid: async (text, { say, doneSaying }) => {
    // 用户说完了。这里调你自己的 LLM，整句一出就 say()，说完 doneSaying()
    const res = await fetch("/api/chat", { method: "POST", body: JSON.stringify({ text }) });
    const reader = res.body!.getReader();
    const dec = new TextDecoder();
    let acc = "", spoken = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      acc += dec.decode(value, { stream: true });
      const { segments, next } = takeSentences(acc, spoken); // 切出已完成的整句
      segments.forEach(say);
      spoken = next;
    }
    const tail = acc.slice(spoken).trim();
    if (tail) say(tail);
    doneSaying(); // 不调这个就不会自动回到"听"
  },
});

// call.phase: idle | listening | thinking | speaking
// call.start() / call.end() / call.interrupt()
// call.lastHeard  ← 识别出的原话，建议显示出来（用户能看出有没有听错）
```

**需要 HTTPS**（`getUserMedia` 要安全上下文），localhost 除外。

---

## 坑（每条都真实踩过）

### 1. 浏览器自带的语音识别，国内用不了
Chrome 的 Web Speech API（`webkitSpeechRecognition`）**走谷歌服务器，国内被墙**。
最初图省事用了它，结果通话永远卡在"在听你说……"。
→ 本模组走**录音 + MiMo ASR**，不碰它。

> 通用教训：国内产品凡"浏览器自带的云能力"，先怀疑是不是走谷歌。

### 2. MiMo 的 ASR/TTS 不在常规位置
`/v1/audio/speech`、`/v1/audio/transcriptions` 都是 **404**。两者都走 `/v1/chat/completions`：
- **TTS**：待读文本放 **assistant** 消息，音频在 `delta.audio.data`
- **ASR**：音频放 **user** 消息的 `input_audio`

`server/mimo.ts` 已经封好，不用自己试。

### 3. 延迟的真凶：**第一句太长** + 提示词太长（实测把 5.9s 压到 3.0s）

先量后改。一次真实链路的分段实测（服务器侧中位数）：

| 环节 | 优化前 | 优化后 | 怎么改的 |
|---|---|---|---|
| VAD 等静音 | 900ms | 650ms | 阈值调紧 |
| ASR | 765ms | 854ms | 降采样 16kHz（本机看不出，移动网省更多） |
| **LLM 到可朗读** | **3526ms** | **860ms** | ↓ 见下 |
| TTS 首声 | 693ms | 665ms | — |
| **合计** | **5884ms** | **3029ms** | **-49%** |

LLM 那 2.7 秒是这么省的，两条独立的杠杆：

**① 让第一句变短（最大单项）。** 原来首句 43 字——首字 1.5s 就出来了，
却要等整句凑完才开口，**白等 2 秒**。在提示词里加一条"第一句不超过 12 字，
先接住再展开"，首句 43 字→8 字，实测 2147ms→883ms。

**② 首块允许在逗号处切**（`takeSentences(..., {firstChunkFast:true})`）。
只对第一块这么做，后面仍按整句，听感自然。

**③ 提示词砍到只留"影响对话行为"的部分**。语音场景用不上的（联网研究流程、
长篇输出模板、方法明细表…）纯拖累 TTFT：实测 1.8 万字→2.5 千字，
首字 1460ms→438ms。**砍"不适用"的，别砍"有用"的**——砍完必须回归测行为。
完整系统提示词几万字时，MiMo 冷缓存要重算，**首句能到 10-15 秒**。三件套缺一不可：
另外两条必备：**关掉思考**（`thinking:{type:"disabled"}`）、**句级流式朗读**（模组已内置）。

模型选 `mimo-v2.5` 而不是 `pro`：实测 pro 解码 ~7 tok/s、首句 2.7s；v2.5 26 tok/s、首句 1.4s，口语短回答质量不掉。

**基线**：服务器侧量，首字 0.6–1.0s。偶发 3s+ 是网关波动。
> 量延迟必须在服务器上量。本地打公网含跨境往返（+3s），量的是假象。

### 4. 播放卡顿的三个原因（球球老师真机踩出来的）

线上日志全是 200、零错误、没有 429——**不是请求失败，是播放本身在抖**。三个原因：

| 原因 | 现象 | 修法 |
|---|---|---|
| 起播缓冲只有 120ms | 任一分片晚到 >120ms，时间游标就落到"现在"后面，被迫改排 → 一个能听见的断点，之后每次晚到再断一次 | 提到 **0.35s**（`leadSec` 可调） |
| 一个网络分片排一个音频节点 | 实测 2 秒音频能被切成 40 片，时序绷得极紧 | 攒够 **0.25s** 再排（`minPieceSec`），40 片并成 8 个节点；流末尾强制 flush，别吞掉最后一小截 |
| 预取无上限 | 正在播的那句要跟后面所有句子抢带宽，分片更容易晚到 | **`maxInflight: 2`**（1 个在播 + 1 个预取），两头好处都要 |

`stats().underruns` 记录"数据晚到被迫重排"的次数——真机还卡就据此调 `leadSec`，不用靠感觉猜。

> **升级注意**：默认值变了，起播晚约 0.23s 换更稳的播放。要旧行为传 `leadSec: 0.12`。

测试：`test/speechqueue-jitter.test.mjs`（零依赖，不需要音频设备/网络）四项——
分片合并 / 抖动缓冲 / 节点间无空隙 / 并发上限。每项都做过变异验证（把参数改回出问题的值，该项确实失败）。

### 5. 只在"听"阶段开麦
思考/说话时**必须关麦**，否则会录进自己的声音（回声、自问自答）。
代价：没有"抢话打断"。补偿：`call.interrupt()` 手动打断。

### 6. 重入和挂断竞态（模组已处理）
- 双击开始/回听撞车 → 重复开麦、**MediaStream 泄漏、麦克风常亮**。用同步门闩挡。
- `getUserMedia` 授权期间挂断 → 授权回来后采集照常启动，**挂断了还在发消息**。用 stale 检查丢弃。

### 7. TTS 流式收到 `[DONE]` 要立刻收尾
MiMo 发完不一定关连接，死等 socket 关闭会把响应挂到超时。

### 8. 若接了"读用户资料"的能力（grounding）
- 检索超时必须**硬竞速**（`Promise.race`）。只用 `AbortController` 掐不断已发出的请求，
  实测能把首字拖到 14 秒。
- **必须按用户隔离**：一把全局 key 去读/写"某个人的"数据，等于所有访客都在读那个人的隐私。
  这个错我犯过，是真实泄露。作用域在服务端强制，默认关闭（fail-closed）。

---

## 依赖

`recorder.ts` / `speechQueue.ts` **零依赖**（纯 Web API），直接拷也能用。
`useVoiceCall.ts` 需要 React 18+。服务端需要 Node 18+（用到 fetch/ReadableStream）。

## 浏览器要求

Chrome / Edge / Safari 14+。需要 `getUserMedia` + `AudioContext`，
用 `voiceCallSupported()` 做特性检测，不支持时降级到打字。
