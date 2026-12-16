import { GoogleGenAI, Modality } from '@google/genai';
import { PreRollBuffer } from './pcm-utils.js';
import { SubtitleBuffer } from './subtitle-buffer.js';

export const LIVE_TRANSLATE_MODEL = 'gemini-4-live-translate';
const DEFAULT_SYSTEM_INSTRUCTION =
  "Translate spoken speech naturally and idiomatically into clear English, preserving the speaker's intent and tone.";

/**
 * Manages a Gemini 4 Live Translate WebSocket session with pre-roll audio buffering,
 * goAway seamless reconnection, and debounced subtitle updates.
 */
export class LiveTranslateSession {
  /**
   * @param {object} options
   * @param {string} options.apiKey
   * @param {string} [options.targetLanguageCode='en']
   * @param {boolean} [options.echoTargetLanguage=true]
   * @param {string} [options.systemInstruction]
   * @param {(status: string, detail?: string) => void} [options.onStatus]
   * @param {(state: { previousLine: string, currentLine: string, fullText: string }) => void} [options.onSubtitle]
   * @param {(message: string) => void} [options.onError]
   * @param {number} [options.drainTimeoutMs=1400]
   * @param {number} [options.flushDebounceMs=150]
   * @param {number} [options.preRollMaxChunks=15]
   */
  constructor({
    apiKey,
    targetLanguageCode = 'en',
    echoTargetLanguage = true,
    systemInstruction = DEFAULT_SYSTEM_INSTRUCTION,
    onStatus = () => {},
    onSubtitle = () => {},
    onError = () => {},
    drainTimeoutMs = 1400,
    flushDebounceMs = 150,
    preRollMaxChunks = 15,
  }) {
    this.apiKey = apiKey;
    this.targetLanguageCode = targetLanguageCode;
    this.echoTargetLanguage = echoTargetLanguage;
    this.systemInstruction = systemInstruction;
    this.onStatus = onStatus;
    this.onSubtitle = onSubtitle;
    this.onError = onError;
    this.drainTimeoutMs = drainTimeoutMs;
    this.flushDebounceMs = flushDebounceMs;

    this._preRoll = new PreRollBuffer(preRollMaxChunks);
    this._subtitles = new SubtitleBuffer();

    this._ai = null;
    this._session = null;
    this._active = false;
    this._stopping = false;
    this._isOpen = false;
    this._reconnecting = false;
    this._sessionGen = 0;
    this._subtitleTimer = null;
  }

  get isActive() {
    return this._active;
  }

  /**
   * Start a Live Translate session.
   */
  async start() {
    if (this._active || this._stopping) {
      return;
    }
    if (!this.apiKey || !this.apiKey.trim()) {
      const msg = 'Chiave GEMINI_API_KEY mancante. Impostala nel ambiente o nel file .env.';
      this.onStatus('error', 'API key mancante');
      this.onError(msg);
      throw new Error(msg);
    }

    this._active = true;
    this._stopping = false;
    this._preRoll.clear();
    this._subtitles.clear();
    this._emitSubtitleNow();

    this.onStatus('connecting', 'Connessione...');
    this._ai = new GoogleGenAI({
      apiKey: this.apiKey.trim(),
      httpOptions: { apiVersion: 'v1beta' },
    });

    await this._openFreshSession();
  }

  /**
   * Stream a 100 ms 16 kHz 16-bit LE mono PCM Buffer to Gemini,
   * or buffer it in PreRollBuffer while connecting/reconnecting.
   *
   * @param {Buffer|Uint8Array} pcmChunk
   */
  sendAudioChunk(pcmChunk) {
    if (!this._active || this._stopping || !pcmChunk || pcmChunk.length === 0) {
      return;
    }
    const buf = Buffer.isBuffer(pcmChunk) ? pcmChunk : Buffer.from(pcmChunk);

    if (!this._session || !this._isOpen || this._reconnecting) {
      this._preRoll.push(buf);
      return;
    }

    this._sendRawChunk(this._session, buf);
  }

  /**
   * Flush trailing audio, wait briefly for final translation fragments, and close cleanly.
   */
  async stop() {
    if (!this._active && !this._session) {
      this.onStatus('idle', 'Pronto');
      return;
    }

    this._stopping = true;
    this._active = false;
    this._reconnecting = false;
    this.onStatus('stopping', 'Chiusura...');

    const session = this._session;
    const wasOpen = this._isOpen;
    this._preRoll.clear();

    if (session && wasOpen) {
      try {
        session.sendRealtimeInput({ audioStreamEnd: true });
      } catch {
        // Ignore send errors on an already-closing socket.
      }
      await new Promise((resolve) => setTimeout(resolve, this.drainTimeoutMs));
    }

    this._flushSubtitleDebounce();

    if (session) {
      try {
        session.close();
      } catch {
        // Ignore close errors.
      }
    }

    this._session = null;
    this._isOpen = false;
    this._stopping = false;
    this.onStatus('idle', 'Pronto');
  }

