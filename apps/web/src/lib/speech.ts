import { useCallback, useEffect, useRef, useState } from "react";

/**
 * Talking instead of typing, with the browser's own speech recognition.
 *
 * Chrome and Edge send the audio to their own recognition service; nothing goes
 * to this app's server but the text you then save. Firefox has no recogniser,
 * so the button hides itself there.
 */

interface Recognition {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((e: { resultIndex: number; results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
}

type RecognitionCtor = new () => Recognition;

function ctor(): RecognitionCtor | undefined {
  const w = window as unknown as { SpeechRecognition?: RecognitionCtor; webkitSpeechRecognition?: RecognitionCtor };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition;
}

export function useDictation(onText: (text: string) => void): {
  supported: boolean;
  listening: boolean;
  error: string | null;
  toggle: () => void;
} {
  const [listening, setListening] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const rec = useRef<Recognition | null>(null);
  const sink = useRef(onText);
  sink.current = onText;

  useEffect(() => () => rec.current?.stop(), []);

  const toggle = useCallback(() => {
    if (listening) {
      rec.current?.stop();
      return;
    }
    const Ctor = ctor();
    if (!Ctor) return;
    const r = new Ctor();
    r.lang = navigator.language || "en-IN";
    r.continuous = true;
    r.interimResults = false;
    r.onresult = (e) => {
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const result = e.results[i]!;
        if (result.isFinal) sink.current(result[0]!.transcript.trim());
      }
    };
    r.onerror = (e) => {
      setError(e.error === "not-allowed" ? "The browser was not allowed to use the microphone." : `Speech stopped: ${e.error}`);
    };
    r.onend = () => setListening(false);
    setError(null);
    rec.current = r;
    r.start();
    setListening(true);
  }, [listening]);

  return { supported: typeof window !== "undefined" && Boolean(ctor()), listening, error, toggle };
}
