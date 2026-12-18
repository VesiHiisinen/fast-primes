> This directory is research tooling, NOT part of the npm package (package.json `files` ships only dist/ + README + LICENSE). The shipped engine lives in `src/segmentedSieve.ts` + `src/sievingWorker.mjs`.

# sieve-shootout

Segmented-sieve scheduler shootout: **pre-assignment (A)** vs **shared-memory self-service
(B)** over one identical kernel, born from the interview-thread debate and measured on
real hardware. Full protocol, price tables, and all measurement addenda live in the
published doc: https://markdown.pikselimaa.fi/v/ZGvXVPDpizfOAoIwA5x34w

## Files

| file | role |
|---|---|
| `sieve-kernel.mjs` | segmented sieve: per-base-prime cursors, L1-resident 24KB windows, count-mode with value-space XOR fingerprint |
| `worker-preassign.mjs` | A: one static range per worker, one message, ephemeral |
| `worker-atomics.mjs` | B: pool born once, `Atomics.add` batch claims, per-worker chunk accounting |
| `sweep.mjs` | alternating K-sweep runner, silent (one summary printout), correctness gates |
| `trial-kernel-reference.mjs` | the original 6k+-1 trial-division kernel, kept as an element-identity oracle for small windows |

## Usage

```bash
# scheduler comparison at a span (count-only: ~120MB RAM for any reasonable span)
node sweep.mjs 10000000 12000000000 --threads 4 --chunk 262144 \
     --rounds 3 --warmup 1 --count-only --combos A,B256,B64,B8,B1

# list materialization with element-identity verification (small spans only)
node sweep.mjs 10000000000 10020000000 --threads 4 --rounds 3 --combos preassign-mode...
```

The `--count-only` mode never materializes prime lists: the worker returns
`{count, fingerprint}` and the gate compares counts + fingerprints across all
combos before any timing is accepted. Sampling is value-determined
(`globalOddIndex(v) & 8191`), so any scheduling order folds to the same
fingerprint - verified across A-slice and B-chunk tilings.

## Measured headlines (2026-12-18)

- i7-11800H laptop, 16 threads, 1B span: A-preassign wins (+5.9..8.6% over B64)
- i5-6600K (4T), 1B span list-mode: A 1695ms; B64 +5.5%, B1 +33.9%
- i5-6600K, **2B span count-only: peak RSS 123MB** (vs ~7.4GB materialized);
  A 3476ms, B8 +0.23%, B64 +4.1%, B256 +9.2%, B1 +15.6%
- Coordination tax (3815 `Atomics.add`): ~0.003% of a rep - never the bottleneck.
  The real levers: worker spawn amortization, claim-granularity vs re-anchor cost,
  and the result-buffer policy.
