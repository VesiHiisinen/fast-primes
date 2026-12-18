/**
 * Represents a numeric range with start and end values
 */
export interface Range {
  start: number;
  end: number;
}

/**
 * Which compute backend to use for prime search.
 *
 * - `'auto'`  : Try GPU first; fall back to CPU if no GPU is available.
 * - `'gpu'`   : Require GPU (WebGPU via dawn.node).  Throws if unavailable.
 * - `'cpu'`   : Always use CPU worker_threads.
 */
export type Backend = 'auto' | 'gpu' | 'cpu';

/**
 * Options for prime number search
 */
export interface PrimeSearchOptions {
  /** Number of threads to use (default: 1, use 'max' for all cores) */
  threads?: number | 'max';
  /** Whether to show progress indicator */
  showProgress?: boolean;
  /** Callback for progress updates */
  onProgress?: (progress: SearchProgress) => void;
  /**
   * Compute backend to use.
   * - `'auto'` (default): GPU if available, CPU otherwise.
   * - `'gpu'`           : Force WebGPU; throws if no GPU is detected.
   * - `'cpu'`           : Always use CPU worker_threads.
   */
  backend?: Backend;
  /**
   * Count-only mode: workers return counts + a fingerprint and never
   * materialize the primes list. Makes the memory footprint a small
   * constant at any range size (result.primes will be empty).
   */
  countOnly?: boolean;
  /**
   * List-mode budget in bytes for the materialized primes list. Runs whose
   * estimated list exceeds this throw ListBudgetError before any worker
   * spawns (default: 2 GiB). Ignored in countOnly mode.
   */
  listBudgetBytes?: number;
}

/**
 * Progress information during prime search
 */
export interface SearchProgress {
  /** Current memory usage in MB */
  memoryUsage: number;
  /** Number of threads being used */
  threads: number;
  /** Current range being searched */
  range: Range;
  /** Progress indicator character */
  indicator: string;
}

/**
 * Result of a prime number search
 */
export interface SearchResult {
  /** Array of found prime numbers (empty in countOnly mode) */
  primes: number[];
  /** Total count of primes found */
  count: number;
  /** Time taken in milliseconds */
  duration: number;
  /** Primes found per minute */
  primesPerMinute: number;
  /** Number of threads used (CPU backend only; 0 for GPU) */
  threads: number;
  /** Which backend was actually used */
  backend?: 'cpu' | 'webgpu' | 'cuda';
  /** GPU device name when backend is 'webgpu' or 'cuda' */
  gpuDevice?: string;
  /** XOR-folded sample fingerprint of the found primes (countOnly mode) */
  fingerprint?: number;
}

/**
 * Worker thread data structure
 */
export interface WorkerData {
  range: Range;
}

/**
 * Data for the segmented-sieve worker (src/sievingWorker.ts)
 */
export interface SievingWorkerData {
  /** Slice start (this worker's static assignment) */
  start: number;
  /** Slice end */
  end: number;
  /** Assignment granularity for research harnesses (unused by the worker itself) */
  segmentWidth: number;
  /** GLOBAL range start - the fingerprint anchor */
  rangeStart: number;
  /** 'list' (default): message = transferred Float64Array of primes */
  /** 'count': message = { count, fingerprint } */
  mode?: 'list' | 'count';
  /** Fingerprint sampling mask (default 8191 -> ~1/8192 of primes sampled) */
  sampleMask?: number;
}

/**
 * CLI arguments structure
 */
export interface CliArgs {
  start: number;
  end: number;
  threads: number | 'max';
  outputFile?: string;
  silent: boolean;
}
