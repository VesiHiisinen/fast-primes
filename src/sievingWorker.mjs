// Raw .mjs worker (repo pattern, mirrors gpu-sieve-worker.mjs): spawned both
// from dist/ (compiled sibling imports) and from src/ (type-stripped .ts
// fallback import). Computes the primes of its statically assigned slice
// and messages back either a transferred Float64Array of primes
// ('list' mode) or { count, fingerprint } ('count' mode).
import { parentPort, workerData } from 'worker_threads';

let SegmentSieve;
let estimatePrimeCount;
let SAMPLE_MASK_DEFAULT;
try {
  ({ SegmentSieve, estimatePrimeCount, SAMPLE_MASK_DEFAULT } = await import(
    './segmentedSieve.js'
  ));
} catch {
  ({ SegmentSieve, estimatePrimeCount, SAMPLE_MASK_DEFAULT } = await import(
    './segmentedSieve.ts'
  ));
}

const data = workerData;
const { start, end, rangeStart } = data;
const mode = data.mode ?? 'list';
const sampleMask = data.sampleMask ?? 8191;
const windowSize = 49152;

if (!parentPort) {
  throw new Error('sievingWorker must run as a worker thread');
}
const port = parentPort;

const sieve = new SegmentSieve(end, start, { fingerprintAnchor: rangeStart });

if (mode === 'count') {
  const count = sieve.countRange(start, end, sampleMask);
  port.postMessage({ count, fingerprint: sieve.getFingerprint() });
} else {
  const mid = (start + end) / 2;
  const logMid = Math.log(mid);
  const denom = logMid > 1.1 ? logMid - 1.1 : 1;
  let cap = Math.ceil(((end - start + 1) / denom) * 1.05) + 64;
  let buf = new Float64Array(cap);
  let pos = sieve.collectRange(start, end, buf, 0);
  while (pos >= cap) {
    const bigger = new Float64Array(cap * 2);
    bigger.set(buf);
    cap *= 2;
    buf = bigger;
    pos = sieve.collectRange(end - 1, end, buf, pos);
  }
  port.postMessage(buf.subarray(0, pos), [buf.buffer]);
}

void SAMPLE_MASK_DEFAULT;
void estimatePrimeCount;
