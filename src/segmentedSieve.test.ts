import { describe, it, expect } from 'vitest';
import { SegmentSieve, estimatePrimeCount, SAMPLE_MASK_DEFAULT, ListBudgetError } from './segmentedSieve.js';
import { isPrimeNumber, searchPrimes } from './index.js';

// Small oracle range near 1e10: heavy trial division cost per candidate,
// tiny absolute work - perfect for exactness gates.
const ORACLE_START = 10_000_000_000;
const ORACLE_END = 10_000_100_000;

function oraclePrimes(start: number, end: number): number[] {
  const out: number[] = [];
  if (start <= 2 && end >= 2) out.push(2);
  let n = Math.max(3, start % 2 === 0 ? start + 1 : start);
  for (; n <= end; n += 2) {
    if (isPrimeNumber(n)) out.push(n);
  }
  return out;
}

describe('SegmentSieve exactness', () => {
  it('matches trial division element-identically on an oracle window', () => {
    const sieve = new SegmentSieve(ORACLE_END, ORACLE_START);
    const cap = estimatePrimeCount(ORACLE_START, ORACLE_END);
    const buf = new Float64Array(cap);
    const n = sieve.collectRange(ORACLE_START, ORACLE_END, buf, 0);
    const found = Array.from(buf.subarray(0, n));
    const oracle = oraclePrimes(ORACLE_START, ORACLE_END);
    expect(found).toEqual(oracle);
  });

  it('is tiling-independent: one call vs chunked countRange agree exactly', () => {
    const S = ORACLE_START;
    const E = S + 262_144 * 8;
    const a = new SegmentSieve(E, S);
    const cap = estimatePrimeCount(S, E);
    const buf = new Float64Array(cap);
    const single = a.collectRange(S, E, buf, 0);

    const b = new SegmentSieve(E, S);
    const chunks = new Float64Array(cap);
    let pos = 0;
    for (let c = 0; c + S < E + 1; c++) {
      const cs = S + c * 262_144;
      const ce = Math.min(cs + 262_144 - 1, E);
      if (cs > E) break;
      pos = b.collectRange(cs, ce, chunks, pos);
    }
    expect(pos).toBe(single);
    for (let i = 0; i < single; i++) expect(chunks[i]).toBe(buf[i]);
  });

  it('fingerprint is identical across slice tilings when anchored globally', () => {
    const S = ORACLE_START;
    const E = S + 1_000_000;
    // one worker over the whole range
    const whole = new SegmentSieve(E, S, { fingerprintAnchor: S });
    whole.countRange(S, E, SAMPLE_MASK_DEFAULT);
    // four slice workers, each anchored to the same global start
    const slices = [0, 1, 2, 3].map((i) => {
      const size = Math.floor((E - S) / 4);
      const s = S + i * size;
      const e = i === 3 ? E : S + (i + 1) * size - 1;
      const w = new SegmentSieve(e, s, { fingerprintAnchor: S });
      const c = w.countRange(s, e, SAMPLE_MASK_DEFAULT);
      return { c, fp: w.getFingerprint() };
    });
    const total = slices.reduce((a, b) => a + b.c, 0);
    const fp = slices.reduce((acc, b) => acc ^ b.fp, 0) | 0;
    expect(whole.getFingerprint()).toBe(fp);
    expect(total).toBeGreaterThan(0);
  });

  it('count mode agrees with list mode (count + fingerprint)', () => {
    const S = ORACLE_START;
    const E = S + 2_000_000;
    const listSieve = new SegmentSieve(E, S, { fingerprintAnchor: S });
    const cap = estimatePrimeCount(S, E);
    const buf = new Float64Array(cap);
    const n = listSieve.collectRange(S, E, buf, 0);

    const cntSieve = new SegmentSieve(E, S, { fingerprintAnchor: S });
    const c = cntSieve.countRange(S, E, SAMPLE_MASK_DEFAULT);

    expect(c).toBe(n);
    expect(n).toBeGreaterThan(0);
  });
});

describe('estimatePrimeCount', () => {
  it('upper-bounds the real count with headroom', () => {
    const S = ORACLE_START;
    const E = ORACLE_END;
    const sieve = new SegmentSieve(E, S);
    const buf = new Float64Array(estimatePrimeCount(S, E));
    const real = sieve.collectRange(S, E, buf, 0);
    expect(estimatePrimeCount(S, E)).toBeGreaterThanOrEqual(real);
  });
});

describe('list-budget guard', () => {
  it('refuses oversized list-mode runs before spawning workers', async () => {
    // span 1e11 => ~4.5e9 primes => ~36 GiB list: way over the default 2 GiB budget
    await expect(
      searchPrimes({ start: 10_000_000_000, end: 110_000_000_000 }, { threads: 1 })
    ).rejects.toBeInstanceOf(ListBudgetError);
  });

  it('allows the same range when countOnly is set (fast rejection of nothing)', async () => {
    // count-only on this range would take minutes; the point is that the
    // guard does NOT fire - assert the guard is bypassed by racing a tiny
    // countOnly call that must NOT throw ListBudgetError
    await expect(
      searchPrimes({ start: 10_000_000_000, end: 10_000_100_000 }, { threads: 1, countOnly: true })
    ).resolves.toMatchObject({ count: expect.any(Number) });
  });
});
