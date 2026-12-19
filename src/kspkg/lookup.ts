/**
 * Which package's record does the game find for a path?
 *
 * The game keeps one vector of file records for every package. Each `AddPackage` appends
 * that package's table and re-sorts the whole vector by hash with MSVC's `std::sort`
 * (an unstable introsort); a lookup is `lower_bound` on the hash, i.e. the first record of
 * the run of equal hashes. So when two packages carry the same path, the winner is decided
 * by where the sort leaves them, which depends on every hash in the vector.
 *
 * This module replays MSVC's `std::sort` (`_Sort_unchecked` with `_ISORT_MAX` 32,
 * median-of-nine `_Guess_median_unchecked`, the fat `_Partition_by_median_guess_unchecked`
 * and insertion sort for small ranges) over that vector. Comparisons look at the hash
 * only, so records are identified by their package. If the sort ever falls back to heap
 * sort, the replay refuses rather than guess.
 */

const ISORT_MAX = 32;

/** Sorting works on ranks (the order of the distinct hashes), which compare far faster than BigInts. */
class Vec {
  constructor(
    readonly hash: Int32Array,
    readonly owner: Int32Array,
  ) {}

  lt(a: number, b: number): boolean {
    return this.hash[a] < this.hash[b];
  }

  swap(a: number, b: number): void {
    const h = this.hash[a];
    this.hash[a] = this.hash[b];
    this.hash[b] = h;
    const o = this.owner[a];
    this.owner[a] = this.owner[b];
    this.owner[b] = o;
  }
}

function med3(v: Vec, first: number, mid: number, last: number): void {
  if (v.lt(mid, first)) v.swap(mid, first);
  if (v.lt(last, mid)) {
    v.swap(last, mid);
    if (v.lt(mid, first)) v.swap(mid, first);
  }
}

/** `last` is inclusive here, as in MSVC. */
function guessMedian(v: Vec, first: number, mid: number, last: number): void {
  const count = last - first;
  if (40 < count) {
    const step = (count + 1) >> 3;
    const twoStep = step << 1;
    med3(v, first, first + step, first + twoStep);
    med3(v, mid - step, mid, mid + step);
    med3(v, last - twoStep, last - step, last);
    med3(v, first + step, mid, last - step);
  } else {
    med3(v, first, mid, last);
  }
}

function partition(v: Vec, first: number, last: number): [number, number] {
  const mid = first + ((last - first) >> 1);
  guessMedian(v, first, mid, last - 1);
  let pFirst = mid;
  let pLast = pFirst + 1;

  while (first < pFirst && !v.lt(pFirst - 1, pFirst) && !v.lt(pFirst, pFirst - 1)) --pFirst;
  while (pLast < last && !v.lt(pLast, pFirst) && !v.lt(pFirst, pLast)) ++pLast;

  let gFirst = pLast;
  let gLast = pFirst;

  for (;;) {
    for (; gFirst < last; ++gFirst) {
      if (v.lt(pFirst, gFirst)) continue;
      if (v.lt(gFirst, pFirst)) break;
      if (pLast !== gFirst) v.swap(pLast, gFirst);
      ++pLast;
    }

    for (; first < gLast; --gLast) {
      if (v.lt(gLast - 1, pFirst)) continue;
      if (v.lt(pFirst, gLast - 1)) break;
      if (--pFirst !== gLast - 1) v.swap(pFirst, gLast - 1);
    }

    if (gLast === first && gFirst === last) return [pFirst, pLast];

    if (gLast === first) {
      // no room at bottom, rotate pivot upward
      if (pLast !== gFirst) v.swap(pFirst, pLast);
      ++pLast;
      v.swap(pFirst, gFirst);
      ++pFirst;
      ++gFirst;
    } else if (gFirst === last) {
      // no room at top, rotate pivot downward
      if (--gLast !== --pFirst) v.swap(gLast, pFirst);
      v.swap(pFirst, --pLast);
    } else {
      v.swap(gFirst, --gLast);
      ++gFirst;
    }
  }
}

