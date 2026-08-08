export type SpeechQueue = {
    push: (text: string) => void;
    end: () => void;
    stop: () => void;
    /** 诊断：数据晚到、被迫重排的次数。>0 说明播放在欠载，可调大 leadSec */
    stats: () => {
        underruns: number;
    };
};
export declare function speechSupported(): boolean;
export declare function createSpeechQueue(opts: {
    url: string;
    voice?: string;
    onStart?: () => void;
    onDrain?: () => void;
    /** 起播前的抖动缓冲（秒）。越大越不容易卡，代价是第一声晚一点。默认 0.35 */
    leadSec?: number;
    /** 每个音频节点至少这么长（秒），避免把很碎的网络分片一片一个节点排下去。默认 0.25 */
    minPieceSec?: number;
    /** 同时在途的 TTS 请求上限（1 个在播 + N-1 个预取）。默认 2 */
    maxInflight?: number;
}): SpeechQueue;
/**
 * 从流式文本里切出「已完成的整句」。返回新整句数组 + 新的已消费长度。
 * 句界：。！？!? 或换行。未闭合的尾巴留到下次。
 */
export declare function takeSentences(full: string, from: number): {
    segments: string[];
    next: number;
};
//# sourceMappingURL=speechQueue.d.ts.map