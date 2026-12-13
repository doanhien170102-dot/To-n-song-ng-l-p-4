export type SoundEvent =
  | 'correct'
  | 'incorrect'
  | 'click'
  | 'next'
  | 'drag_drop'
  | 'matching'
  | 'submit'
  | 'lesson_complete'
  | 'topic_complete'
  | 'game_victory'
  | 'lab_start'
  | 'assembly'
  | 'train_start'
  | 'train_boost';

const AUDIO_PATHS: Record<Exclude<SoundEvent, 'lab_start' | 'assembly' | 'train_start' | 'train_boost'> | 'background_music', string> = {
  correct: '/audio/correct.mp3',
  incorrect: '/audio/incorrect.mp3?v=2',
  click: '/audio/click.mp3',
  next: '/audio/next.mp3',
  drag_drop: '/audio/drag_drop.mp3',
  matching: '/audio/matching.mp3',
  submit: '/audio/submit.mp3',
  lesson_complete: '/audio/lesson_complete.mp3',
  topic_complete: '/audio/topic_complete.mp3',
  game_victory: '/audio/game_victory.mp3',
  background_music: '/audio/background_music.mp3',
};

type FetchableSoundEvent = Exclude<SoundEvent, 'lab_start' | 'assembly' | 'train_start' | 'train_boost'>;

const SFX_EVENTS: FetchableSoundEvent[] = [
  'click',
  'next',
  'correct',
  'incorrect',
  'drag_drop',
  'matching',
  'submit',
  'lesson_complete',
  'topic_complete',
  'game_victory',
];

const SILENT_WAV_DATA_URI =
  'data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA';

class AudioManager {
  private soundEffectsEnabled = true;
  private bgMusicEnabled = false;
  private volume = 0.75;
  private unlocked = false;

  private activeSfxHtml: HTMLAudioElement | null = null;
  private activeSfxSource: AudioBufferSourceNode | null = null;
  private activeCelebrationHtml: HTMLAudioElement | null = null;
  private activeCelebrationSource: AudioBufferSourceNode | null = null;
  private activeCelebrationPlaying = false;

  private activeSpeech: HTMLAudioElement | null = null;
  private activeSpeechSource: AudioBufferSourceNode | null = null;
  private sharedSpeechEl: HTMLAudioElement | null = null;
  private speechElUnlocked = false;
  private speechWebUnlocked = false;
  private bgAudio: HTMLAudioElement | null = null;

  private htmlAudioCache = new Map<string, HTMLAudioElement>();
  private rawArrayBufferCache = new Map<SoundEvent, ArrayBuffer>();
  private decodedBufferCache = new Map<SoundEvent, AudioBuffer>();
  private preloadStarted = false;

  private webAudioCtx: AudioContext | null = null;
  private celebrationResumeTimer: number | null = null;
  private labMusicTimer: number | null = null;
  private labMusicEnabled = false;
  private labMusicStep = 0;
  private trainMusicTimer: number | null = null;
  private trainMusicEnabled = false;
  private trainMusicStep = 0;

  constructor() {
    if (typeof window !== 'undefined') {
      const unlockHandler = () => {
        this.unlock();
      };
      // Capture phase ensures AudioContext unlocks on pointerdown before React onClick fires
      window.addEventListener('pointerdown', unlockHandler, { capture: true, passive: true });
      window.addEventListener('keydown', unlockHandler, { capture: true, passive: true });

      // Proactively preload all SFX MP3 files into RAM immediately
      if (document.readyState === 'loading') {
        window.addEventListener('DOMContentLoaded', () => this.preloadAllSfx(), { once: true });
      } else {
        this.preloadAllSfx();
      }
    }
  }

  private ensureAudioContext(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    try {
      const Ctx = window.AudioContext || (window as any).webkitAudioContext;
      if (Ctx && !this.webAudioCtx) {
        this.webAudioCtx = new Ctx({ latencyHint: 'interactive' });
      }
      return this.webAudioCtx;
    } catch {
      return null;
    }
  }

