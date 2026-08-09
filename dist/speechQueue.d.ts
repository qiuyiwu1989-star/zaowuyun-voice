export type SpeechQueue = {
    push: (text: string) => void;
    end: () => void;
    stop: () => void;
    /** 诊断用：underruns = 数据晚到、被迫重排的次数。真机还卡就据此调 leadSec */
    stats: () => {
        underruns: number;
    };
};
export declare function speechSupported(): boolean;
/** 清空合成缓存（换音色等场景可主动调用；正常不需要） */
export declare function clearSpeechCache(): void;
export declare function createSpeechQueue(opts: {
    url: string;
    voice?: string;
    onStart?: () => void;
    onDrain?: () => void;
    /** 被浏览器自动播放策略挡住（AudioContext suspended）。上层可提示"点一下页面开启声音" */
    onBlocked?: () => void;
    /** 起播抖动缓冲，默认 0.35s。太小则任一分片晚到就断音 */
    leadSec?: number;
    /** 攒够多少秒再排一个音频节点，默认 0.25s。分片太碎会让时序绷太紧 */
    minPieceSec?: number;
    /** 最多几个 TTS 请求在途，默认 2（1 个在播 + 1 个预取） */
    maxInflight?: number;
}): SpeechQueue;
/**
 * 从流式文本里切出「已完成的整句」。返回新整句数组 + 新的已消费长度。
 * 句界：。！？!? 或换行。未闭合的尾巴留到下次。
 */
export declare function takeSentences(full: string, from: number, opts?: {
    firstChunkFast?: boolean;
}): {
    segments: string[];
    next: number;
};
//# sourceMappingURL=speechQueue.d.ts.map