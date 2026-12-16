const DEFAULT_MAX_LINE_CHARS = 74;
const DEFAULT_MAX_HISTORY_LINES = 20;

/**
 * Normalize whitespace and punctuation spacing inside a single subtitle line.
 *
 * @param {string} text
 * @returns {string}
 */
function normalizeSpacing(text) {
  return text
    .replace(/\s+/g, ' ')
    .replace(/\s+([,.;:!?])/g, '$1')
    .trimStart();
}

/**
 * Wrap `text` into lines of at most `maxChars`, splitting on word boundaries when possible.
 *
 * @param {string} text
 * @param {number} maxChars
 * @returns {string[]}
 */
function wrapLine(text, maxChars) {
  const cleaned = normalizeSpacing(text).trim();
  if (!cleaned) {
    return [];
  }
  const lines = [];
  let remaining = cleaned;

  while (remaining.length > maxChars) {
    let splitAt = remaining.lastIndexOf(' ', maxChars);
    if (splitAt <= Math.floor(maxChars * 0.35)) {
      splitAt = maxChars;
    }
    lines.push(remaining.slice(0, splitAt).trim());
    remaining = remaining.slice(splitAt).trimStart();
  }

  if (remaining.length > 0) {
    lines.push(remaining);
  }
  return lines;
}

/**
 * Manages streaming translation transcript fragments into a clean, bounded
 * rolling subtitle history.
 */
export class SubtitleBuffer {
  /**
   * @param {object} [options]
   * @param {number} [options.maxLineChars=74]
   * @param {number} [options.maxHistoryLines=20]
   */
  constructor({ maxLineChars = DEFAULT_MAX_LINE_CHARS, maxHistoryLines = DEFAULT_MAX_HISTORY_LINES } = {}) {
    this.maxLineChars = maxLineChars;
    this.maxHistoryLines = maxHistoryLines;
    this._completedLines = [];
    this._currentLine = '';
    this._turnPendingSeal = false;
  }

  /**
   * Append an incremental `outputTranscription.text` fragment.
   *
   * @param {string} fragment
   * @returns {{ lines: string[], previousLine: string, currentLine: string, fullText: string }}
   */
  appendFragment(fragment) {
    if (typeof fragment !== 'string' || fragment.length === 0) {
      return this.getState();
    }

    if (this._turnPendingSeal && this._currentLine.trim().length > 0) {
      this._pushCompletedLines(wrapLine(this._currentLine, this.maxLineChars));
      this._currentLine = '';
      this._turnPendingSeal = false;
    } else if (this._turnPendingSeal) {
      this._turnPendingSeal = false;
    }

    const needsBoundarySpace =
      this._currentLine.length > 0 &&
      !/\s$/.test(this._currentLine) &&
      /[.!?]$/.test(this._currentLine) &&
      /^[A-Za-z0-9]/.test(fragment);

    const joined = needsBoundarySpace
      ? `${this._currentLine} ${fragment}`
      : `${this._currentLine}${fragment}`;

    let normalized = normalizeSpacing(joined);

    while (normalized.length > this.maxLineChars) {
      let splitAt = normalized.lastIndexOf(' ', this.maxLineChars);
      if (splitAt <= Math.floor(this.maxLineChars * 0.35)) {
        splitAt = this.maxLineChars;
      }
      const finished = normalized.slice(0, splitAt).trim();
      if (finished.length > 0) {
        this._pushCompletedLines([finished]);
      }
      normalized = normalized.slice(splitAt).trimStart();
    }

    this._currentLine = normalized;
    return this.getState();
  }

  /**
   * Mark the end of a model translation turn so the next utterance promotes
   * the current line cleanly to `previousLine`.
   */
  markTurnComplete() {
    if (this._currentLine.trim().length > 0) {
      this._turnPendingSeal = true;
    }
  }

  /**
   * Return the rolling subtitle lines (oldest to newest) and bounded full text.
   *
   * @returns {{ lines: string[], previousLine: string, currentLine: string, fullText: string }}
   */
  getState() {
    const active = this._currentLine.trimEnd();
    const prev =
      this._completedLines.length > 0
        ? this._completedLines[this._completedLines.length - 1]
        : '';

    const allLines = active
      ? [...this._completedLines, active]
      : [...this._completedLines];
    const boundedLines = allLines.slice(-this.maxHistoryLines);

    return {
      lines: boundedLines,
      previousLine: active ? prev : boundedLines.slice(-2, -1)[0] ?? '',
      currentLine: active || boundedLines[boundedLines.length - 1] || '',
      fullText: boundedLines.join('\n'),
    };
  }

  /**
   * Reset all buffered subtitle state.
   */
  clear() {
    this._completedLines = [];
    this._currentLine = '';
    this._turnPendingSeal = false;
  }

  _pushCompletedLines(lines) {
    for (const line of lines) {
      if (!line) continue;
      this._completedLines.push(line);
    }
    if (this._completedLines.length > this.maxHistoryLines) {
      this._completedLines = this._completedLines.slice(-this.maxHistoryLines);
    }
  }
}
