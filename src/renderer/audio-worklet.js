const TARGET_SAMPLE_RATE = 16000;
const SAMPLES_PER_CHUNK = 1600; // 100 ms at 16 kHz

function floatToInt16(sample) {
  const clamped = Math.max(-1, Math.min(1, sample));
  return clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);
}

class PcmCaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this._buffer = new Int16Array(SAMPLES_PER_CHUNK);
    this._bufferOffset = 0;
    this._hasPrev = false;
    this._prevSample = 0;
    this._phase = 1;
    this._rmsSum = 0;
    this._rmsCount = 0;
  }

  _pushSample(int16Sample) {
    this._buffer[this._bufferOffset++] = int16Sample;
    if (this._bufferOffset >= SAMPLES_PER_CHUNK) {
      const bytes = new Uint8Array(SAMPLES_PER_CHUNK * 2);
      const view = new DataView(bytes.buffer);
      for (let i = 0; i < SAMPLES_PER_CHUNK; i++) {
        view.setInt16(i * 2, this._buffer[i], true);
      }
      const level = this._rmsCount > 0 ? Math.sqrt(this._rmsSum / this._rmsCount) : 0;
      this.port.postMessage({ pcmBuffer: bytes, level }, [bytes.buffer]);
      this._bufferOffset = 0;
      this._rmsSum = 0;
      this._rmsCount = 0;
    }
  }

  process(inputs) {
    const channel = inputs[0]?.[0];
    if (!channel || channel.length === 0) {
      return true;
    }

    const n = channel.length;
    for (let i = 0; i < n; i++) {
      const s = channel[i];
      this._rmsSum += s * s;
    }
    this._rmsCount += n;

    if (sampleRate === TARGET_SAMPLE_RATE) {
      for (let i = 0; i < n; i++) {
        this._pushSample(floatToInt16(channel[i]));
      }
      return true;
    }

    if (!this._hasPrev) {
      this._prevSample = channel[0];
      this._hasPrev = true;
      this._phase = 1;
    }

    const step = sampleRate / TARGET_SAMPLE_RATE;
    while (this._phase < n) {
      const idx = Math.floor(this._phase);
      const frac = this._phase - idx;
      const s0 = idx === 0 ? this._prevSample : channel[idx - 1];
      const s1 = channel[idx];
      this._pushSample(floatToInt16(s0 + (s1 - s0) * frac));
      this._phase += step;
    }

    this._prevSample = channel[n - 1];
    this._phase -= n;
    return true;
  }
}

registerProcessor('pcm-capture-processor', PcmCaptureProcessor);
