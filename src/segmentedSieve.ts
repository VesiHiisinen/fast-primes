/**
 * Segmented sieve engine: O(24KB + base-primes) memory per worker window,
 * per-base-prime cursors (no per-window division storms), L1-resident windows,
 * and a tiling-independent XOR fingerprint for zero-copy verification.
 *
 * Replaces the trial-division CPU path of the library; the public API
 * (`searchPrimes`) is unchanged.
 */

/** Window width in numbers must be even (odd-close windows are exact). */
const WINDOW_DEFAULT = 49152; // 24KB odd-flag buffer - L1-resident

/** Default fingerprint sampling: a prime is sampled when (globalIdx & mask) === 0. */
export const SAMPLE_MASK_DEFAULT = 8191;

/**
 * Default cap for the materialized primes list in list mode: the engine
 * refuses (before spawning workers) any list-mode run whose estimated
 * list exceeds this many BYTES. Override via options.listBudgetBytes,
 * or switch to countOnly for constant-memory counting.
 */
export const LIST_BUDGET_BYTES_DEFAULT = 2 * 1024 * 1024 * 1024;

/** Thrown when a list-mode run would materialize more than the list budget. */
export class ListBudgetError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ListBudgetError';
  }
}

/** Sieve of Eratosthenes up to n - the base-prime list for segmented sieving. */
export function smallPrimesUpTo(n: number): number[] {
  const flags = new Uint8Array(n + 1);
  const out: number[] = [];
  for (let i = 2; i <= n; i++) {
    if (!flags[i]) {
      out.push(i);
      for (let j = i * i; j <= n; j += i) flags[j] = 1;
    }
  }
  return out;
}

/**
 * Conservative upper-bound estimate for the primes in [start, end].
 * Used to preallocate result buffers without whole-range overcommitment.
 */
export function estimatePrimeCount(start: number, end: number): number {
  const mid = (start + end) / 2;
  const logMid = Math.log(mid);
  const denom = logMid > 1.1 ? logMid - 1.1 : 1; // π(x)-safe at low ranges
  return Math.ceil(((end - start + 1) / denom) * 1.05) + 64;
}

/**
 * Segmented sieve over [rangeStart, end].
 *
 * - `cursorStart`: where the cursor state initializes (a worker's slice start)
 * - `fingerprintAnchor`: the GLOBAL range start used by fingerprint sampling
 *   (defaults to cursorStart; slice workers must pass the global anchor so
 *   partial orders fold to the same fingerprint)
 */
export class SegmentSieve {
  private base: number[];
  private window: number;
  private flags: Uint8Array;
  private cursors: Float64Array;
  private readonly anchor: number;
  private fp: number;

  constructor(
    end: number,
    cursorStart: number,
    options: { window?: number; fingerprintAnchor?: number } = {}
  ) {
    this.base = smallPrimesUpTo(Math.ceil(Math.sqrt(end))).filter((p) => p !== 2);
    const w = options.window ?? WINDOW_DEFAULT;
    this.window = w % 2 === 0 ? w : w + 1;
    this.flags = new Uint8Array(this.window / 2);
    this.cursors = new Float64Array(this.base.length);
    this.anchor = options.fingerprintAnchor ?? cursorStart;
    this.fp = 0;
    this.initCursors(cursorStart);
  }

  private initCursors(start: number): void {
    for (let bi = 0; bi < this.base.length; bi++) {
      const p = this.base[bi];
      let mult = Math.ceil(Math.max(start, p * p) / p) * p;
      if (mult % 2 === 0) mult += p;
      this.cursors[bi] = mult;
    }
  }

  /** Fingerprint of all primes seen so far (XOR-fold over sampled values). */
  getFingerprint(): number {
    return this.fp | 0;
  }

  /**
   * Sieve [lo, hi] and append primes to `buf` from `pos`; returns the new pos.
   * `lo` must be odd-aligned relative to the previous call (windows tile
   * contiguously; this method handles the alignment itself).
   */
  collectWindow(lo: number, hi: number, buf: Float64Array, pos: number): number {
    let a = lo % 2 === 0 ? lo + 1 : lo;
    if (a > hi) return pos;
    const m = Math.floor((hi - a) / 2) + 1;
    const flags = this.flags;
    flags.fill(0, 0, m);
    for (let bi = 0; bi < this.base.length; bi++) {
      const p = this.base[bi];
      let x = this.cursors[bi];
      if (x > hi) continue;
      if (x < a) {
        x = Math.ceil((a > p * p ? a : p * p) / p) * p;
        if (x % 2 === 0) x += p;
      }
      const i0 = (x - a) / 2;
      const iLast = i0 + Math.floor((m - 1 - i0) / p) * p;
      for (let i = i0; i < m; i += p) flags[i] = 1;
      this.cursors[bi] = a + 2 * (iLast + p);
    }
    let newPos = pos;
    for (let i = 0; i < m; i++) {
      if (flags[i] === 0) {
        buf[newPos++] = a + 2 * i;
      }
    }
    return newPos;
  }

  /** Collect primes of [start, end] in internal windows; returns the new pos. */
  collectRange(start: number, end: number, buf: Float64Array, pos: number): number {
    if (start <= 2 && end >= 2) {
      buf[pos++] = 2;
    }
    let a = start % 2 === 0 ? start + 1 : start;
    if (a < 3) a = 3; // skip 1 and negative odds
    while (a <= end) {
      const b = Math.min(a + this.window - 1, end);
      pos = this.collectWindow(a, b, buf, pos);
      a = b + 1;
      if (a % 2 === 0) a++;
    }
    return pos;
  }

  /** Count primes of a window and fold the fingerprint; no materialization. */
  countWindow(lo: number, hi: number, sampleMask: number): number {
    let a = lo % 2 === 0 ? lo + 1 : lo;
    if (a > hi) return 0;
    const m = Math.floor((hi - a) / 2) + 1;
    const flags = this.flags;
    flags.fill(0, 0, m);
    for (let bi = 0; bi < this.base.length; bi++) {
      const p = this.base[bi];
      let x = this.cursors[bi];
      if (x > hi) continue;
      if (x < a) {
        x = Math.ceil((a > p * p ? a : p * p) / p) * p;
        if (x % 2 === 0) x += p;
      }
      const i0 = (x - a) / 2;
      const iLast = i0 + Math.floor((m - 1 - i0) / p) * p;
      for (let i = i0; i < m; i += p) flags[i] = 1;
      this.cursors[bi] = a + 2 * (iLast + p);
    }
    let cnt = 0;
    const gBase = (a - this.anchor) / 2;
    for (let i = 0; i < m; i++) {
      if (flags[i] === 0) {
        cnt++;
        const g = gBase + i;
        if ((g & sampleMask) === 0) {
          const v = a + 2 * i;
          this.fp ^= Math.imul(v % 2147483647, 2654435761) | 0;
        }
      }
    }
    return cnt;
  }

  /** Count primes of [start, end]; fingerprint accumulates into this instance. */
  countRange(start: number, end: number, sampleMask: number): number {
    let cnt = 0;
    if (start <= 2 && end >= 2) {
      cnt++;
      this.fp ^= Math.imul(2 % 2147483647, 2654435761) | 0;
    }
    let a = start % 2 === 0 ? start + 1 : start;
    if (a < 3) a = 3; // skip 1 and negative odds
    while (a <= end) {
      const b = Math.min(a + this.window - 1, end);
      cnt += this.countWindow(a, b, sampleMask);
      a = b + 1;
      if (a % 2 === 0) a++;
    }
    return cnt;
  }
}
