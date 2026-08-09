// 句级流式语音队列：一句一句地合成+播放，无缝拼接。
// 关键收益：模型吐出第一句就开读，不等整段生成完；后面句子的合成
// 与前面句子的播放重叠。所有段共用一个 AudioContext 和 nextTime 游标，
// 因此段与段之间衔接顺滑。
export function speechSupported() {
    return (typeof window !== "undefined" &&
        !!(window.AudioContext ||
            window.webkitAudioContext));
}
const audioCache = new Map();
const CACHE_MAX = 12;
const CACHE_MAX_SAMPLES = 24000 * 60;
function cacheKey(text, voice) {
    return `${voice || ""}\u0000${text}`;
}
function cacheGet(k) {
    const hit = audioCache.get(k);
    if (hit) {
        audioCache.delete(k); // LRU：命中即刷新
        audioCache.set(k, hit);
    }
    return hit;
}
function cachePut(k, v) {
    if (v.pcm.length > CACHE_MAX_SAMPLES)
        return; // 太长不缓存
    audioCache.set(k, v);
    while (audioCache.size > CACHE_MAX) {
        const oldest = audioCache.keys().next().value;
        if (oldest === undefined)
            break;
        audioCache.delete(oldest);
    }
}
/** 清空合成缓存（换音色等场景可主动调用；正常不需要） */
export function clearSpeechCache() {
    audioCache.clear();
}
export function createSpeechQueue(opts) {
    const Ctor = window.AudioContext ||
        window.webkitAudioContext;
    // —— 抗抖动三件套（2026-08-08 球球老师真机验证，从 sync 分支移植）——
    // 真机反馈"TTS 很卡"，但生产日志全是 200、零错误——不是请求失败，是播放在抖。
    const LEAD_SEC = opts.leadSec ?? 0.35;
    const MIN_PIECE_SEC = opts.minPieceSec ?? 0.25;
    const MAX_INFLIGHT = opts.maxInflight ?? 2;
    let inflight = 0;
    let underruns = 0; // 数据晚到、被迫重排的次数，诊断用
    let ctx = null;
    let nextTime = 0;
    let started = false;
    let stopped = false;
    let ended = false;
    let pending = 0;
    let chain = Promise.resolve();
    const sources = [];
    const controllers = [];
    function cleanup() {
        if (ctx) {
            ctx.close().catch(() => { });
            ctx = null;
        }
    }
    function maybeDrain() {
        if (!ended || pending > 0 || stopped)
            return;
        const c = ctx;
        const waitMs = c ? Math.max(0, (nextTime - c.currentTime) * 1000) + 90 : 0;
        setTimeout(() => {
            if (stopped)
                return;
            opts.onDrain?.();
            cleanup();
        }, waitMs);
    }
    /** 把一段 PCM 排进播放时间轴（缓存命中和流式收流共用） */
    function schedule(f32, rate) {
        const c = ctx;
        if (!c || stopped || f32.length === 0)
            return;
        const buf = c.createBuffer(1, f32.length, rate);
        buf.copyToChannel(f32, 0);
        const src = c.createBufferSource();
        src.buffer = buf;
        src.connect(c.destination);
        // nextTime 落后于当前时间 = 数据晚到、已经断了一次
        if (nextTime < c.currentTime)
            underruns++;
        const at = Math.max(nextTime, c.currentTime + 0.02);
        src.start(at);
        nextTime = at + buf.duration;
        sources.push(src);
    }
    /** 起播前的通用准备：建 ctx、对齐时间游标、触发 onStart */
    async function ensureStarted() {
        if (!ctx)
            ctx = new Ctor();
        const c = ctx;
        try {
            await c.resume();
        }
        catch {
            /* 某些浏览器无需 resume */
        }
        // 浏览器自动播放策略：没有用户手势时 AudioContext 会停在 suspended，
        // 这时把音频排进去是**静默失败**——听不到任何声音，也没有报错。
        // 挂一次性手势监听自愈，并通知上层可以提示用户。
        if (c.state === "suspended") {
            opts.onBlocked?.();
            const unlock = () => {
                c.resume().catch(() => { });
                window.removeEventListener("pointerdown", unlock);
                window.removeEventListener("keydown", unlock);
            };
            window.addEventListener("pointerdown", unlock, { once: true });
            window.addEventListener("keydown", unlock, { once: true });
        }
        if (stopped)
            return null;
        if (!started) {
            started = true;
            // 原来是 0.12s——手机网络上任何一个分片晚到超过 120ms，nextTime 就落到
            // currentTime 后面，被迫改排到"现在+0.02"，产生一个能听见的断点，
            // 而且之后每次晚到都再断一次。实测表现就是"TTS 很卡"。
            nextTime = c.currentTime + LEAD_SEC;
            opts.onStart?.();
        }
        return c;
    }
    /**
     * 发起一次 TTS 请求（不读 body），或直接返回缓存命中。
     * 提前发能把 TTS 的固定启动开销和上一句的播放重叠掉——但不能无限提前，
     * 否则正在播的那句要跟后面所有句子抢带宽，分片更容易晚到就卡。
     */
    function fire(text) {
        const hit = cacheGet(cacheKey(text, opts.voice));
        if (hit)
            return { cached: hit, counted: false };
        const ac = new AbortController();
        controllers.push(ac);
        inflight++;
        return {
            counted: true,
            res: fetch(opts.url, {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify(opts.voice ? { text, voice: opts.voice } : { text }),
                signal: ac.signal,
            }).catch(() => null),
        };
    }
    async function synth(text, pre) {
        if (stopped)
            return;
        const key = cacheKey(text, opts.voice);
        // 缓存命中：重听同一段不再花钱合成
        if (pre.cached) {
            if (!(await ensureStarted()))
                return;
            schedule(pre.cached.pcm, pre.cached.rate);
            return;
        }
        let res;
        try {
            res = (await pre.res) ?? null;
        }
        catch {
            return;
        }
        if (stopped || !res || !res.ok || !res.body)
            return;
        const rate = Number(res.headers.get("x-sample-rate")) || 24000;
        if (!(await ensureStarted()))
            return;
        const reader = res.body.getReader();
        let leftover = null;
        const collected = []; // 收全了存进缓存，供重听复用
        let complete = false;
        // 攒够一定时长再排一个节点：网络分片可能很碎（实测 2 秒音频能切成 40 片），
        // 一片一个 AudioBufferSourceNode 会让时序绷得极紧，一点抖动就是可听见的断点。
        let pend = [];
        let pendBytes = 0;
        const minBytes = Math.floor(rate * 2 * MIN_PIECE_SEC); // int16 = 2 字节/采样
        const flushPieces = () => {
            if (!pendBytes)
                return;
            const merged = new Uint8Array(pendBytes);
            let o = 0;
            for (const pc of pend) {
                merged.set(pc, o);
                o += pc.length;
            }
            pend = [];
            pendBytes = 0;
            const int16 = new Int16Array(merged.buffer, 0, merged.length / 2);
            const f32 = new Float32Array(int16.length);
            for (let i = 0; i < int16.length; i++)
                f32[i] = int16[i] / 32768;
            collected.push(f32);
            schedule(f32, rate);
        };
        for (;;) {
            let chunk;
            try {
                chunk = await reader.read();
            }
            catch {
                break;
            }
            if (stopped) {
                reader.cancel().catch(() => { });
                break;
            }
            if (chunk.done) {
                complete = true;
                break;
            }
            let bytes = chunk.value;
            if (!bytes || bytes.length === 0)
                continue;
            if (leftover) {
                const merged = new Uint8Array(leftover.length + bytes.length);
                merged.set(leftover);
                merged.set(bytes, leftover.length);
                bytes = merged;
                leftover = null;
            }
            const usable = bytes.length - (bytes.length % 2);
            if (usable < bytes.length)
                leftover = bytes.slice(usable);
            if (usable === 0)
                continue;
            pend.push(bytes.slice(0, usable));
            pendBytes += usable;
            if (pendBytes >= minBytes)
                flushPieces();
        }
        flushPieces(); // 收尾：不足一片的也要播，否则每句最后一小截被吞掉
        // 完整收到才入缓存（中途被打断的是残段，缓存了会放出半句）
        if (complete && !stopped && collected.length) {
            let n = 0;
            for (const c of collected)
                n += c.length;
            const all = new Float32Array(n);
            let o = 0;
            for (const c of collected) {
                all.set(c, o);
                o += c.length;
            }
            cachePut(key, { pcm: all, rate });
        }
    }
    return {
        push(text) {
            const t = text.trim();
            if (!t || stopped)
                return;
            pending++;
            // 播放顺序始终由 chain 串行保证（谁先 push 谁先排上 nextTime），不会串句。
            const early = inflight < MAX_INFLIGHT ? fire(t) : null;
            chain = chain
                .then(() => {
                const f = early ?? fire(t);
                return synth(t, f).finally(() => {
                    if (f.counted)
                        inflight = Math.max(0, inflight - 1);
                });
            })
                .catch(() => { })
                .then(() => {
                pending--;
                maybeDrain();
            });
        },
        end() {
            ended = true;
            maybeDrain();
        },
        stats() {
            return { underruns };
        },
        stop() {
            if (stopped)
                return;
            stopped = true;
            for (const a of controllers) {
                try {
                    a.abort();
                }
                catch {
                    /* ignore */
                }
            }
            for (const s of sources) {
                try {
                    s.stop();
                }
                catch {
                    /* ignore */
                }
            }
            cleanup();
        },
    };
}
/**
 * 从流式文本里切出「已完成的整句」。返回新整句数组 + 新的已消费长度。
 * 句界：。！？!? 或换行。未闭合的尾巴留到下次。
 */
export function takeSentences(full, from, opts) {
    const tail = full.slice(from);
    const segments = [];
    let consumed = 0;
    // 抢首声：**第一块**允许在逗号/顿号/分号处就切出去朗读。
    // 语音是边生成边读的，等一整句才开口会白等 1-2 秒（实测首句 43 字时多等 2s）。
    // 只对第一块这么做——后面的块已经在播放中，按整句切更自然。
    if (opts?.firstChunkFast && from === 0) {
        const m = /^[^。！？!?\n]*?[，、；,;]/.exec(tail);
        if (m && m[0].trim().length >= 6) {
            const seg = m[0].replace(/[，、；,;]\s*$/, "").trim();
            if (seg) {
                segments.push(seg);
                consumed = m[0].length;
            }
        }
    }
    const re = /[^。！？!?\n]*[。！？!?\n]+/g;
    re.lastIndex = consumed;
    let m;
    while ((m = re.exec(tail))) {
        const seg = m[0].trim();
        if (seg)
            segments.push(seg);
        consumed = re.lastIndex;
    }
    return { segments, next: from + consumed };
}
//# sourceMappingURL=speechQueue.js.map