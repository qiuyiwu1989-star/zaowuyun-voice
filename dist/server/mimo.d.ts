export type MimoConfig = {
    baseUrl?: string;
    apiKey: string;
    ttsModel?: string;
    asrModel?: string;
    defaultVoice?: string;
};
export declare const SAMPLE_RATE = 24000;
/** 预置音色 */
export declare const VOICES: {
    id: string;
    gender: string;
}[];
/**
 * 语音转文字。
 * 坑：不是 /v1/audio/transcriptions（404），而是 /v1/chat/completions，
 * 音频放 **user 消息的 input_audio**。
 */
export declare function transcribe(cfg: MimoConfig, wav: ArrayBuffer, format?: string): Promise<string>;
/**
 * 文字转语音（流式）。返回原始 PCM16 字节流，前端用 Web Audio 边收边放。
 * 坑：待朗读文本放 **assistant 角色消息**，音频在 delta.audio.data（base64）。
 */
export declare function synthesizeStream(cfg: MimoConfig, text: string, voice?: string): Promise<ReadableStream<Uint8Array>>;
/** 剥掉 Markdown / emoji，避免朗读出奇怪符号 */
export declare function stripForSpeech(input: string): string;
//# sourceMappingURL=mimo.d.ts.map