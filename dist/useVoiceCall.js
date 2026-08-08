"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { startVoiceCapture, recorderSupported } from "./recorder";
import { createSpeechQueue, speechSupported } from "./speechQueue";
export function voiceCallSupported() {
    return recorderSupported() && speechSupported();
}
export function useVoiceCall(opts) {
    const [phase, setPhase] = useState("idle");
    const [active, setActive] = useState(false);
    const [lastHeard, setLastHeard] = useState("");
    const [level, setLevel] = useState(0);
    const [supported, setSupported] = useState(false);
    const captureRef = useRef(null);
    const capturingRef = useRef(false); // 同步门闩，防重入
    const activeRef = useRef(false);
    const queueRef = useRef(null);
    const listenRef = useRef(null);
    const optsRef = useRef(opts);
    optsRef.current = opts;
    useEffect(() => {
        setSupported(voiceCallSupported());
    }, []);
    const stopSpeaking = useCallback(() => {
        queueRef.current?.stop();
        queueRef.current = null;
    }, []);
    const listen = useCallback(async () => {
        if (capturingRef.current)
            return; // 门闩：已在采集就不重入
        capturingRef.current = true;
        stopSpeaking();
        setPhase("listening");
        const startedActive = activeRef.current;
        const stale = () => startedActive && !activeRef.current; // 挂断竞态
        const done = () => {
            capturingRef.current = false;
            captureRef.current = null;
            setLevel(0);
        };
        const relisten = () => {
            if (activeRef.current)
                setTimeout(() => activeRef.current && listenRef.current?.(), 350);
        };
        try {
            const cap = await startVoiceCapture({
                silenceMs: optsRef.current.silenceMs ?? 650,
                onLevel: setLevel,
                onResult: async (wav) => {
                    done();
                    if (stale())
                        return;
                    setPhase("thinking");
                    let text = "";
                    try {
                        const res = await fetch(optsRef.current.asrUrl, {
                            method: "POST",
                            headers: { "content-type": "audio/wav" },
                            body: wav,
                        });
                        if (res.ok)
                            text = (await res.json()).text?.trim() || "";
                    }
                    catch {
                        /* 网络错：当作没听清 */
                    }
                    if (stale())
                        return;
                    if (!text)
                        return relisten();
                    setLastHeard(text);
                    // 建新队列前必须停掉旧的：每个队列有独立的 AudioContext 和时间游标，
                    // 两个同时活着会各排各的时间轴 → 声音重叠
                    stopSpeaking();
                    // 交给调用方的 LLM；它用 say/doneSaying 把结果推回来
                    const q = createSpeechQueue({
                        url: optsRef.current.ttsUrl,
                        voice: optsRef.current.voice,
                        onStart: () => setPhase("speaking"),
                        onDrain: () => {
                            queueRef.current = null;
                            relisten(); // 说完自动接着听——通话循环的闭合点
                        },
                    });
                    queueRef.current = q;
                    optsRef.current.onUserSaid(text, {
                        say: (s) => q.push(s),
                        doneSaying: () => q.end(),
                    });
                },
                onNoSpeech: () => {
                    done();
                    relisten();
                },
                onError: (e) => {
                    done();
                    const name = e?.name || "";
                    if (/NotAllowed|Security|Permission/i.test(name)) {
                        activeRef.current = false;
                        setActive(false);
                        setPhase("idle");
                        optsRef.current.onMicDenied?.();
                    }
                    else
                        relisten();
                },
            });
            // 授权期间被挂断：释放刚开的采集，别让麦克风常亮
            if (stale()) {
                cap.cancel();
                done();
                return;
            }
            captureRef.current = cap;
        }
        catch {
            done();
        }
    }, [stopSpeaking]);
    useEffect(() => {
        listenRef.current = listen;
    }, [listen]);
    const start = useCallback(() => {
        activeRef.current = true;
        setActive(true);
        setLastHeard("");
        listen();
    }, [listen]);
    const end = useCallback(() => {
        activeRef.current = false;
        setActive(false);
        captureRef.current?.cancel();
        captureRef.current = null;
        capturingRef.current = false;
        stopSpeaking();
        setPhase("idle");
    }, [stopSpeaking]);
    const interrupt = useCallback(() => {
        captureRef.current?.cancel();
        captureRef.current = null;
        capturingRef.current = false;
        stopSpeaking();
        setTimeout(() => activeRef.current && listenRef.current?.(), 150);
    }, [stopSpeaking]);
    // 卸载清理：别泄漏麦克风和 AudioContext
    useEffect(() => () => {
        activeRef.current = false;
        captureRef.current?.cancel();
        queueRef.current?.stop();
    }, []);
    return { phase, active, level, lastHeard, supported, start, end, interrupt };
}
//# sourceMappingURL=useVoiceCall.js.map