import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BYTES_PER_CHUNK,
  PcmChunker,
  PreRollBuffer,
  SAMPLES_PER_CHUNK,
  resampleFloat32ToInt16Pcm,
} from '../src/pcm-utils.js';

test('resampleFloat32ToInt16Pcm passes through 16 kHz and clamps extremes', () => {
  const input = new Float32Array([-1.5, -1.0, 0, 0.5, 1.0, 1.4]);
  const out = resampleFloat32ToInt16Pcm(input, 16000, 16000);

  assert.equal(out.length, input.length);
  assert.equal(out[0], -32768);
  assert.equal(out[1], -32768);
  assert.equal(out[2], 0);
  assert.ok(Math.abs(out[3] - 16384) <= 1);
  assert.equal(out[4], 32767);
  assert.equal(out[5], 32767);
});

test('resampleFloat32ToInt16Pcm downsamples 48 kHz to 16 kHz accurately', () => {
  // 480 samples at 48 kHz -> 10 ms -> 160 samples at 16 kHz
  const input = new Float32Array(480);
  for (let i = 0; i < input.length; i++) {
    input[i] = i / 480;
  }
  const out = resampleFloat32ToInt16Pcm(input, 48000, 16000);
  assert.equal(out.length, 160);
  assert.equal(out[0], 0);
  assert.ok(out[159] > 32000);
});

test('PcmChunker emits exact 3,200-byte little-endian chunks and flushes remainder', () => {
  const chunker = new PcmChunker();

  const firstBatch = new Int16Array(1000).fill(100);
  const emitted1 = chunker.push(firstBatch);
  assert.equal(emitted1.length, 0);

  const secondBatch = new Int16Array(2500).fill(-250);
  const emitted2 = chunker.push(secondBatch);
  // 1000 + 2500 = 3500 samples -> 2 full chunks (3200 samples), 300 remaining
  assert.equal(emitted2.length, 2);
  assert.equal(emitted2[0].length, BYTES_PER_CHUNK);
  assert.equal(emitted2[1].length, BYTES_PER_CHUNK);
  assert.equal(emitted2[0].readInt16LE(0), 100);
  assert.equal(emitted2[0].readInt16LE(1000 * 2), -250);
  assert.equal(emitted2[1].readInt16LE(0), -250);

  const remainder = chunker.flush();
  assert.ok(remainder);
  assert.equal(remainder.length, 300 * 2);
  assert.equal(chunker.flush(), null);
  assert.equal(SAMPLES_PER_CHUNK, 1600);
});

test('PreRollBuffer preserves FIFO order up to maxChunks cap', () => {
  const preRoll = new PreRollBuffer(3);
  preRoll.push(Buffer.from([1]));
  preRoll.push(Buffer.from([2]));
  preRoll.push(Buffer.from([3]));
  preRoll.push(Buffer.from([4]));

  assert.equal(preRoll.length, 3);
  const drained = preRoll.drain();
  assert.deepEqual(
    drained.map((b) => b[0]),
    [2, 3, 4]
  );
  assert.equal(preRoll.length, 0);
});
