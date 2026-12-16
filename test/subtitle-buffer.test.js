import test from 'node:test';
import assert from 'node:assert/strict';
import { SubtitleBuffer } from '../src/subtitle-buffer.js';

test('SubtitleBuffer coalesces incremental fragments with clean punctuation spacing', () => {
  const buf = new SubtitleBuffer({ maxLineChars: 80 });
  buf.appendFragment('Hello');
  buf.appendFragment(' ,');
  buf.appendFragment(' how');
  buf.appendFragment(' are you');
  const state = buf.appendFragment('?');

  assert.equal(state.previousLine, '');
  assert.equal(state.currentLine, 'Hello, how are you?');
});

test('SubtitleBuffer promotes finished turn on next utterance', () => {
  const buf = new SubtitleBuffer({ maxLineChars: 80 });
  buf.appendFragment('Good morning everyone.');
  buf.markTurnComplete();

  const afterComplete = buf.getState();
  assert.equal(afterComplete.previousLine, '');
  assert.equal(afterComplete.currentLine, 'Good morning everyone.');

  const nextUtterance = buf.appendFragment('Let us begin.');
  assert.equal(nextUtterance.previousLine, 'Good morning everyone.');
  assert.equal(nextUtterance.currentLine, 'Let us begin.');
});

test('SubtitleBuffer wraps long lines and bounds history', () => {
  const buf = new SubtitleBuffer({ maxLineChars: 24, maxHistoryLines: 3 });
  buf.appendFragment('This is a fairly long translated sentence that should wrap cleanly');
  const state = buf.getState();

  assert.ok(state.currentLine.length <= 24);
  assert.ok(state.previousLine.length > 0);
  assert.ok(state.fullText.split('\n').length <= 3);

  buf.clear();
  assert.deepEqual(buf.getState(), { lines: [], previousLine: '', currentLine: '', fullText: '' });
});

test('SubtitleBuffer preserves 3+ chronological lines across turns with newest last', () => {
  const buf = new SubtitleBuffer({ maxLineChars: 80, maxHistoryLines: 10 });
  buf.appendFragment('First sentence.');
  buf.markTurnComplete();
  buf.appendFragment('Second sentence.');
  buf.markTurnComplete();
  const state = buf.appendFragment('Third sentence.');

  assert.deepEqual(state.lines, [
    'First sentence.',
    'Second sentence.',
    'Third sentence.',
  ]);
  assert.equal(state.previousLine, 'Second sentence.');
  assert.equal(state.currentLine, 'Third sentence.');
});
