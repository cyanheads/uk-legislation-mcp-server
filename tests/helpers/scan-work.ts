/**
 * @fileoverview Counts the characters a synchronous call scans through
 * `RegExp.prototype.exec` and `String.prototype.indexOf`, so a test bounds the
 * work of a scan or a parse by a count that is the same on every machine and
 * runtime instead of by a clock. `test`, `match`, `matchAll`, `replace`,
 * `search` and `split` reach the replaced `exec` through the spec's
 * `RegExpExec`, on Bun and Node alike. A count sees work repeated per item over
 * the input, not backtracking inside one match, which it counts once from start
 * to end however often the engine retries.
 * @module tests/helpers/scan-work
 */

/** What one call returned, and the characters it scanned. */
export interface ScanWork<T> {
  /**
   * Characters `exec` scanned: from where each call starts (`lastIndex` for a
   * global or sticky pattern, else 0) to the end of its match, or of the string
   * when it finds none.
   */
  exec: number;
  /**
   * Characters `indexOf` scanned: from its start position to the end of the
   * needle it found, or of the string when it finds none.
   */
  indexOf: number;
  result: T;
}

/**
 * Runs `run` with `exec` and `indexOf` counting what each call scans, and
 * restores both before returning or throwing. Keep assertions outside `run`:
 * they would count their own scans.
 */
export function countScans<T>(run: () => T): ScanWork<T> {
  const exec = RegExp.prototype.exec;
  const indexOf = String.prototype.indexOf;
  let execChars = 0;
  let indexOfChars = 0;
  RegExp.prototype.exec = function (this: RegExp, value: string) {
    const from = this.global || this.sticky ? this.lastIndex : 0;
    const match = exec.call(this, value);
    execChars += (match ? match.index + match[0].length : value.length) - from;
    return match;
  };
  String.prototype.indexOf = function (this: string, needle: string, position?: number) {
    const from = Math.max(0, Math.min(position ?? 0, this.length));
    const at = indexOf.call(this, needle, position);
    indexOfChars += (at === -1 ? this.length : at + needle.length) - from;
    return at;
  };
  try {
    const result = run();
    return { result, exec: execChars, indexOf: indexOfChars };
  } finally {
    RegExp.prototype.exec = exec;
    String.prototype.indexOf = indexOf;
  }
}