  async _openFreshSession() {
    const gen = ++this._sessionGen;
    const config = {
      responseModalities: [Modality.AUDIO],
      inputAudioTranscription: {},
      outputAudioTranscription: {},
      translationConfig: {
        targetLanguageCode: this.targetLanguageCode,
        echoTargetLanguage: this.echoTargetLanguage,
      },
      systemInstruction: this.systemInstruction,
    };

    try {
      const session = await this._ai.live.connect({
        model: LIVE_TRANSLATE_MODEL,
        config,
        callbacks: {
          onopen: () => {
            if (gen !== this._sessionGen || !this._active || this._stopping) {
              return;
            }
            this._isOpen = true;
            this.onStatus('listening', 'In ascolto');
          },
          onmessage: (message) => {
            if (gen !== this._sessionGen) {
              return;
            }
            this._handleMessage(message);
          },
          onerror: (err) => {
            if (gen !== this._sessionGen || this._stopping) {
              return;
            }
            const detail = err?.message || 'Errore WebSocket Gemini Live';
            this.onStatus('error', 'Errore');
            this.onError(detail);
          },
          onclose: (event) => {
            if (gen !== this._sessionGen) {
              return;
            }
            this._isOpen = false;
            if (this._stopping || this._reconnecting || !this._active) {
              return;
            }
            const code = event?.code ?? '';
            const reason = event?.reason ? `: ${event.reason}` : '';
            this._active = false;
            this._session = null;
            this.onStatus('error', 'Connessione chiusa');
            this.onError(`Sessione chiusa dal server (${code}${reason})`);
          },
        },
      });

      if (!this._active || this._stopping || gen !== this._sessionGen) {
        try {
          session.close();
        } catch {
          // Ignore close errors.
        }
        return;
      }

      this._session = session;
      this._isOpen = true;
      this.onStatus('listening', 'In ascolto');
      this._drainPreRoll(session);
    } catch (err) {
      if (gen !== this._sessionGen || this._stopping) {
        return;
      }
      this._active = false;
      this._isOpen = false;
      this._session = null;
      const detail = err?.message || 'Impossibile connettersi a Gemini Live Translate';
      this.onStatus('error', 'Errore');
      this.onError(detail);
      throw err;
    }
  }

  _drainPreRoll(session) {
    const queued = this._preRoll.drain();
    for (const chunk of queued) {
      this._sendRawChunk(session, chunk);
    }
  }

  _sendRawChunk(session, buf) {
    try {
      session.sendRealtimeInput({
        audio: {
          data: buf.toString('base64'),
          mimeType: 'audio/pcm;rate=16000',
        },
      });
    } catch (err) {
      if (!this._stopping && this._active) {
        this.onError(err?.message || 'Errore invio audio');
      }
    }
  }

  _handleMessage(message) {
    if (message?.goAway) {
      void this._handleGoAway();
      return;
    }

    const content = message?.serverContent;
    if (!content) {
      return;
    }

    const outputText = content.outputTranscription?.text;
    if (typeof outputText === 'string' && outputText.length > 0) {
      this._subtitles.appendFragment(outputText);
      if (/[.!?]\s*$/.test(outputText)) {
        this._flushSubtitleDebounce();
      } else {
        this._scheduleSubtitleEmit();
      }
    }

    if (content.turnComplete) {
      this._subtitles.markTurnComplete();
      this._flushSubtitleDebounce();
    }
  }

  async _handleGoAway() {
    if (!this._active || this._stopping || this._reconnecting) {
      return;
    }
    this._reconnecting = true;
    const oldSession = this._session;
    this._isOpen = false;
    this.onStatus('connecting', 'Riconnessione...');

    if (oldSession) {
      try {
        oldSession.sendRealtimeInput({ audioStreamEnd: true });
      } catch {
        // Ignore.
      }
      try {
        oldSession.close();
      } catch {
        // Ignore.
      }
    }
    this._session = null;

    try {
      await this._openFreshSession();
    } catch {
      // _openFreshSession already emits status and error.
    } finally {
      this._reconnecting = false;
    }
  }

  _scheduleSubtitleEmit() {
    if (this._subtitleTimer) {
      return;
    }
    this._subtitleTimer = setTimeout(() => {
      this._subtitleTimer = null;
      this._emitSubtitleNow();
    }, this.flushDebounceMs);
  }

  _flushSubtitleDebounce() {
    if (this._subtitleTimer) {
      clearTimeout(this._subtitleTimer);
      this._subtitleTimer = null;
    }
    this._emitSubtitleNow();
  }

  _emitSubtitleNow() {
    this.onSubtitle(this._subtitles.getState());
  }
}