  private async decodeEventBuffer(event: SoundEvent, raw: ArrayBuffer): Promise<void> {
    if (this.decodedBufferCache.has(event)) return;
    const ctx = this.ensureAudioContext();
    if (!ctx) return;
    try {
      // Pass a copy because decodeAudioData detaches the input ArrayBuffer
      const decoded = await ctx.decodeAudioData(raw.slice(0));
      this.decodedBufferCache.set(event, decoded);
    } catch {
      // Fallback to HTMLAudioElement if decode fails
    }
  }

  public preloadAllSfx(): void {
    if (this.preloadStarted || typeof window === 'undefined') return;
    this.preloadStarted = true;

    this.ensureAudioContext();

    for (const event of SFX_EVENTS) {
      fetch(AUDIO_PATHS[event], { cache: 'force-cache' })
        .then((res) => (res.ok ? res.arrayBuffer() : null))
        .then((buf) => {
          if (!buf) return;
          this.rawArrayBufferCache.set(event, buf);
          void this.decodeEventBuffer(event, buf);
        })
        .catch(() => {
          // Ignore prefetch errors; fallback HTMLAudio/WebAudio handles playback
        });
    }
  }

  public unlock(): void {
    const ctx = this.ensureAudioContext();
    if (ctx && ctx.state === 'suspended') {
      ctx.resume().catch(() => {});
    }

    if (!this.unlocked) {
      this.unlocked = true;
      this.preloadAllSfx();

      // Decode any raw buffers fetched prior to context creation
      for (const [event, raw] of this.rawArrayBufferCache.entries()) {
        if (!this.decodedBufferCache.has(event)) {
          void this.decodeEventBuffer(event, raw);
        }
      }

      if (this.bgMusicEnabled && !this.activeCelebrationPlaying) {
        this.startBgMusic();
      }
    }
  }

  public applyUserSettings(opts: {
    soundEffects: boolean;
    bgMusic: boolean;
    volume: number;
  }): void {
    this.soundEffectsEnabled = Boolean(opts.soundEffects);
    this.bgMusicEnabled = Boolean(opts.bgMusic);
    this.volume = Math.max(0, Math.min(1, Number(opts.volume ?? 75) / 100));

    if (this.bgAudio) {
      this.bgAudio.volume = this.volume * 0.35;
    }

    if (!this.soundEffectsEnabled) {
      this.stopSfxAndCelebration();
    }

    if (this.bgMusicEnabled) {
      if (this.unlocked && !this.activeCelebrationPlaying) {
        this.startBgMusic();
      }
    } else {
      this.pauseBgMusic();
    }
  }

  public resetOnLogout(): void {
    this.soundEffectsEnabled = true;
    this.bgMusicEnabled = false;
    this.volume = 0.75;
    this.stopLabMusic();
    this.stopTrainMusic();
    this.stopSpeech();
    this.stopSfxAndCelebration();
    this.pauseBgMusic();
  }

  public setSoundEffectsEnabled(enabled: boolean): void {
    this.soundEffectsEnabled = Boolean(enabled);
    if (!this.soundEffectsEnabled) {
      this.stopSfxAndCelebration();
    }
  }

  public isSoundEffectsEnabled(): boolean {
    return this.soundEffectsEnabled;
  }

