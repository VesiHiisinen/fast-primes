// B worker - atomic self-service.
// mode 'list': cap estimated from the PER-SHARE expectation (R/threads); the
//   existing grow-fallback covers rare outliers (e.g. a worker that races
//   ahead of the pack) - worst case a couple of doublings, no whole-range
//   overcommitment per worker.
// mode 'count': zero materialization; per-chunk count + on-the-fly fingerprint.
import { parentPort, workerData } from 'node:worker_threads';
import { SegmentSieve } from './sieve-kernel.mjs';

const { sab, workerIndex, start, end, chunkSize, totalChunks, claimBatch, mode = 'list', sampleMask = 8191, threads } = workerData;
const ctrl = new Int32Array(sab);
const sieve = new SegmentSieve(end, start, 49152);

if (mode === 'count') {
  let count = 0;
  let chunksDone = 0;
  let claim = Atomics.add(ctrl, 0, claimBatch);
  while (claim < totalChunks) {
    const last = Math.min(claim + claimBatch, totalChunks);
    for (let c = claim; c < last; c++) {
      const cs = start + c * chunkSize;
      const ce = Math.min(cs + chunkSize - 1, end);
      count += sieve.countRange(cs, ce, sampleMask);
      chunksDone++;
    }
    claim = Atomics.add(ctrl, 0, claimBatch);
  }
  Atomics.store(ctrl, 2 + workerIndex, chunksDone);
  parentPort.postMessage({ count, fp: sieve.fp | 0 });
} else {
  const share = (end - start) / threads;
  const mid = (start + end) / 2;
  let cap = Math.ceil(share / (Math.log(mid) - 1.1) * 1.05) + 64;
  let buf = new Float64Array(cap);
  let pos = 0;
  let chunksDone = 0;
  let claim = Atomics.add(ctrl, 0, claimBatch);
  while (claim < totalChunks) {
    const last = Math.min(claim + claimBatch, totalChunks);
    for (let c = claim; c < last; c++) {
      const cs = start + c * chunkSize;
      const ce = Math.min(cs + chunkSize - 1, end);
      pos = sieve.collectRange(cs, ce, buf, pos);
      chunksDone++;
    }
    if (pos >= cap) {
      const bigger = new Float64Array(cap * 2);
      bigger.set(buf);
      cap *= 2;
      buf = bigger;
    }
    claim = Atomics.add(ctrl, 0, claimBatch);
  }
  Atomics.store(ctrl, 2 + workerIndex, chunksDone);
  parentPort.postMessage(buf.subarray(0, pos), [buf.buffer]);
}
