// convkit · 语音队列抗抖动测试（零依赖，node 直接跑，不需要音频设备/网络）
//   node web/lib/tests/speechqueue-jitter.test.mjs
//
// 盯的是 2026-08-08 真机反馈"TTS 很卡"的两个根因：
//   1. 网络分片很碎时，一片排一个音频节点 → 时序太紧，一点抖动就是可听见的断点。
//      修法：攒够 MIN_PIECE_SEC 再排一个节点。
//   2. push 几句就同时抓几句 → 正在播的那句跟后面几句抢带宽，分片更容易晚到。
//      修法：在途请求上限 MAX_INFLIGHT（1 个在播 + 1 个预取）。

let now = 0;
const scheduled = [];      // 每次 src.start(at) 记一笔
let liveFetches = 0, peakFetches = 0;

class FakeSource {
  constructor() { this.buffer = null; }
  connect() {}
  start(at) { scheduled.push({ at, dur: this.buffer.duration }); }
  stop() {}
}
class FakeCtx {
  get currentTime() { return now; }
  createBuffer(ch, len, rate) {
    return { duration: len / rate, copyToChannel() {} };
  }
  createBufferSource() { return new FakeSource(); }
  resume() { return Promise.resolve(); }
  close() { return Promise.resolve(); }
}
globalThis.window = { AudioContext: FakeCtx };
globalThis.AbortController = class { constructor(){ this.signal = {}; } abort() {} };
// 这个包内部自己 POST，打桩 fetch 来喂假音频；每个用例前用 setStream 决定切几片
let STREAM = [2.0, 40];
const setStream = (sec, n) => { STREAM = [sec, n]; };
globalThis.fetch = async () => fakeResponse(STREAM[0], STREAM[1]);

const RATE = 24000;
/** 造一个把 totalSec 秒音频切成 nChunks 片吐出来的响应 */
function fakeResponse(totalSec, nChunks) {
  const totalBytes = Math.floor(RATE * 2 * totalSec);
  const per = Math.floor(totalBytes / nChunks / 2) * 2;
  let sent = 0, i = 0;
  liveFetches++; peakFetches = Math.max(peakFetches, liveFetches);
  return {
    ok: true,
    headers: { get: (k) => (k === 'x-sample-rate' ? String(RATE) : null) },
    body: {
      getReader: () => ({
        read: async () => {
          if (i++ >= nChunks || sent >= totalBytes) { liveFetches--; return { done: true }; }
          const n = Math.min(per, totalBytes - sent); sent += n;
          return { done: false, value: new Uint8Array(n) };
        },
        cancel: async () => { liveFetches--; },
      }),
    },
  };
}

const { createSpeechQueue } = await import('../dist/speechQueue.js');

function reset() { scheduled.length = 0; liveFetches = 0; peakFetches = 0; now = 0; }
const done = (q) => new Promise((r) => { q.__drain = r; });

// ── 1. 碎片要被合并，不能一片一个节点 ──────────────────────────────
reset(); setStream(2.0, 40);
{
  const q = createSpeechQueue({
    url: '/api/tts',
    onDrain: () => q.__drain && q.__drain(),
  });
  q.push('一句话。'); q.end();
  await done(q);
  const nodes = scheduled.length;
  // 2 秒 / 0.25 秒 ≈ 8 个节点上下，远少于 40
  console.log(`1. 40 个网络分片 → 排了 ${nodes} 个音频节点`);
  console.log(`   ${nodes < 15 ? '✅ 已合并' : '❌ 仍然一片一个节点'}`);
  if (nodes >= 15) process.exitCode = 1;
}

// ── 2. 起播要留足抖动缓冲 ────────────────────────────────────────
reset(); setStream(1.0, 10);
{
  const q = createSpeechQueue({
    url: '/api/tts',
    onDrain: () => q.__drain && q.__drain(),
  });
  q.push('一句话。'); q.end();
  await done(q);
  const lead = scheduled[0].at - 0;   // now 一直是 0
  console.log(`2. 第一个节点排在 ${lead.toFixed(2)}s 之后`);
  console.log(`   ${lead >= 0.3 ? '✅ 缓冲足够' : '❌ 缓冲太小（原来是 0.12s，一抖就断）'}`);
  if (lead < 0.3) process.exitCode = 1;
}

// ── 3. 音频要连续，不能有洞 ──────────────────────────────────────
reset();
{
  const q = createSpeechQueue({
    url: '/api/tts',
    onDrain: () => q.__drain && q.__drain(),
  });
  q.push('第一句。'); q.push('第二句。'); q.end();
  await done(q);
  let gaps = 0;
  for (let i = 1; i < scheduled.length; i++) {
    const prevEnd = scheduled[i - 1].at + scheduled[i - 1].dur;
    if (scheduled[i].at - prevEnd > 1e-6) gaps++;
  }
  console.log(`3. ${scheduled.length} 个节点之间有 ${gaps} 个空隙（含句子交界）`);
  console.log(`   ${gaps === 0 ? '✅ 完全连续' : '❌ 有断点'}`);
  if (gaps !== 0) process.exitCode = 1;
}

// ── 4. 在途请求不能无限并发 ──────────────────────────────────────
reset();
{
  const q = createSpeechQueue({
    url: '/api/tts',
    onDrain: () => q.__drain && q.__drain(),
  });
  for (let i = 0; i < 6; i++) q.push(`第${i}句。`);
  q.end();
  await done(q);
  console.log(`4. push 了 6 句，同时在途最多 ${peakFetches} 个请求`);
  console.log(`   ${peakFetches <= 2 ? '✅ 有上限' : '❌ 无限并发，会跟正在播的抢带宽'}`);
  if (peakFetches > 2) process.exitCode = 1;
}

console.log(process.exitCode ? '\n有失败项' : '\n全部通过');
