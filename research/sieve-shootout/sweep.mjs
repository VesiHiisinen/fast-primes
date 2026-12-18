// K-sweep runner v3 (segmented sieve, zero-GC workers, transferable results).
// Silent wrapper: no progress logging, ONE summary printout at the end.
// Timing window = last worker message (sort/verify are outside it).
//   node sweep.mjs <start> <end> [--threads N] [--chunk N] [--rounds R] [--warmup W]
//     [--combos A,B256,B64,B8,B1] [--json out.json]
import { Worker } from 'node:worker_threads';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WORKER_A = path.join(HERE, 'worker-preassign.mjs');
const WORKER_B = path.join(HERE, 'worker-atomics.mjs');

const args = process.argv.slice(2);
const num = (v) => parseInt(v, 10);
const opt = (name, def) => {
  const i = args.indexOf(`--${name}`);
  if (i === -1) return def;
  if (typeof def === 'boolean') {
    if (i + 1 >= args.length || args[i + 1].startsWith('--')) return true;
    return args[i + 1] === 'true';
  }
  if (i + 1 >= args.length) return def;
  return def?.constructor === Number ? num(args[i + 1]) : args[i + 1];
};
const positional = args.filter((a, i) => !a.startsWith('--') && (i === 0 || !args[i - 1].startsWith('--')));

const start = num(positional[0]);
const end = num(positional[1]);
const threads = opt('threads', Math.min(4, os.cpus().length));
const chunk = opt('chunk', 262144);
const rounds = opt('rounds', 2);
const warmup = opt('warmup', 1);
const combosArg = opt('combos', 'A,B256,B64,B8,B1');
const jsonPath = opt('json', null);

const totalChunks = Math.max(1, Math.ceil((end - start) / chunk));
const countOnly = opt('count-only', false);
const sampleMask = opt('sample-mask', 8191);
const wallStart = new Date().toISOString();

const runOne = (combo) => {
  const Knum = combo === 'A' ? 0 : num(combo.slice(1));
  const workerPath = Knum === 0 ? WORKER_A : WORKER_B;
  return new Promise((resolve, reject) => {
    const t0 = performance.now();
    const ctrlRef = Knum === 0 ? null : new Int32Array(new SharedArrayBuffer(4 * (2 + threads)));
    const workers = [];
    for (let i = 0; i < threads; i++) {
      const opts = Knum === 0
        ? { workerData: { start: start + i * Math.floor((end - start) / threads),
                          end: i === threads - 1 ? end : start + (i + 1) * Math.floor((end - start) / threads) - 1,
                          segmentWidth: chunk, mode: countOnly ? 'count' : 'list', sampleMask, rangeStart: start } }
        : { workerData: { sab: ctrlRef.buffer, workerIndex: i, start, end, chunkSize: chunk, totalChunks, claimBatch: Knum,
                          mode: countOnly ? 'count' : 'list', sampleMask, threads } };
      const w = new Worker(workerPath, opts);
      w.on('error', reject);
      w.on('exit', (c) => c !== 0 && reject(new Error(`worker exit ${c}`)));
      workers.push(w);
    }
    const results = [];
    for (const w of workers) {
      w.on('message', (msg) => {
        results.push(msg);
        if (results.length === workers.length) {
          const isCount = !(results[0] instanceof Float64Array);
          resolve({
            duration: performance.now() - t0,
            count: results.reduce((a, b) => a + (isCount ? b.count : b.length), 0),
            fp: isCount ? (results.reduce((a, b) => a ^ b.fp, 0) | 0) : null,
            arrays: isCount ? null : results,
            ctrl: ctrlRef,
          });
        }
      });
    }
  });
};

const sortedConcat = (arrays) => {
  const total = arrays.reduce((a, b) => a + b.length, 0);
  const all = new Float64Array(total);
  let p = 0;
  for (const a of arrays) { all.set(a, p); p += a.length; }
  all.sort();
  return all;
};

const metaOf = (combo, duration, count, ctrl) =>
  combo === 'A'
    ? { combo, durationMs: duration, count }
    : {
        combo,
        durationMs: duration,
        count,
        workPerWorker: ctrl ? Array.from(ctrl).slice(2, 2 + threads) : undefined,
        claimOps: ctrl ? ctrl[0] - threads * num(combo.slice(1)) : undefined,
      };

