/**
 * 通话模式状态机 —— 免手连续语音对话的完整循环：
 *
 *   听(listening) → 识别(thinking) → [你的 LLM] → 说(speaking) → 自动回到听
 *
 * 这个 hook 只负责"听"和"说"，**LLM 由调用方掌控**：
 * 用户说完 → 触发 onUserSaid(text) → 你去调你自己的模型 → 把整句 push 回来朗读。
 *
 * 关键设计（都是踩坑换来的，别改）：
 * 1. **只在"听"阶段开麦**。思考/说话时必须关麦，否则会把自己的声音录进去（回声）。
 *    代价是没有"抢话打断"，用 interrupt() 手动打断代替。
 * 2. **同步门闩防重入**。双击开始/回听撞车会重复开麦、泄漏 MediaStream。
 * 3. **挂断竞态**：授权期间挂断要释放采集；转写结果回来时若已挂断要丢弃。
 * 4. **句级朗读**：整句一出就 say()，别等整段——合成与播放重叠才不卡。
 */
export type CallPhase = "idle" | "listening" | "thinking" | "speaking";
export type VoiceCallOptions = {
    /** 语音转文字接口：POST 原始 wav 字节 → {text} */
    asrUrl: string;
    /** 文字转语音接口：POST {text,voice} → 流式 PCM16（含 x-sample-rate 头） */
    ttsUrl: string;
    /** 音色（透传给 ttsUrl） */
    voice?: string;
    /**
     * 用户说完一句话时触发。在这里调你的 LLM，然后用 say() 逐句推回来朗读，
     * 结束时调 doneSaying()。不调 doneSaying 就不会自动回到"听"。
     */
    onUserSaid: (text: string, api: {
        say: (s: string) => void;
        doneSaying: () => void;
    }) => void;
    /** 麦克风权限被拒 */
    onMicDenied?: () => void;
    /** 说完静音多久算说完，默认 650ms */
    silenceMs?: number;
};
export type VoiceCall = {
    phase: CallPhase;
    /** 录音时的实时音量 0-1，用来画波形 */
    level: number;
    active: boolean;
    /** 最近一次识别出的用户原话（可用于界面回显，确认有没有听错） */
    lastHeard: string;
    supported: boolean;
    start: () => void;
    end: () => void;
    /** 打断当前的想/说，立刻回到听 */
    interrupt: () => void;
};
export declare function voiceCallSupported(): boolean;
export declare function useVoiceCall(opts: VoiceCallOptions): VoiceCall;
//# sourceMappingURL=useVoiceCall.d.ts.map