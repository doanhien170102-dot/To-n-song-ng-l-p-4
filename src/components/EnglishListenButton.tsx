import { useEffect, useRef, useState } from 'react';
import { Volume2, Square, Loader2, Info } from 'lucide-react';
import { audioManager } from '../services/audioManager.ts';
import {
  ensureQuestionAudio,
  getCachedQuestionAudio,
  isAiTtsCoolingDown,
  isWebSpeechSupported,
  playWebSpeechFallback,
  stopAllSpeech,
  warmQuestionAudioFromLocalCache,
  type ReadySpeechAudio,
} from '../services/ttsService.ts';
import type { Language } from '../types.ts';

let activeStopCallback: (() => void) | null = null;

export type TtsSpeedMode = 'normal' | 'slow';

const SPEED_RATE: Record<TtsSpeedMode, number> = {
  normal: 0.94,
  slow: 0.76,
};

const FALLBACK_NOTICE_VI =
  'Giọng đọc AI hiện tạm thời không khả dụng. Hệ thống đang chuyển sang giọng đọc dự phòng. Bạn vẫn có thể tiếp tục học tập.';
const FALLBACK_NOTICE_EN =
  'AI voice is temporarily unavailable. Switching to backup browser voice so you can continue learning.';

const DOUBLE_FAILURE_VI =
  'Không thể phát âm thanh lúc này. Bạn hãy chạm lại nút Nghe và kiểm tra thiết bị không ở chế độ im lặng nhé.';
const DOUBLE_FAILURE_EN =
  'Unable to play audio right now. Please tap Listen again and check that your device is not muted.';

function getSavedSpeed(): TtsSpeedMode {
  try {
    const val = window.localStorage.getItem('mw_tts_speed');
    return val === 'slow' ? 'slow' : 'normal';
  } catch {
    return 'normal';
  }
}

interface EnglishListenButtonProps {
  questionId: string;
  textEn?: string;
  lang: Language;
  compact?: boolean;
}