const combos = combosArg.split(',').filter(Boolean);

// warmup with verification per combo:
//   count mode: count + fingerprint equal (zero memory at any range size)
//   list mode : element-identity against the sorted anchor (small ranges)
let anchorList = null;
let anchorFp = null;
let anchorCount = 0;
const verified = new Set();
for (let w = 0; w < warmup; w++) {
  for (const combo of combos) {
    const r = await runOne(combo);
    if (anchorCount === 0) anchorCount = r.count;
    if (countOnly) {
      if (anchorFp === null) anchorFp = r.fp;
      if (r.count !== anchorCount || r.fp !== anchorFp) {
        console.error(`MISMATCH in warmup: ${combo} (count ${r.count}/${anchorCount}, fp ${r.fp}/${anchorFp})`);
        process.exit(1);
      }
      verified.add(combo);
    } else {
      if (r.count !== anchorCount) {
        console.error(`MISMATCH in warmup: ${combo} ${r.count} != ${anchorCount}`);
        process.exit(1);
      }
      if (combo !== 'A' && !verified.has(combo)) {
        const mine = sortedConcat(r.arrays);
        let same = mine.length === anchorList.length;
        if (same) for (let i = 0; i < mine.length; i++) if (mine[i] !== anchorList[i]) { same = false; break; }
        if (!same) {
          console.error(`ELEMENT MISMATCH for ${combo}`);
          process.exit(1);
        }
        verified.add(combo);
      }
      if (anchorList === null && combo === 'A') anchorList = sortedConcat(r.arrays);
    }
    r.arrays = null;
  }
}
anchorList = null; // release verification memory

// timed rounds: count (+fp in count mode) gate; arrays released immediately
const samples = new Map(combos.map((c) => [c, []]));
const rows = [];
const lastMeta = new Map();
for (let r = 1; r <= rounds; r++) {
  for (const combo of combos) {
    const res = await runOne(combo);
    if (res.count !== anchorCount || (countOnly && res.fp !== anchorFp)) {
      console.error(`MISMATCH ${combo}: count ${res.count}/${anchorCount} fp ${res.fp}/${anchorFp}`);
      process.exit(1);
    }
    const meta = metaOf(combo, res.duration, res.count, res.ctrl);
    if (countOnly) meta.fp = res.fp;
    lastMeta.set(combo, meta);
    samples.get(combo).push(res.duration);
    rows.push(meta);
    res.arrays = null;
  }
}

// ── the ONE printout ──────────────────────────────────────────────────────
const wallEnd = new Date().toISOString();
const lines = [];
lines.push(`K-SWEEP RESULT  span=[${start}, ${end}]  threads=${threads}  chunk=${chunk}  mode=${countOnly ? 'count-only' : 'list'}  rounds=${rounds} (+${warmup} warmup)  wall=${wallStart} -> ${wallEnd}`);
lines.push(`primes: ${anchorCount} (verified equal, element-identical per combo)`);
const aMean = samples.has('A') ? samples.get('A').reduce((a, b) => a + b, 0) / samples.get('A').length : 0;
for (const combo of combos) {
  const xs = samples.get(combo);
  const mean = xs.reduce((a, b) => a + b, 0) / xs.length;
  const sd = xs.length > 1 ? Math.sqrt(xs.reduce((a, b) => a + (b - mean) ** 2, 0) / (xs.length - 1)) : 0;
  const margin = combo === 'A' ? 'baseline' : `${(((mean - aMean) / aMean) * 100).toFixed(2)}%`;
  lines.push(
    `${combo.padEnd(5)} mean ${mean.toFixed(0).padStart(6)}ms  sd ${sd.toFixed(0).padStart(4)}  vs A ${margin.padStart(9)}  reps [${xs.map((x) => x.toFixed(0)).join(', ')}]`
  );
}
if (jsonPath) {
  fs.writeFileSync(
    jsonPath,
    JSON.stringify(
      { start, end, threads, chunk, rounds, warmup, anchorPrimes: anchorCount, wallStart, wallEnd, samples: Object.fromEntries([...samples].map(([k, v]) => [k, v])), rows, lastMeta: Object.fromEntries(lastMeta) },
      null,
      1
    )
  );
  lines.push(`json: ${jsonPath}`);
}
console.log(lines.join('\n'));
process.exit(0);
