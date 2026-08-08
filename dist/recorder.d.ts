export type VoiceCapture = {
    stop: () => void;
    cancel: () => void;
};
export declare function recorderSupported(): boolean;
export declare function startVoiceCapture(opts: {
    onResult: (wav: Blob) => void;
    onNoSpeech?: () => void;
    onError?: (e: unknown) => void;
    silenceMs?: number;
    maxMs?: number;
    noSpeechMs?: number;
}): Promise<VoiceCapture>;
//# sourceMappingURL=recorder.d.ts.map