export function EnglishListenButton({
  questionId,
  textEn,
  lang,
  compact = false,
}: EnglishListenButtonProps) {
  const [loading, setLoading] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState<TtsSpeedMode>(getSavedSpeed);
  const [statusNotice, setStatusNotice] = useState<{
    tone: 'fallback' | 'error';
    text: string;
  } | null>(null);

  const requestSeqRef = useRef(0);
  const myStopRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    requestSeqRef.current += 1;
    setStatusNotice(null);
    setPlaying(false);
    setLoading(false);

    // Ask mobile browser to start populating speech voices passively before user tap
    if (isWebSpeechSupported()) {
      try {
        window.speechSynthesis.getVoices?.();
      } catch {
        // Ignore
      }
    }

    // Warm local Browser Cache API + server cached WAV on mount (even during AI cooldown)
    // so playback runs synchronously inside the tap handler without await breaking iOS gestures
    if (questionId && !getCachedQuestionAudio(questionId)) {
      void warmQuestionAudioFromLocalCache(questionId).then((localHit) => {
        if (localHit) return;
        return ensureQuestionAudio(questionId, {
          textEn,
          allowServerCacheCheckDuringCooldown: true,
        }).catch(() => {});
      });
    }

    return () => {
      requestSeqRef.current += 1;
      if (myStopRef.current && activeStopCallback === myStopRef.current) {
        activeStopCallback = null;
      }
      myStopRef.current = null;
      stopAllSpeech();
    };
  }, [questionId]);

  const handleSpeedChange = (nextSpeed: TtsSpeedMode) => {
    setSpeed(nextSpeed);
    try {
      window.localStorage.setItem('mw_tts_speed', nextSpeed);
    } catch {
      // Ignore storage errors
    }
    audioManager.play('click');
  };

  const triggerWebSpeechFallback = (seq: number): boolean => {
    const fallbackText = (textEn || '').trim();
    if (!fallbackText || !isWebSpeechSupported()) {
      if (seq === requestSeqRef.current) {
        setPlaying(false);
        setLoading(false);
        setStatusNotice({
          tone: 'error',
          text: lang === 'vi' ? DOUBLE_FAILURE_VI : DOUBLE_FAILURE_EN,
        });
      }
      return false;
    }

    if (activeStopCallback) {
      activeStopCallback();
      activeStopCallback = null;
    }

    const stopMe = () => {
      setPlaying(false);
    };
    myStopRef.current = stopMe;
    activeStopCallback = stopMe;

    setPlaying(true);
    setStatusNotice({
      tone: 'fallback',
      text: lang === 'vi' ? FALLBACK_NOTICE_VI : FALLBACK_NOTICE_EN,
    });

    const started = playWebSpeechFallback(fallbackText, {
      rate: SPEED_RATE[speed],
      onStart: () => {
        if (seq !== requestSeqRef.current) return;
        setPlaying(true);
      },
      onEnded: () => {
        if (activeStopCallback === stopMe) {
          activeStopCallback = null;
        }
        if (seq !== requestSeqRef.current) return;
        setPlaying(false);
      },
      onError: () => {
        if (activeStopCallback === stopMe) {
          activeStopCallback = null;
        }
        if (seq !== requestSeqRef.current) return;
        setPlaying(false);
        setStatusNotice({
          tone: 'error',
          text: lang === 'vi' ? DOUBLE_FAILURE_VI : DOUBLE_FAILURE_EN,
        });
      },
    });

    if (!started && seq === requestSeqRef.current) {
      if (activeStopCallback === stopMe) {
        activeStopCallback = null;
      }
      setPlaying(false);
      setStatusNotice({
        tone: 'error',
        text: lang === 'vi' ? DOUBLE_FAILURE_VI : DOUBLE_FAILURE_EN,
      });
    }

    return started;
  };

  const startCachedAudioPlayback = (ready: ReadySpeechAudio, seq: number) => {
    if (seq !== requestSeqRef.current) return;

    if (activeStopCallback) {
      activeStopCallback();
      activeStopCallback = null;
    }

    const stopMe = () => {
      setPlaying(false);
    };
    myStopRef.current = stopMe;
    activeStopCallback = stopMe;

    setPlaying(true);
    setStatusNotice(null);

    audioManager.playSpeech(ready.url, {
      preloadedEl: ready.audioEl,
      audioBuffer: ready.audioBuffer,
      rawBuffer: ready.rawBuffer,
      rate: SPEED_RATE[speed],
      onEnded: () => {
        if (activeStopCallback === stopMe) {
          activeStopCallback = null;
        }
        if (seq !== requestSeqRef.current) return;
        setPlaying(false);
      },
      onError: () => {
        if (activeStopCallback === stopMe) {
          activeStopCallback = null;
        }
        if (seq !== requestSeqRef.current) return;
        // If HTMLAudio + AudioContext both fail, fall back to Web Speech
        triggerWebSpeechFallback(seq);
      },
    });
  };

  const handleToggleListen = async () => {
    if (playing || loading) {
      requestSeqRef.current += 1;
      stopAllSpeech();
      setPlaying(false);
      setLoading(false);
      if (myStopRef.current && activeStopCallback === myStopRef.current) {
        activeStopCallback = null;
      }
      return;
    }

    if (activeStopCallback) {
      activeStopCallback();
      activeStopCallback = null;
    }

    const mySeq = ++requestSeqRef.current;
    setStatusNotice(null);

    // Path 1: Instant synchronous RAM cache playback (zero await — preserves iOS/iPadOS gesture)
    const ready = getCachedQuestionAudio(questionId);
    if (ready) {
      audioManager.unlock();
      startCachedAudioPlayback(ready, mySeq);
      return;
    }

    // Path 2: Synchronous Priority 3 fast path when AI TTS is cooling down
    // (Mount warm-up already checked Browser & Server cache; skip await so mobile Web Speech works)
    if (isAiTtsCoolingDown()) {
      audioManager.unlock();
      triggerWebSpeechFallback(mySeq);
      return;
    }

    // Path 3: Prime mobile audio elements & Web Speech SYNCHRONOUSLY before awaiting fetch
    stopAllSpeech();
    audioManager.primeSpeechForGesture({ primeWebSpeech: true });

    setLoading(true);
    try {
      const loaded = await ensureQuestionAudio(questionId, {
        textEn,
        allowServerCacheCheckDuringCooldown: true,
      });
      if (mySeq !== requestSeqRef.current) return;
      setLoading(false);
      startCachedAudioPlayback(loaded, mySeq);
    } catch {
      if (mySeq !== requestSeqRef.current) return;
      setLoading(false);
      // Priority 3: Web Speech fallback (with primed gesture on mobile)
      triggerWebSpeechFallback(mySeq);
    }
  };

  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={handleToggleListen}
          className={`inline-flex items-center gap-2 rounded-xl font-display font-bold transition-colors cursor-pointer whitespace-nowrap ${
            compact ? 'px-3 py-1.5 text-xs' : 'px-3.5 py-2 text-xs sm:text-sm'
          } ${
            playing
              ? 'bg-emerald-600 hover:bg-emerald-700 text-white shadow-xs'
              : 'bg-sky-600 hover:bg-sky-700 text-white shadow-xs'
          }`}
        >
          {loading ? (
            <Loader2 className={`${compact ? 'w-3.5 h-3.5' : 'w-4 h-4'} animate-spin`} />
          ) : playing ? (
            <Square className={`${compact ? 'w-3.5 h-3.5' : 'w-4 h-4'} fill-current`} />
          ) : (
            <Volume2 className={compact ? 'w-3.5 h-3.5' : 'w-4 h-4'} />
          )}
          <span>
            {loading
              ? lang === 'vi'
                ? 'Đang tải giọng đọc...'
                : 'Loading audio...'
              : playing
              ? lang === 'vi'
                ? 'Đang đọc · Dừng'
                : 'Playing · Stop'
              : lang === 'vi'
              ? 'Nghe câu hỏi (EN)'
              : 'Listen (EN)'}
          </span>
        </button>

        {!compact && (
          <div
            className="inline-flex items-center rounded-xl border border-slate-200 bg-slate-50 p-0.5 text-xs font-semibold"
            role="group"
            aria-label={lang === 'vi' ? 'Tốc độ đọc tiếng Anh' : 'English reading speed'}
          >
            <button
              type="button"
              onClick={() => handleSpeedChange('normal')}
              className={`px-2.5 py-1.5 rounded-lg transition-colors cursor-pointer whitespace-nowrap ${
                speed === 'normal'
                  ? 'bg-white text-sky-700 shadow-xs font-bold'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {lang === 'vi' ? 'Tốc độ vừa' : 'Normal (0.9x)'}
            </button>
            <button
              type="button"
              onClick={() => handleSpeedChange('slow')}
              className={`px-2.5 py-1.5 rounded-lg transition-colors cursor-pointer whitespace-nowrap ${
                speed === 'slow'
                  ? 'bg-white text-sky-700 shadow-xs font-bold'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {lang === 'vi' ? 'Đọc chậm' : 'Slow (0.8x)'}
            </button>
          </div>
        )}
      </div>

      {statusNotice && (
        <div
          role="status"
          aria-live="polite"
          className={`flex items-start gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium leading-snug ${
            statusNotice.tone === 'fallback'
              ? 'bg-amber-50 border border-amber-200 text-amber-800'
              : 'bg-rose-50 border border-rose-200 text-rose-700'
          }`}
        >
          <Info className="w-3.5 h-3.5 shrink-0 mt-0.5" />
          <span>{statusNotice.text}</span>
        </div>
      )}
    </div>
  );
}
