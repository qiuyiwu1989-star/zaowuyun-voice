export type SpeechQueue = {
    push: (text: string) => void;
    end: () => void;
    stop: () => void;
};
export declare function speechSupported(): boolean;
/** 清空合成缓存（换音色等场景可主动调用；正常不需要） */
export declare function clearSpeechCache(): void;
export declare function createSpeechQueue(opts: {
    url: string;
    voice?: string;
    onStart?: () => void;
    onDrain?: () => void;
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