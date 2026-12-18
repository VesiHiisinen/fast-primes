import { Worker } from 'worker_threads';
import path from 'path';
import os from 'os';
import { fileURLToPath } from 'url';
import {
  estimatePrimeCount,
  ListBudgetError,
  LIST_BUDGET_BYTES_DEFAULT,
} from './segmentedSieve.js';
import type { Range, PrimeSearchOptions, SearchResult, SearchProgress } from './types.js';

export const getPhysicalCores = (): number => {
  // Return total logical CPUs (including hyperthreading) for maximum performance
  // On Intel i7-11800H: 16 threads (8 physical cores × 2 hyperthreads)
  return os.cpus().length;
};

export const calculateThreadRanges = (range: Range, threads: number): Range[] => {
  const threadRange = Math.floor((range.end - range.start) / threads);
  const ranges: Range[] = [];

  for (let i = 0; i < threads; i++) {
    ranges.push({
      start: range.start + i * threadRange,
      end: i === threads - 1 ? range.end : range.start + (i + 1) * threadRange - 1,
    });
  }

  return ranges;
};

const progressChars = ['|', '/', '-', '\\'];

export const searchPrimes = async (
  range: Range,
  options: PrimeSearchOptions = {}
): Promise<SearchResult> => {
  const {
    threads: threadOption = 1,
    showProgress = false,
    onProgress,
    backend = 'auto',
    countOnly = false,
    listBudgetBytes,
  } = options;

  // ------------------------------------------------------------------
  // GPU path
  // ------------------------------------------------------------------
  if (backend === 'gpu' || backend === 'auto') {
    try {
      const { gpuSieve } = await import('./gpu/gpu-sieve.js');
      const gpuResult = await gpuSieve(range);
      return {
        primes: gpuResult.primes,
        count: gpuResult.count,
        duration: gpuResult.duration,
        primesPerMinute: gpuResult.primesPerMinute,
        threads: 0,
        backend: gpuResult.backend,
        gpuDevice: gpuResult.gpuDevice,
      };
    } catch (err) {
      if (backend === 'gpu') {
        // Hard requirement — propagate
        throw err;
      }
      // 'auto': GPU unavailable or failed, fall through to CPU
    }
  }

  // ------------------------------------------------------------------
  // CPU path
  // ------------------------------------------------------------------
  const numPhysicalCores = getPhysicalCores();
  let threads = threadOption === 'max' ? numPhysicalCores : threadOption || 1;
  threads = Math.min(threads, numPhysicalCores);

  // List-mode guard: refuse ranges whose materialized primes list would blow
  // past the budget - before any worker spawns. Count-only mode is exempt.
  if (!countOnly) {
    const estBytes = estimatePrimeCount(range.start, range.end) * 8;
    const budget = listBudgetBytes ?? LIST_BUDGET_BYTES_DEFAULT;
    if (estBytes > budget) {
      throw new ListBudgetError(
        `Estimated primes list ~${(estBytes / 1073741824).toFixed(1)} GiB exceeds the ` +
          `list budget of ${(budget / 1073741824).toFixed(1)} GiB ` +
          `(range ${range.start}..${range.end}). ` +
          `Use { countOnly: true } for constant-memory counting, or raise listBudgetBytes.`
      );
    }
  }

  // Worker path - resolved relative to this module (same dir after tsc)
  const workerPath = path.join(path.dirname(fileURLToPath(import.meta.url)), 'sievingWorker.mjs');
  const threadRanges = calculateThreadRanges(range, threads);

  let loops = 0;
  let intervalId: NodeJS.Timeout | undefined;

  if (showProgress || onProgress) {
    const emitProgress = (): void => {
      loops++;
      const memoryUsage = parseFloat((process.memoryUsage().heapUsed / 1024 / 1024).toFixed(2));
      const progress: SearchProgress = {
        memoryUsage,
        threads,
        range,
        indicator: progressChars[loops % 4],
      };

      if (onProgress) {
        onProgress(progress);
      }

      if (showProgress) {
        process.stdout.write(
          `\rMem usage: ${memoryUsage} MB | Threads: ${threads} | Range: ${range.start} - ${range.end} | Searching primes: ${progress.indicator}`
        );
      }
    };

    // Fire immediately so callers always receive at least one progress event
    emitProgress();
    intervalId = setInterval(emitProgress, 1000);
  }

  const startTime = Date.now();

  interface CountMessage {
    count: number;
    fingerprint: number;
  }

  const workerPromises = threadRanges.map(
    threadRange =>
      new Promise<unknown>((resolve, reject) => {
        const worker = new Worker(workerPath, {
          workerData: {
            start: threadRange.start,
            end: threadRange.end,
            segmentWidth: 262144,
            rangeStart: range.start,
            mode: countOnly ? 'count' : 'list',
          },
        });

        worker.on('message', resolve);

        worker.on('error', reject);

        worker.on('exit', (code: number) => {
          if (code !== 0) {
            reject(new Error(`Worker stopped with exit code ${code}`));
          }
        });
      })
  );

  try {
    const results = await Promise.all(workerPromises);
    const duration = Date.now() - startTime;

    if (intervalId) {
      clearInterval(intervalId);
      if (showProgress) {
        process.stdout.write('\n');
      }
    }

    const isCount = !(results[0] instanceof Float64Array);
    let count: number;
    let primes: number[] = [];
    let fingerprint: number | undefined;

    if (isCount) {
      const msgs = results as CountMessage[];
      count = msgs.reduce((sum, r) => sum + r.count, 0);
      fingerprint = (msgs.reduce((acc, r) => acc ^ r.fingerprint, 0) & 0xffffffff) >>> 0;
    } else {
      let total = 0;
      for (const r of results as Float64Array[]) total += r.length;
      const all = new Float64Array(total);
      let p = 0;
      for (const r of results as Float64Array[]) {
        all.set(r, p);
        p += r.length;
      }
      all.sort();
      count = total;
      primes = Array.from(all);
    }

    const primesPerMinute = (count / (duration / 1000)) * 60;

    return {
      primes,
      count,
      duration,
      primesPerMinute,
      threads,
      backend: 'cpu',
      ...(fingerprint !== undefined ? { fingerprint } : {}),
    };
  } catch (error) {
    if (intervalId) clearInterval(intervalId);
    throw error;
  }
};

export const searchPrimesFast = (
  range: Range,
  options: Omit<PrimeSearchOptions, 'threads'> = {}
): Promise<SearchResult> => {
  return searchPrimes(range, { ...options, threads: 'max' });
};

export const isPrimeNumber = (n: number): boolean => {
  if (n < 2) return false;
  if (n === 2 || n === 3) return true;
  if (n % 2 === 0 || n % 3 === 0) return false;

  for (let i = 5; i * i <= n; i += 6) {
    if (n % i === 0 || n % (i + 2) === 0) return false;
  }
  return true;
};
