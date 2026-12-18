# 🔢 fast-prime-search

High-performance prime number search using multithreading in TypeScript.

[![npm version](https://badge.fury.io/js/fast-prime-search.svg)](https://www.npmjs.com/package/fast-prime-search)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)
[![Node.js Version](https://img.shields.io/badge/node-%3E%3D18.0.0-brightgreen.svg)](https://nodejs.org/)

> **Blazing fast prime number search** using Node.js worker_threads and a segmented sieve engine (odd-only flag space, per-base-prime cursors, L1-resident windows).

## 🚀 Performance

The CPU backend is a **segmented sieve** (per-base-prime cursors, L1-resident
windows, transferable zero-copy results). It supersedes the original
trial-division kernel and keeps a **memory-flat profile at any range size**.

### Benchmark results, segmented engine (i5-6600K, 4 physical threads)

List mode, fresh 2026-12-18 runs (`backend: 'cpu'`), best of 2:

| Range | 1 thread | 2 threads | 4 threads |
|-------|---------|-----------|-----------|
| 1M    | 51 ms   | 51 ms     | 70 ms     |
| 10M   | 141 ms  | 130 ms    | 136 ms    |
| 100M  | 967 ms  | 838 ms    | 798 ms    |

### Prime throughput, 4 physical threads (i5-6600K)

| Workload | Primes found | Time (4 threads) | **Primes/second** |
|----------|-------------|------------------|-------------------|
| 1M   | 78,498      | 70 ms  | 1.1 M/s |
| 10M  | 664,579     | 136 ms | 4.9 M/s |
| 100M | 5,761,455   | 798 ms | 7.2 M/s |
| 1B   | 43,336,106  | 1.75 s | **24.8 M/s** |
| 2B   | 86,503,340  | 3.4 s  | **25.6 M/s** |

*1M-100M list mode (`backend: 'cpu'`), 1B-2B count-only mode; fingerprints
for reproducibility: 1B = 2dc4be26, 2B = fb29be26. Throughput climbs with
span as sieve amortization kicks in - ~25 million primes/s sustained at
billion-scale on a desktop 4-core CPU, with ~120 MB RAM in count-only mode.*

On the i7-11800H laptop (16 threads), a **1B span takes ~6.3 s** in list mode
with count verified identical across schedulers (see the shootout doc).

**Key findings:**
- 100M in ~0.8 s at 4 threads; large-span counts at **1.5-2.5 G primes/min**
- The GPU-less box pays a ~1.4 s WebGPU probe per 'auto' call: pass
  `backend: 'cpu'` to skip it (counted in the tables above as 'cpu')
- Count-only mode is memory-flat: the 90B span ran with the same ~120 MB
  footprint as the 1M run
- List mode is budget-guarded: `ListBudgetError` fires before workers spawn
  when the materialized list would exceed `listBudgetBytes` (default 2 GiB)

### Thread scaling (100M, list mode, 4 physical threads)

| Threads | Time | Speedup |
|---------|------|---------|
| 1 | 0.97 s | 1.00x |
| 2 | 0.84 s | 1.15x |
| 4 | 0.80 s | 1.21x |

Scaling is modest at 100M because the sieve is memory-bandwidth-adjacent at
these window sizes; larger spans amortize better (2B: 3.4 s single rep).

### Language performance comparison (historical, trial-division engine)

The comparison below dates from the **trial-division** engine; it is kept for
context. The segmented engine shifts TypeScript further up for range work
(the numbers in the tables above are current, reproducible with
`node dist/cli.js <start> <end> max -c`).

| Language | Relative Speed | Notes |
|----------|---------------|-------|
| C (optimized) | 5-10x | Native code, manual optimizations |
| Rust (optimized) | 4-8x | LLVM optimizations, zero-cost abstractions |
| **TypeScript/V8** | **1x (baseline)** | **This package; segmented engine + multithreading** |
| Go | 0.8-1.2x | Good concurrency, GC overhead |
| Java (JIT) | 0.8-1.5x | JIT warmup, GC pauses |
| Python (CPython) | 0.02-0.05x | 20-50x slower (GIL limitation) |
| Ruby | ~0.02x | 30-60x slower |

**Key insight**: While C and Rust remain faster in raw single-threaded
performance, a segmented sieve multithreaded across worker_threads keeps
TypeScript in the top tier for prime-range work, with the memory profile no
GC-language competitor offers at these spans (count-only = constant ~120 MB).

### Why TypeScript/JavaScript?

✅ **V8's world-class JIT compiler** produces highly optimized machine code
✅ **Native multithreading** via worker_threads (no GIL like Python)
✅ **Zero-allocation hot paths** minimize GC pressure
✅ **Odd-only sieve space** - half the candidates ever touched, and composites are crossed out in aggregates by base primes - no candidate is individually tested
✅ **Type safety** catches bugs at compile time
✅ **Full hyperthreading support** - utilizes all logical CPUs

## 📦 Installation

```bash
npm install fast-prime-search
```

## 🎯 Quick Start

### Programmatic API

```typescript
import { searchPrimes, searchPrimesFast, isPrimeNumber } from 'fast-prime-search';

// Search with custom thread count
const result = await searchPrimes({ start: 1, end: 1000000 }, { 
  threads: 16,  // Use all logical threads including hyperthreading
  showProgress: true 
});

console.log(`Found ${result.count} primes`);
console.log(`Speed: ${result.primesPerMinute.toFixed(0)} primes/minute`);

// Use all CPU cores automatically (16 threads on i7)
const fastResult = await searchPrimesFast({ start: 1, end: 10000000 });

// Check single number
const is17Prime = isPrimeNumber(17); // true
```

### CLI Usage

```bash
# Basic search (single thread)
npx fast-prime-search 0 1000000

# Use all cores (16 threads on i7)
npx fast-prime-search 0 1000000 max

# Specify thread count
npx fast-prime-search 0 1000000 16

# Save results to file
npx fast-prime-search 0 1000000 max -f

# Silent mode (no progress bar)
npx fast-prime-search 0 1000000 max -s

# Count-only mode: constant memory at ANY range size (no primes list)
npx fast-prime-search 9000000000 11000000000 max -c
```

## 🧮 Segmented sieve CPU engine

The CPU backend is a **segmented sieve** (per-base-prime cursors, L1-resident
24KB windows, transferable zero-copy results). It replaces the original
trial-division kernel with a ~3x faster, memory-flat engine:

| span, 4 threads (i5-6600K) | wall / rep | RAM |
|---|---|---|
| 1B ([10B, 11B]) | ~1.7 s | list mode ~370 MB |
| 1B, count-only | ~1.7 s | ~120 MB total process |
| 2B ([10B, 12B]), count-only | ~3.5 s | ~123 MB |
| 90B accidental span, count-only | ~40 s | constant |

- **Primes are still fully printable** in list mode (default): CLI `-f`
  writes them to file, the API returns `result.primes`.
- **`countOnly`** keeps memory a small constant at any span (the list path is
  budget-guarded instead: `ListBudgetError` + `listBudgetBytes`).
- **Fingerprint**: XOR-folded sample hash of the found primes; identical for
  the same range across thread counts, scheduling and memory modes - use it
  to verify counts without shipping 700M numbers around.

Scheduler shootout and measurement protocol (pre-assignment vs shared-memory
self-service, measured on two boxes):
[research doc](https://markdown.pikselimaa.fi/v/ZGvXVPDpizfOAoIwA5x34w),
repro scripts in `research/sieve-shootout/`.

## 📚 API Reference

### `searchPrimes(range, options?)`

Search for prime numbers in a range with configurable threading.

**Parameters:**
- `range`: `{ start: number, end: number }` - Search range
- `options`: `PrimeSearchOptions` - Optional configuration
  - `threads`: `number | 'max'` - Thread count (default: 1, 'max' uses all logical CPUs)
  - `showProgress`: `boolean` - Show progress indicator (1 second updates)
  - `onProgress`: `(progress: SearchProgress) => void` - Progress callback
  - `countOnly`: `boolean` - Return counts + fingerprint without materializing
    the primes list; the CPU engine's memory stays a small constant at any
    range size (result.primes will be empty)
  - `listBudgetBytes`: `number` - cap for the materialized list in list mode;
    runs over budget throw `ListBudgetError` before any worker spawns
    (default: 2 GiB)

**Returns:** `Promise<SearchResult>` - includes `fingerprint?: number`
(XOR-folded sample hash of the found primes) in countOnly mode

### `searchPrimesFast(range, options?)`

Convenience method that automatically uses all logical CPU threads (including hyperthreading).

### `isPrimeNumber(n)`

Check if a single number is prime.

**Returns:** `boolean`

### `getPhysicalCores()`

Get the number of logical CPU threads available (includes hyperthreading).

**Returns:** `number`

## 🔧 Architecture

```
┌─────────────────────────────────────┐
│         Main Thread                 │
│  ┌─────────────────────────────┐    │
│  │   Divide range by threads   │    │
│  └─────────────────────────────┘    │
└──────────────┬──────────────────────┘
               │ spawns
       ┌───────┴───────┐
       │               │
   ┌───▼───┐       ┌───▼───┐
   │Worker1│       │WorkerN│
   └───┬───┘       └───┬───┘
       │               │
       └───────┬───────┘
               │ results
       ┌───────▼───────┐
       │ Merge & Sort  │
       └───────────────┘
```

**Why this architecture?**

1. **Single thread spawn**: Workers are created once per search, not dynamically
2. **Range splitting**: Each worker gets an equal chunk of the search space
3. **Parallel processing**: All workers run simultaneously
4. **Hyperthreading support**: Utilizes all logical threads for maximum throughput
5. **Result merging**: Results are flattened and sorted

This approach minimizes thread creation overhead and maximizes CPU utilization, including hyperthreading.

## ⚡ Performance Notes

### Thread Count Optimization

For Intel i7-11800H (8 cores / 16 threads):
- **Small ranges (< 10M)**: 1-4 threads optimal (thread creation overhead)
- **Medium ranges (10M-100M)**: 8-12 threads optimal
- **Large ranges (> 100M)**: **16 threads optimal** (full hyperthreading)

### Progress Meter Overhead

The progress meter updates every 1000ms (1 second) and has minimal impact on performance:

| Operation | Without Progress | With Progress | Overhead |
|-----------|------------------|---------------|----------|
| 1-10M range | 288ms | 300ms | ~4% |

For very short operations (<500ms), consider using silent mode.

### Memory Usage

Memory usage scales linearly with the size of the range:
- Small ranges (1M): ~50-100 MB
- Medium ranges (10M): ~200-400 MB
- Large ranges (100M+): 1-2 GB+

## 🧪 Testing

```bash
# Run tests
npm test

# Run with coverage
npm run test:coverage

# Run benchmarks
npm run benchmark
```

## 🏗️ Development

```bash
# Clone repository
git clone https://github.com/vettis/fast-prime-search.git
cd fast-prime-search

# Install dependencies
npm install

# Build
npm run build

# Watch mode
npm run build:watch

# Lint
npm run lint

# Format
npm run format
```

## 📝 Changelog

See [CHANGELOG.md](CHANGELOG.md) for version history.

## 🤝 Contributing

Contributions welcome! See [CONTRIBUTING.md](CONTRIBUTING.md) for guidelines.

## 🔒 Security

See [SECURITY.md](SECURITY.md) for security policies and reporting.

## 📄 License

MIT License - see [LICENSE](LICENSE) file.

## 🙏 Acknowledgments

- The 6k±1 wheel is a classic (it still powers `isPrimeNumber(n)` and the research oracle); the range engine marks composites via a segmented sieve
- Thanks to the Node.js team for worker_threads implementation
- Inspired by the need for fast prime generation in JavaScript/TypeScript

---

**Made with ❤️ by Ville Vettenranta**

If you find this package useful, please ⭐ star the repository!