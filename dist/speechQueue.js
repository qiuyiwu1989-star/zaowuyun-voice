// 句级流式语音队列：一句一句地合成+播放，无缝拼接。
// 关键收益：模型吐出第一句就开读，不等整段生成完；后面句子的合成
// 与前面句子的播放重叠。所有段共用一个 AudioContext 和 nextTime 游标，
// 因此段与段之间衔接顺滑。
export function speechSupported() {
    return (typeof window !== "undefined" &&
        !!(window.AudioContext ||
            window.webkitAudioContext));
}
export function createSpeechQueue(opts) {
    const Ctor = window.AudioContext ||
        window.webkitAudioContext;
    // —— 抗抖动三件套（2026-08-08 球球老师真机踩出来的，见 PR 说明）——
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
    /** 发起一次 TTS 请求（不读 body）。 */
    function fire(text) {
        const ac = new AbortController();
        controllers.push(ac);
        inflight++;
        return fetch(opts.url, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(opts.voice ? { text, voice: opts.voice } : { text }),
            signal: ac.signal,
        }).catch(() => null);
    }
    async function synth(resP) {
        if (stopped)
            return;
        let res;
        try {
            res = await resP;
        }
        catch {
            return;
        }
        if (stopped || !res || !res.ok || !res.body)
            return;
        const rate = Number(res.headers.get("x-sample-rate")) || 24000;
        if (!ctx)
            ctx = new Ctor();
        const c = ctx;
        try {
            await c.resume();
        }
        catch {
            /* 某些浏览器无需 resume */
        }
        if (!started) {
            started = true;
            // 原来是 0.12s——手机网络上任何一个分片晚到超过 120ms，nextTime 就落到
            // currentTime 后面，被迫改排到"现在+0.02"，产生一个能听见的断点，而且之后
            // 每次晚到都再断一次。实测表现就是"TTS 很卡"。
            nextTime = c.currentTime + LEAD_SEC;
            opts.onStart?.();
        }
        const reader = res.body.getReader();
        let leftover = null;
        let pend = [];
        let pendBytes = 0;
        const minBytes = Math.floor(rate * 2 * MIN_PIECE_SEC); // int16 = 2 字节/采样
        const flush = () => {
            if (!pendBytes)
                return;
            const merged = new Uint8Array(pendBytes);
            let o = 0;
            for (const p of pend) {
                merged.set(p, o);
                o += p.length;
            }
            pend = [];
            pendBytes = 0;
            const int16 = new Int16Array(merged.buffer, 0, merged.length / 2);
            const f32 = new Float32Array(int16.length);
            for (let i = 0; i < int16.length; i++)
                f32[i] = int16[i] / 32768;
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
            if (chunk.done)
                break;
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
            // 攒够一定时长再排一个节点：网络分片可能很碎（实测 2 秒音频能切成 40 片），
            // 一片一个 AudioBufferSourceNode 会让时序绷得极紧，一点抖动就是可听见的断点。
            pend.push(bytes.slice(0, usable));
            pendBytes += usable;
            if (pendBytes >= minBytes)
                flush();
        }
        flush(); // 收尾：不足一片的也要播，否则每句最后一小截被吞掉
    }
    return {
        push(text) {
            const t = text.trim();
            if (!t || stopped)
                return;
            pending++;
            // 提前发请求能把 TTS 的固定启动开销和上一句的播放重叠掉；但**不能无限提前**，
            // 否则正在播的那句要跟后面所有句子抢带宽，分片晚到就卡。
            // 播放顺序始终由 chain 串行保证（谁先 push 谁先排上 nextTime），不会串句。
            const early = inflight < MAX_INFLIGHT ? fire(t) : null;
            chain = chain
                .then(() => synth(early ?? fire(t)))
                .catch(() => { })
                .then(() => {
                inflight = Math.max(0, inflight - 1);
                pending--;
                maybeDrain();
            });
        },
        /** 诊断：数据晚到、被迫重排的次数。>0 说明还在卡，可调大 leadSec。 */
        stats() {
            return { underruns };
        },
        end() {
            ended = true;
            maybeDrain();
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
export function takeSentences(full, from) {
    const tail = full.slice(from);
    const re = /[^。！？!?\n]*[。！？!?\n]+/g;
    const segments = [];
    let consumed = 0;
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