function insertionSort(v: Vec, first: number, last: number): void {
  if (first === last) return;
  for (let mid = first + 1; mid !== last; mid++) {
    const h = v.hash[mid];
    const o = v.owner[mid];
    if (h < v.hash[first]) {
      for (let i = mid; i > first; i--) {
        v.hash[i] = v.hash[i - 1];
        v.owner[i] = v.owner[i - 1];
      }
      v.hash[first] = h;
      v.owner[first] = o;
    } else {
      let hole = mid;
      for (let prev = hole - 1; h < v.hash[prev]; hole = prev, prev--) {
        v.hash[hole] = v.hash[prev];
        v.owner[hole] = v.owner[prev];
      }
      v.hash[hole] = h;
      v.owner[hole] = o;
    }
  }
}

export class HeapSortFallback extends Error {
  constructor() {
    super("the replayed sort fell back to heap sort, which this replay does not model");
  }
}

function sortRange(v: Vec, first: number, last: number, ideal: number): void {
  for (;;) {
    if (last - first <= ISORT_MAX) {
      insertionSort(v, first, last);
      return;
    }
    if (ideal <= 0) throw new HeapSortFallback();
    const [midFirst, midLast] = partition(v, first, last);
    ideal = (ideal >> 1) + (ideal >> 2);
    if (midFirst - first < last - midLast) {
      sortRange(v, first, midFirst, ideal);
      first = midLast;
    } else {
      sortRange(v, midLast, last, ideal);
      last = midFirst;
    }
  }
}

/** MSVC `std::sort` over ranks, carrying `owner` along. Exported for tests. */
export function msvcSort(rank: Int32Array, owner: Int32Array): void {
  sortRange(new Vec(rank, owner), 0, rank.length, rank.length);
}

/** Distinct hashes of every package, ascending: index = rank. */
function distinct(packages: BigUint64Array[]): BigUint64Array {
  const all = new BigUint64Array(packages.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of packages) {
    all.set(p, at);
    at += p.length;
  }
  all.sort();
  let size = 0;
  for (let i = 0; i < all.length; i++) if (i === 0 || all[i] !== all[size - 1]) all[size++] = all[i];
  return all.subarray(0, size);
}

function rankOf(sorted: BigUint64Array, hash: bigint): number {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const m = (lo + hi) >>> 1;
    if (sorted[m] < hash) lo = m + 1;
    else hi = m;
  }
  return lo;
}

/** Ranks of one package: a merge walk when its table is sorted (they always are), else a search. */
function ranks(sorted: BigUint64Array, pkg: BigUint64Array): Int32Array {
  const out = new Int32Array(pkg.length);
  let isSorted = true;
  for (let i = 1; i < pkg.length && isSorted; i++) isSorted = pkg[i - 1] <= pkg[i];
  if (!isSorted) {
    for (let i = 0; i < pkg.length; i++) out[i] = rankOf(sorted, pkg[i]);
    return out;
  }
  let j = 0;
  for (let i = 0; i < pkg.length; i++) {
    while (sorted[j] < pkg[i]) j++;
    out[i] = j;
  }
  return out;
}

/**
 * Add packages in order (index 0 is content.kspkg) the way the game does, then report,
 * for each hash asked about, the index of the package whose record a lookup returns.
 */
export function resolve(packages: BigUint64Array[], targets: bigint[]): Map<bigint, number> {
  const sorted = distinct(packages);
  const total = packages.reduce((n, p) => n + p.length, 0);
  const rank = new Int32Array(total);
  const owner = new Int32Array(total);
  let size = 0;
  packages.forEach((pkg, index) => {
    rank.set(ranks(sorted, pkg), size);
    owner.fill(index, size, size + pkg.length);
    size += pkg.length;
    // With no equal hashes any correct sort gives the same order: skip the replay when the
    // vector is already strictly ascending (content.kspkg on its own always is).
    let ascending = true;
    for (let i = 1; i < size && ascending; i++) ascending = rank[i - 1] < rank[i];
    if (!ascending) msvcSort(rank.subarray(0, size), owner.subarray(0, size));
  });

  const result = new Map<bigint, number>();
  for (const target of targets) {
    const want = rankOf(sorted, target);
    if (want >= sorted.length || sorted[want] !== target) {
      result.set(target, -1);
      continue;
    }
    let lo = 0;
    let hi = size;
    while (lo < hi) {
      const m = (lo + hi) >>> 1;
      if (rank[m] < want) lo = m + 1;
      else hi = m;
    }
    result.set(target, rank[lo] === want ? owner[lo] : -1);
  }
  return result;
}
