export type VoiceCapture = {
    stop: () => void;
    cancel: () => void;
};
export declare function recorderSupported(): boolean;
export declare function startVoiceCapture(opts: {
    onResult: (wav: Blob) => void;
    /** 实时音量回调（0-1），用于画输入波形。每帧一次，约每 85ms */
    onLevel?: (level: number) => void;
    onNoSpeech?: () => void;
    onError?: (e: unknown) => void;
    silenceMs?: number;
    maxMs?: number;
    noSpeechMs?: number;
    /**
     * 对讲机模式（按住说话）：**不靠静音自动收尾**，只在调用 stop() 时结束。
     * 适合嘈杂环境或想说长句——VAD 会在句中停顿处误判"说完了"，按住说没这问题。
     */
    pushToTalk?: boolean;
}): Promise<VoiceCapture>;
//# sourceMappingURL=recorder.d.ts.map