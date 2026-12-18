// A worker - static pre-assignment.
// mode 'list' (default): preallocated Float64Array, transferable message;
//   cap estimated from the worker's OWN slice (per-share), grow-fallback for outliers.
// mode 'count': count-only, zero materialization, fingerprint computed on the fly.
import { parentPort, workerData } from 'node:worker_threads';
import { SegmentSieve } from './sieve-kernel.mjs';

const { start, end, segmentWidth, mode = 'list', sampleMask = 8191, rangeStart } = workerData;

const sieve = new SegmentSieve(end, start, 49152, rangeStart ?? start);

if (mode === 'count') {
  const count = sieve.countRange(start, end, sampleMask);
  parentPort.postMessage({ count, fp: sieve.fp | 0 });
} else {
  const mid = (start + end) / 2;
  let cap = Math.ceil((end - start + 1) / (Math.log(mid) - 1.1) * 1.03) + 64;
  let buf = new Float64Array(cap);
  let pos = sieve.collectRange(start, end, buf, 0);
  while (pos >= cap) {
    const bigger = new Float64Array(cap * 2);
    bigger.set(buf);
    cap *= 2;
    buf = bigger;
    pos = sieve.collectRange(end - 1, end, buf, pos);
  }
  parentPort.postMessage(buf.subarray(0, pos), [buf.buffer]);
}
