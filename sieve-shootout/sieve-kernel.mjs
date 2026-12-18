// Segmented sieve kernel v3 - memory-conscious variant.
//
// Changes vs v2 (driven by the memory-bound observation: cores idle-stall):
//  - per-base-prime cursors: cross-window incremental "next multiple" state,
//    no ceil/division storm per window (was ~10k divisions per segment)
//  - L1-resident scan windows: default 49,152 numbers = 24KB odd-flags
//    (v2 scanned 131KB windows - L2-bound, and worse: below-L1 on some paths)
//  - caller-owned preallocated Float64Array output, writes via position;
//    NO array growth, NO GC in the collection path (the JS-array-push +
//    geometric reallocation pattern produced realloc memcpys + major GC
//    pauses -> the visible core fluctuation)
//
// Exactness: primes <= 2^53 - Float64Array stores them exactly.

export function smallPrimesUpTo(n) {
  const f = new Uint8Array(n + 1);
  const out = [];
  for (let i = 2; i <= n; i++) {
    if (!f[i]) {
      out.push(i);
      for (let j = i * i; j <= n; j += i) f[j] = 1;
    }
  }
  return out;
}

export class SegmentSieve {
  // `end` defines the base-prime ceiling; `cursorStart` initialises cursors;
  // `fpAnchor` = GLOBAL range start used for fingerprint sampling (defaults
  // to cursorStart; A-style slice workers must pass the global start).
  constructor(end, cursorStart, window = 49152, fpAnchor = cursorStart) {
    this.base = smallPrimesUpTo(Math.ceil(Math.sqrt(end)));
    this.base = this.base.filter((p) => p !== 2);
    this.window = window % 2 === 0 ? window : window + 1;
    this.flags = new Uint8Array(this.window / 2);
    this.cursors = new Float64Array(this.base.length);
    this.rangeStart = fpAnchor;
    this.fp = 0; // XOR-folded fingerprint over sampled primes (value-space)
    this.initCursors(cursorStart);
  }

  initCursors(start) {
    const base = this.base;
    for (let bi = 0; bi < base.length; bi++) {
      const p = base[bi];
      let mult = Math.ceil((start > p * p ? start : p * p) / p) * p;
      if (mult % 2 === 0) mult += p;
      this.cursors[bi] = mult;
    }
  }

  // Sieve the window [lo, hi] (lo odd-aligned by prior call sequence) and
  // append found primes to buf starting at `pos`. Returns the new position.
  // Windows must be consumed contiguously from initCursors(start) onward.
  collectWindow(lo, hi, buf, pos) {
    const m = Math.floor((hi - lo) / 2) + 1; // exact odd count for odd `lo`
    const flags = this.flags;
    flags.fill(0, 0, m);
    const base = this.base;
    const cursors = this.cursors;
    for (let bi = 0; bi < base.length; bi++) {
      const p = base[bi];
      let x = cursors[bi];
      if (x > hi) continue;
      if (x < lo) {
        x = Math.ceil((lo > p * p ? lo : p * p) / p) * p;
        if (x % 2 === 0) x += p;
      }
      const i0 = (x - lo) / 2;
      const iLast = i0 + Math.floor((m - 1 - i0) / p) * p;
      for (let i = i0; i < m; i += p) flags[i] = 1;
      cursors[bi] = lo + 2 * (iLast + p);
    }
    let newPos = pos;
    for (let i = 0; i < m; i++) {
      if (flags[i] === 0) {
        buf[newPos++] = lo + 2 * i;
      }
    }
    return newPos;
  }

  // Sweep [lo, hi] in even windows; maintains contiguous cursor sequence.
  collectRange(lo, hi, buf, pos) {
    const w = this.window;
    let a = lo % 2 === 0 ? lo + 1 : lo;
    while (a <= hi) {
      const b = Math.min(a + w - 1, hi);
      pos = this.collectWindow(a, b, buf, pos);
      a = b + 1;
      if (a % 2 === 0) a++; // re-align: window close may be even + 1
    }
    return pos;
  }

  // Count-only sweep: identical marking, no materialization. Prime count plus
  // a commutative (XOR) fingerprint over a value-determined sample subset:
  // a prime v is sampled iff (globalOddIndex(v) & sampleMask) === 0, where
  // globalOddIndex = (v - rangeStart) / 2. Sampling is tiling-independent,
  // so any scheduler's partial order folds to the same fingerprint.
  countWindow(lo, hi, sampleMask) {
    let a = lo % 2 === 0 ? lo + 1 : lo;
    if (a > hi) return 0;
    const m = Math.floor((hi - a) / 2) + 1;
    const flags = this.flags;
    flags.fill(0, 0, m);
    const base = this.base;
    const cursors = this.cursors;
    for (let bi = 0; bi < base.length; bi++) {
      const p = base[bi];
      let x = cursors[bi];
      if (x > hi) continue;
      if (x < a) {
        x = Math.ceil((a > p * p ? a : p * p) / p) * p;
        if (x % 2 === 0) x += p;
      }
      const i0 = (x - a) / 2;
      const iLast = i0 + Math.floor((m - 1 - i0) / p) * p;
      for (let i = i0; i < m; i += p) flags[i] = 1;
      cursors[bi] = a + 2 * (iLast + p);
    }
    let cnt = 0;
    const gBase = (a - this.rangeStart) / 2;
    const RS = this.rangeStart;
    for (let i = 0; i < m; i++) {
      if (flags[i] === 0) {
        cnt++;
        const g = gBase + i;
        if ((g & sampleMask) === 0) {
          const v = RS + 2 * g;
          this.fp ^= Math.imul(v % 2147483647, 2654435761) | 0;
        }
      }
    }
    return cnt;
  }

  countRange(lo, hi, sampleMask) {
    const w = this.window;
    let a = lo % 2 === 0 ? lo + 1 : lo;
    let cnt = 0;
    while (a <= hi) {
      const b = Math.min(a + w - 1, hi);
      cnt += this.countWindow(a, b, sampleMask);
      a = b + 1;
      if (a % 2 === 0) a++;
    }
    return cnt;
  }
}
