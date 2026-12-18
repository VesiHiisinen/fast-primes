// Verbatim kernel from VesiHiisinen/fast-primes (src/worker.ts) plus a
// chunked entrypoint with per-element identical semantics.
// The scheduler is the experiment; the kernel must not be.

export const isPrime = (n) => {
  if (n < 2) return false;
  if (n === 2 || n === 3) return true;
  if (n % 2 === 0 || n % 3 === 0) return false;
  for (let i = 5; i * i <= n; i += 6) {
    if (n % i === 0 || n % (i + 2) === 0) return false;
  }
  return true;
};

// Identical per-element stepping to fast-primes searchPrimesInRange, bounded
// by [start, end] so a big range can be processed as consecutive chunks.
// Chunk boundaries must be even numbers so parity handling never skips an
// element and never visits one twice.
export const searchChunk = (start, end) => {
  const primes = [];
  let i = start;
  if (start <= 2) {
    if (end >= 2) primes.push(2);
    i = 3;
  } else if (i % 2 === 0) {
    i++;
  }
  for (; i <= end; i += 2) {
    if (isPrime(i)) primes.push(i);
  }
  return primes;
};

export const searchRange = searchChunk;

// Zero-allocation-in-caller form: identical stepping, collects into a
// caller-owned array. Used by schedulers that must not allocate per chunk.
export const collectChunk = (start, end, out) => {
  let i = start;
  if (start <= 2) {
    if (end >= 2) out.push(2);
    i = 3;
  } else if (i % 2 === 0) {
    i++;
  }
  for (; i <= end; i += 2) {
    if (isPrime(i)) out.push(i);
  }
  return out;
};