  public setLabMusicEnabled(enabled: boolean): void {
    this.labMusicEnabled = Boolean(enabled);
    if (this.labMusicEnabled) {
      this.pauseBgMusic();
      this.unlock();
      if (this.labMusicTimer === null && !this.activeCelebrationPlaying) {
        const notes = [261.63, 329.63, 392.0, 523.25, 392.0, 329.63, 293.66, 392.0];
        const playPulse = () => {
          if (!this.labMusicEnabled || this.activeCelebrationPlaying || this.volume <= 0.01) return;
          const ctx = this.ensureAudioContext();
          if (!ctx) return;
          if (ctx.state === 'suspended') {
            ctx.resume().catch(() => {});
          }
          try {
            const now = ctx.currentTime;
            const osc = ctx.createOscillator();
            const gain = ctx.createGain();
            osc.type = 'sine';
            const freq = notes[this.labMusicStep % notes.length];
            this.labMusicStep += 1;
            osc.frequency.setValueAtTime(freq, now);
            gain.gain.setValueAtTime(0.0001, now);
            gain.gain.linearRampToValueAtTime(Math.min(0.06, this.volume * 0.055), now + 0.04);
            gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.55);
            osc.connect(gain);
            gain.connect(ctx.destination);
            osc.start(now);
            osc.stop(now + 0.58);
          } catch {
            // Ignore Web Audio errors
          }
        };
        playPulse();
        this.labMusicTimer = window.setInterval(playPulse, 650);
      }
    } else {
      this.stopLabMusic();
      if (this.bgMusicEnabled && this.unlocked && !this.activeCelebrationPlaying) {
        this.startBgMusic();
      }
    }
  }

  public stopLabMusic(): void {
    this.labMusicEnabled = false;
    if (this.labMusicTimer !== null) {
      window.clearInterval(this.labMusicTimer);
      this.labMusicTimer = null;
    }
  }

  public setTrainMusicEnabled(enabled: boolean): void {
    this.trainMusicEnabled = Boolean(enabled);
    if (this.trainMusicEnabled) {
      this.pauseBgMusic();
      this.stopLabMusic();
      this.unlock();
      if (this.trainMusicTimer === null && !this.activeCelebrationPlaying) {
        const melody = [392.0, 440.0, 523.25, 587.33, 659.25, 587.33, 523.25, 440.0];
        const playBeat = () => {
          if (!this.trainMusicEnabled || this.activeCelebrationPlaying || this.volume <= 0.01) return;
          const ctx = this.ensureAudioContext();
          if (!ctx) return;
          if (ctx.state === 'suspended') {
            ctx.resume().catch(() => {});
          }
          try {
            const now = ctx.currentTime;
            const osc = ctx.createOscillator();
            const gain = ctx.createGain();
            osc.type = 'triangle';
            const freq = melody[this.trainMusicStep % melody.length];
            this.trainMusicStep += 1;
            osc.frequency.setValueAtTime(freq, now);
            gain.gain.setValueAtTime(0.0001, now);
            gain.gain.linearRampToValueAtTime(Math.min(0.055, this.volume * 0.05), now + 0.03);
            gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.36);
            osc.connect(gain);
            gain.connect(ctx.destination);
            osc.start(now);
            osc.stop(now + 0.38);
          } catch {
            // Ignore Web Audio errors
          }
        };
        playBeat();
        this.trainMusicTimer = window.setInterval(playBeat, 460);
      }
    } else {
      this.stopTrainMusic();
      if (this.bgMusicEnabled && this.unlocked && !this.activeCelebrationPlaying) {
        this.startBgMusic();
      }
    }
  }

  public stopTrainMusic(): void {
    this.trainMusicEnabled = false;
    if (this.trainMusicTimer !== null) {
      window.clearInterval(this.trainMusicTimer);
      this.trainMusicTimer = null;
    }
  }

  private playSynthTrainSfx(event: 'train_start' | 'train_boost'): void {
    const ctx = this.ensureAudioContext();
    if (!ctx) return;
    if (ctx.state === 'suspended') {
      ctx.resume().catch(() => {});
    }
    try {
      const now = ctx.currentTime;
      const baseVol = Math.min(0.32, this.volume * 0.26);
      if (event === 'train_start') {
        // Cheerful dual-tone express horn + upbeat chime
        [523.25, 659.25].forEach((freq) => {
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = 'triangle';
          osc.frequency.setValueAtTime(freq, now);
          gain.gain.setValueAtTime(baseVol * 0.6, now);
          gain.gain.exponentialRampToValueAtTime(0.001, now + 0.42);
          osc.connect(gain);
          gain.connect(ctx.destination);
          osc.start(now);
          osc.stop(now + 0.44);
        });
      } else {
        // Speed-up rising chord
        const chord = [440, 554.37, 659.25, 880, 1046.5];
        chord.forEach((freq, i) => {
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = 'triangle';
          osc.frequency.setValueAtTime(freq, now + i * 0.06);
          gain.gain.setValueAtTime(baseVol * 0.7, now + i * 0.06);
          gain.gain.exponentialRampToValueAtTime(0.001, now + i * 0.06 + 0.34);
          osc.connect(gain);
          gain.connect(ctx.destination);
          osc.start(now + i * 0.06);
          osc.stop(now + i * 0.06 + 0.35);
        });
      }
    } catch {
      // Ignore Web Audio errors
    }
  }

  private playSynthRoboSfx(event: 'lab_start' | 'assembly'): void {
    const ctx = this.ensureAudioContext();
    if (!ctx) return;
    if (ctx.state === 'suspended') {
      ctx.resume().catch(() => {});
    }
    try {
      const now = ctx.currentTime;
      const baseVol = Math.min(0.35, this.volume * 0.28);
      if (event === 'lab_start') {
        const chord = [523.25, 659.25, 783.99, 1046.5];
        chord.forEach((freq, i) => {
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = 'triangle';
          osc.frequency.setValueAtTime(freq, now + i * 0.075);
          gain.gain.setValueAtTime(baseVol, now + i * 0.075);
          gain.gain.exponentialRampToValueAtTime(0.001, now + i * 0.075 + 0.35);
          osc.connect(gain);
          gain.connect(ctx.destination);
          osc.start(now + i * 0.075);
          osc.stop(now + i * 0.075 + 0.36);
        });
      } else {
        // assembly mechanical servo snap + chime
        const osc1 = ctx.createOscillator();
        const gain1 = ctx.createGain();
        osc1.type = 'square';
        osc1.frequency.setValueAtTime(240, now);
        osc1.frequency.exponentialRampToValueAtTime(480, now + 0.06);
        gain1.gain.setValueAtTime(baseVol * 0.45, now);
        gain1.gain.exponentialRampToValueAtTime(0.001, now + 0.08);
        osc1.connect(gain1);
        gain1.connect(ctx.destination);
        osc1.start(now);
        osc1.stop(now + 0.09);

        const osc2 = ctx.createOscillator();
        const gain2 = ctx.createGain();
        osc2.type = 'triangle';
        osc2.frequency.setValueAtTime(880, now + 0.065);
        gain2.gain.setValueAtTime(baseVol * 0.8, now + 0.065);
        gain2.gain.exponentialRampToValueAtTime(0.001, now + 0.24);
        osc2.connect(gain2);
        gain2.connect(ctx.destination);
        osc2.start(now + 0.065);
        osc2.stop(now + 0.25);
      }
    } catch {
      // Ignore Web Audio synthesis errors
    }
  }

  private getHtmlAudioElement(key: FetchableSoundEvent | 'background_music'): HTMLAudioElement {
    const existing = this.htmlAudioCache.get(key);
    if (existing) return existing;
    const audio = new Audio(AUDIO_PATHS[key]);
    audio.preload = 'auto';
    this.htmlAudioCache.set(key, audio);
    return audio;
  }

  private stopActiveSfxOnly(): void {
    if (this.activeSfxSource) {
      try {
        this.activeSfxSource.onended = null;
        this.activeSfxSource.stop();
        this.activeSfxSource.disconnect();
      } catch {
        // Ignore
      }
      this.activeSfxSource = null;
    }
    if (this.activeSfxHtml) {
      try {
        this.activeSfxHtml.pause();
        this.activeSfxHtml.currentTime = 0;
      } catch {
        // Ignore
      }
      this.activeSfxHtml = null;
    }
  }

  public stopSfxAndCelebration(): void {
    if (this.celebrationResumeTimer !== null) {
      window.clearTimeout(this.celebrationResumeTimer);
      this.celebrationResumeTimer = null;
    }
    this.stopActiveSfxOnly();

    if (this.activeCelebrationSource) {
      try {
        this.activeCelebrationSource.onended = null;
        this.activeCelebrationSource.stop();
        this.activeCelebrationSource.disconnect();
      } catch {
        // Ignore
      }
      this.activeCelebrationSource = null;
    }
    if (this.activeCelebrationHtml) {
      try {
        this.activeCelebrationHtml.pause();
        this.activeCelebrationHtml.currentTime = 0;
      } catch {
        // Ignore
      }
      this.activeCelebrationHtml = null;
    }
    this.activeCelebrationPlaying = false;
  }

  private startBgMusic(): void {
    if (!this.bgMusicEnabled || !this.unlocked || this.activeCelebrationPlaying) return;
    try {
      if (!this.bgAudio) {
        this.bgAudio = new Audio(AUDIO_PATHS.background_music);
        this.bgAudio.loop = true;
      }
      this.bgAudio.volume = this.volume * 0.35;
      if (this.bgAudio.paused) {
        this.bgAudio.play().catch(() => {});
      }
    } catch {
      // Ignore autoplay errors
    }
  }

  private pauseBgMusic(): void {
    if (this.bgAudio && !this.bgAudio.paused) {
      try {
        this.bgAudio.pause();
      } catch {
        // Ignore
      }
    }
  }

  public play(event: SoundEvent, options?: { forceTest?: boolean }): void {
    if (!this.soundEffectsEnabled && !options?.forceTest) return;
    if (this.volume <= 0.005) return;

    this.unlock();

    if (event === 'lab_start' || event === 'assembly') {
      if (!this.activeCelebrationPlaying) {
        this.playSynthRoboSfx(event);
      }
      return;
    }
    if (event === 'train_start' || event === 'train_boost') {
      if (!this.activeCelebrationPlaying) {
        this.playSynthTrainSfx(event);
      }
      return;
    }

    const isCelebration =
      event === 'lesson_complete' ||
      event === 'topic_complete' ||
      event === 'game_victory';

    if (isCelebration) {
      this.stopSfxAndCelebration();
      this.pauseBgMusic();
    } else {
      // Never cut off an active celebration with a small click
      if (this.activeCelebrationPlaying) {
        return;
      }
      // For rapid tactile clicks/next/drag_drop, let ultra-short SFX play cleanly without cutting previous buffer abruptly unless it's a feedback sound
      if (event === 'correct' || event === 'incorrect' || event === 'submit') {
        this.stopActiveSfxOnly();
      }
    }

    const gainValue =
      isCelebration || event === 'incorrect'
        ? this.volume
        : Math.min(1, this.volume * 0.9);

    // 1) Fast zero-latency Web Audio RAM playback when AudioBuffer is decoded
    const ctx = this.webAudioCtx;
    const buffer = this.decodedBufferCache.get(event);
    if (ctx && buffer) {
      try {
        if (ctx.state === 'suspended') {
          ctx.resume().catch(() => {});
        }
        const source = ctx.createBufferSource();
        const gain = ctx.createGain();
        source.buffer = buffer;
        gain.gain.setValueAtTime(gainValue, ctx.currentTime);
        source.connect(gain);
        gain.connect(ctx.destination);

        if (isCelebration) {
          this.activeCelebrationPlaying = true;
          this.activeCelebrationSource = source;
          const finishCelebration = () => {
            if (this.celebrationResumeTimer !== null) {
              window.clearTimeout(this.celebrationResumeTimer);
              this.celebrationResumeTimer = null;
            }
            if (this.activeCelebrationSource === source) {
              this.activeCelebrationSource = null;
              this.activeCelebrationPlaying = false;
            }
            if (this.bgMusicEnabled && this.unlocked) {
              this.startBgMusic();
            }
          };
          source.onended = finishCelebration;
          const fallbackMs =
            event === 'topic_complete' ? 10500 : event === 'game_victory' ? 6800 : 5000;
          this.celebrationResumeTimer = window.setTimeout(finishCelebration, fallbackMs);
        } else {
          this.activeSfxSource = source;
          source.onended = () => {
            if (this.activeSfxSource === source) {
              this.activeSfxSource = null;
            }
            try {
              source.disconnect();
              gain.disconnect();
            } catch {
              // Ignore
            }
          };
        }

        source.start(0);
        return;
      } catch {
        // Fall through to HTMLAudio fallback if Web Audio node creation fails
      }
    }

    // 2) Fallback while initial MP3 buffers are still downloading/decoding
    try {
      const audio = this.getHtmlAudioElement(event);
      audio.currentTime = 0;
      audio.volume = gainValue;

      if (isCelebration) {
        this.activeCelebrationPlaying = true;
        this.activeCelebrationHtml = audio;
        const resumeAfterCelebration = () => {
          if (this.celebrationResumeTimer !== null) {
            window.clearTimeout(this.celebrationResumeTimer);
            this.celebrationResumeTimer = null;
          }
          if (this.activeCelebrationHtml === audio) {
            this.activeCelebrationHtml = null;
            this.activeCelebrationPlaying = false;
          }
          if (this.bgMusicEnabled && this.unlocked) {
            this.startBgMusic();
          }
        };
        audio.onended = resumeAfterCelebration;
        const fallbackMs =
          event === 'topic_complete' ? 10500 : event === 'game_victory' ? 6800 : 5000;
        this.celebrationResumeTimer = window.setTimeout(resumeAfterCelebration, fallbackMs);
      } else {
        this.activeSfxHtml = audio;
        audio.onended = () => {
          if (this.activeSfxHtml === audio) this.activeSfxHtml = null;
        };
      }

      const playPromise = audio.play();
      if (playPromise && typeof playPromise.catch === 'function') {
        playPromise.catch(() => {
          this.playFallbackTone(event);
          if (isCelebration) {
            this.activeCelebrationHtml = null;
            this.activeCelebrationPlaying = false;
            if (this.bgMusicEnabled && this.unlocked) this.startBgMusic();
          }
        });
      }
    } catch {
      this.playFallbackTone(event);
    }
  }

  private playFallbackTone(event: SoundEvent): void {
    try {
      const ctx = this.ensureAudioContext();
      if (!ctx) return;
      if (ctx.state === 'suspended') {
        ctx.resume().catch(() => {});
      }
      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.connect(gain);
      gain.connect(ctx.destination);

      const vol = this.volume * 0.25;
      if (event === 'game_victory') {
        const notes = [523.25, 659.25, 783.99, 1046.5, 1318.51];
        notes.forEach((freq, idx) => {
          const o = ctx.createOscillator();
          const g = ctx.createGain();
          o.type = 'triangle';
          o.frequency.setValueAtTime(freq, now + idx * 0.11);
          g.gain.setValueAtTime(Math.min(0.45, this.volume * 0.3), now + idx * 0.11);
          g.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.11 + 0.55);
          o.connect(g);
          g.connect(ctx.destination);
          o.start(now + idx * 0.11);
          o.stop(now + idx * 0.11 + 0.55);
        });
        return;
      }
      if (event === 'correct' || event === 'lesson_complete' || event === 'topic_complete') {
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(523.25, now);
        osc.frequency.setValueAtTime(659.25, now + 0.08);
        osc.frequency.setValueAtTime(783.99, now + 0.16);
        gain.gain.setValueAtTime(vol, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.45);
        osc.start(now);
        osc.stop(now + 0.45);
      } else if (event === 'incorrect') {
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(440, now);
        osc.frequency.setValueAtTime(311.13, now + 0.22);
        gain.gain.setValueAtTime(Math.min(0.65, this.volume * 0.45), now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.65);
        osc.start(now);
        osc.stop(now + 0.65);
      } else {
        osc.type = 'sine';
        osc.frequency.setValueAtTime(660, now);
        gain.gain.setValueAtTime(vol * 0.6, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.08);
        osc.start(now);
        osc.stop(now + 0.08);
      }
    } catch {
      // Ignore fallback audio errors
    }
  }

  private getOrCreateSharedSpeechEl(): HTMLAudioElement {
    if (!this.sharedSpeechEl) {
      const el = new Audio();
      el.preload = 'auto';
      (el as any).playsInline = true;
      try {
        el.setAttribute('playsinline', '');
        el.setAttribute('webkit-playsinline', '');
      } catch {
        // Ignore
      }
      this.sharedSpeechEl = el;
    }
    return this.sharedSpeechEl;
  }

  /**
   * Synchronously called inside a click/tap handler before any async fetch so
   * iOS/iPadOS Safari & mobile browsers preserve audio playback permission.
   */
  public primeSpeechForGesture(opts?: { primeWebSpeech?: boolean }): void {
    this.unlock();

    if (typeof window === 'undefined') return;
    const el = this.getOrCreateSharedSpeechEl();
    if (!this.speechElUnlocked) {
      try {
        el.src = SILENT_WAV_DATA_URI;
        el.volume = 0;
        const p = el.play();
        if (p && typeof p.then === 'function') {
          p.then(() => {
            this.speechElUnlocked = true;
          }).catch(() => {
            // Non-fatal; Web AudioContext or user-gesture fallback handles playback
          });
        } else {
          this.speechElUnlocked = true;
        }
      } catch {
        // Ignore
      }
    }

    if (
      opts?.primeWebSpeech &&
      !this.speechWebUnlocked &&
      'speechSynthesis' in window &&
      typeof window.speechSynthesis?.speak === 'function' &&
      typeof SpeechSynthesisUtterance !== 'undefined'
    ) {
      try {
        const synth = window.speechSynthesis;
        if (!synth.speaking && !synth.pending) {
          const primer = new SpeechSynthesisUtterance(' ');
          primer.lang = 'en-US';
          primer.volume = 0;
          primer.rate = 10;
          synth.speak(primer);
          this.speechWebUnlocked = true;
        }
      } catch {
        // Ignore
      }
    }
  }

  public async decodeSpeechArrayBuffer(buf: ArrayBuffer): Promise<AudioBuffer | null> {
    const ctx = this.ensureAudioContext();
    if (!ctx || !buf || buf.byteLength === 0) return null;
    try {
      return await ctx.decodeAudioData(buf.slice(0));
    } catch {
      return null;
    }
  }

  private webSpeechStopHook: (() => void) | null = null;

  public setWebSpeechStopHook(hook: (() => void) | null): void {
    this.webSpeechStopHook = hook;
  }

  public stopSpeech(options?: { skipWebSpeechCancel?: boolean }): void {
    if (this.activeSpeechSource) {
      try {
        this.activeSpeechSource.onended = null;
        this.activeSpeechSource.stop();
        this.activeSpeechSource.disconnect();
      } catch {
        // Ignore
      }
      this.activeSpeechSource = null;
    }
    if (this.activeSpeech) {
      try {
        this.activeSpeech.onended = null;
        this.activeSpeech.onerror = null;
        this.activeSpeech.pause();
        this.activeSpeech.currentTime = 0;
      } catch {
        // Ignore
      }
      this.activeSpeech = null;
    }
    if (this.webSpeechStopHook) {
      try {
        this.webSpeechStopHook();
      } catch {
        // Ignore
      }
    }
    if (
      !options?.skipWebSpeechCancel &&
      typeof window !== 'undefined' &&
      'speechSynthesis' in window
    ) {
      try {
        const synth = window.speechSynthesis;
        // On iOS Safari, calling cancel() when idle can break the next speak() call
        if (synth.speaking || synth.pending) {
          synth.cancel();
        }
      } catch {
        // Ignore
      }
    }
    if (this.bgAudio && this.bgMusicEnabled) {
      this.bgAudio.volume = this.volume * 0.35;
    }
  }

  public playSpeech(
    audioUrl: string,
    opts?: {
      preloadedEl?: HTMLAudioElement | null;
      audioBuffer?: AudioBuffer | null;
      rawBuffer?: ArrayBuffer | null;
      rate?: number;
      onEnded?: () => void;
      onError?: () => void;
    }
  ): void {
    this.unlock();
    this.stopSpeech();

    const rate = opts?.rate ?? 0.94;
    const targetVolume = Math.max(0.75, this.volume);

    if (this.bgAudio && !this.bgAudio.paused) {
      this.bgAudio.volume = this.volume * 0.08;
    }

    const restoreBgVolume = () => {
      if (this.bgAudio && this.bgMusicEnabled) {
        this.bgAudio.volume = this.volume * 0.35;
      }
    };

    const tryWebAudioFallback = async (): Promise<boolean> => {
      const ctx = this.ensureAudioContext();
      if (!ctx) return false;
      try {
        if (ctx.state === 'suspended') {
          await ctx.resume().catch(() => {});
        }
        let decoded = opts?.audioBuffer || null;
        if (!decoded && opts?.rawBuffer) {
          decoded = await ctx.decodeAudioData(opts.rawBuffer.slice(0));
        }
        if (!decoded) return false;

        const source = ctx.createBufferSource();
        const gain = ctx.createGain();
        source.buffer = decoded;
        source.playbackRate.value = rate;
        gain.gain.setValueAtTime(targetVolume, ctx.currentTime);
        source.connect(gain);
        gain.connect(ctx.destination);

        this.activeSpeechSource = source;
        source.onended = () => {
          if (this.activeSpeechSource === source) {
            this.activeSpeechSource = null;
          }
          try {
            source.disconnect();
            gain.disconnect();
          } catch {
            // Ignore
          }
          restoreBgVolume();
          opts?.onEnded?.();
        };
        source.start(0);
        return true;
      } catch {
        this.activeSpeechSource = null;
        return false;
      }
    };

    const speech = this.sharedSpeechEl ? this.getOrCreateSharedSpeechEl() : opts?.preloadedEl || this.getOrCreateSharedSpeechEl();
    if (speech.src !== audioUrl) {
      speech.src = audioUrl;
    }
    try {
      speech.currentTime = 0;
    } catch {
      // Ignore if metadata not loaded yet
    }
    speech.playbackRate = rate;
    if ('preservesPitch' in speech) {
      (speech as any).preservesPitch = true;
    }
    speech.volume = targetVolume;

    let handled = false;
    const cleanupHtml = () => {
      speech.onended = null;
      speech.onerror = null;
      if (this.activeSpeech === speech) {
        this.activeSpeech = null;
      }
    };

    const handleFailure = () => {
      if (handled) return;
      handled = true;
      cleanupHtml();
      void tryWebAudioFallback().then((started) => {
        if (!started) {
          restoreBgVolume();
          opts?.onError?.();
        }
      });
    };

    speech.onended = () => {
      if (handled) return;
      handled = true;
      cleanupHtml();
      restoreBgVolume();
      opts?.onEnded?.();
    };
    speech.onerror = () => {
      handleFailure();
    };

    this.activeSpeech = speech;
    try {
      const p = speech.play();
      if (p && typeof p.catch === 'function') {
        p.catch(() => {
          handleFailure();
        });
      }
    } catch {
      handleFailure();
    }
  }
}

export const audioManager = new AudioManager();
