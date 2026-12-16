export const TARGET_SAMPLE_RATE = 16000;
export const CHUNK_DURATION_MS = 100;
export const SAMPLES_PER_CHUNK = (TARGET_SAMPLE_RATE * CHUNK_DURATION_MS) / 1000; // 1600
export const BYTES_PER_CHUNK = SAMPLES_PER_CHUNK * 2; // 3200 bytes (16-bit LE mono)

/**
 * Clamp and convert a normalized Float32 sample [-1.0, 1.0] to signed 16-bit integer.
 */
function floatToInt16(sample) {
  const clamped = Math.max(-1, Math.min(1, sample));
  return clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);
}

/**
 * Resample mono Float32 PCM samples from `inputSampleRate` to `targetSampleRate`
 * using linear interpolation and encode as signed 16-bit integers.
 *
 * @param {Float32Array} float32Samples
 * @param {number} inputSampleRate
 * @param {number} [targetSampleRate=16000]
 * @returns {Int16Array}
 */
export function resampleFloat32ToInt16Pcm(
  float32Samples,
  inputSampleRate,
  targetSampleRate = TARGET_SAMPLE_RATE
) {
  if (!float32Samples || float32Samples.length === 0) {
    return new Int16Array(0);
  }
  if (!Number.isFinite(inputSampleRate) || inputSampleRate <= 0) {
    throw new RangeError(`Invalid inputSampleRate: ${inputSampleRate}`);
  }
  if (!Number.isFinite(targetSampleRate) || targetSampleRate <= 0) {
    throw new RangeError(`Invalid targetSampleRate: ${targetSampleRate}`);
  }

  if (inputSampleRate === targetSampleRate) {
    const out = new Int16Array(float32Samples.length);
    for (let i = 0; i < float32Samples.length; i++) {
      out[i] = floatToInt16(float32Samples[i]);
    }
    return out;
  }

  const ratio = inputSampleRate / targetSampleRate;
  const outputLength = Math.floor(float32Samples.length / ratio);
  if (outputLength <= 0) {
    return new Int16Array(0);
  }

  const out = new Int16Array(outputLength);
  for (let i = 0; i < outputLength; i++) {
    const srcPos = i * ratio;
    const idx = Math.floor(srcPos);
    const frac = srcPos - idx;
    const s0 = float32Samples[idx];
    const s1 = idx + 1 < float32Samples.length ? float32Samples[idx + 1] : s0;
    out[i] = floatToInt16(s0 + (s1 - s0) * frac);
  }
  return out;
}

/**
 * Convert an Int16Array into a little-endian Node Buffer.
 *
 * @param {Int16Array} samples
 * @returns {Buffer}
 */
export function int16ToLeBuffer(samples) {
  const buf = Buffer.allocUnsafe(samples.length * 2);
  for (let i = 0; i < samples.length; i++) {
    buf.writeInt16LE(samples[i], i * 2);
  }
  return buf;
}

/**
 * Accumulates Int16 PCM samples and emits fixed-size 100 ms (3,200-byte) LE Buffers.
 */
export class PcmChunker {
  /**
   * @param {number} [samplesPerChunk=1600]
   */
  constructor(samplesPerChunk = SAMPLES_PER_CHUNK) {
    if (!Number.isInteger(samplesPerChunk) || samplesPerChunk <= 0) {
      throw new RangeError(`Invalid samplesPerChunk: ${samplesPerChunk}`);
    }
    this.samplesPerChunk = samplesPerChunk;
    this._pending = new Int16Array(0);
  }

  /**
   * Push Int16 samples and return any complete 100 ms Buffers ready to stream.
   *
   * @param {Int16Array} samples
   * @returns {Buffer[]}
   */
  push(samples) {
    if (!samples || samples.length === 0) {
      return [];
    }

    const combined = new Int16Array(this._pending.length + samples.length);
    combined.set(this._pending, 0);
    combined.set(samples, this._pending.length);

    const chunks = [];
    let offset = 0;
    while (offset + this.samplesPerChunk <= combined.length) {
      const slice = combined.subarray(offset, offset + this.samplesPerChunk);
      chunks.push(int16ToLeBuffer(slice));
      offset += this.samplesPerChunk;
    }

    this._pending = combined.slice(offset);
    return chunks;
  }

  /**
   * Flush any remaining partial samples as a single Buffer, or null if empty.
   *
   * @returns {Buffer|null}
   */
  flush() {
    if (this._pending.length === 0) {
      return null;
    }
    const buf = int16ToLeBuffer(this._pending);
    this._pending = new Int16Array(0);
    return buf;
  }

  /**
   * Discard any buffered samples.
   */
  reset() {
    this._pending = new Int16Array(0);
  }
}

/**
 * Bounded FIFO ring buffer holding recent audio chunks while a Live API session
 * is connecting or reconnecting, preventing initial words from being clipped.
 */
export class PreRollBuffer {
  /**
   * @param {number} [maxChunks=15] Up to 1.5 s at 100 ms per chunk.
   */
  constructor(maxChunks = 15) {
    if (!Number.isInteger(maxChunks) || maxChunks <= 0) {
      throw new RangeError(`Invalid maxChunks: ${maxChunks}`);
    }
    this.maxChunks = maxChunks;
    this._chunks = [];
  }

  /**
   * Append a PCM chunk, evicting the oldest chunk if capacity is exceeded.
   *
   * @param {Buffer|Uint8Array} chunk
   */
  push(chunk) {
    if (!chunk || chunk.length === 0) {
      return;
    }
    if (this._chunks.length >= this.maxChunks) {
      this._chunks.shift();
    }
    this._chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }

  /**
   * Drain and return all buffered chunks in FIFO order.
   *
   * @returns {Buffer[]}
   */
  drain() {
    const out = this._chunks;
    this._chunks = [];
    return out;
  }

  clear() {
    this._chunks = [];
  }

  get length() {
    return this._chunks.length;
  }
}
