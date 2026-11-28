// Fast drop-in for makefun-diff 1.0.0's patch, written from the prose
// specification. It returns exactly the reference patch for every input, but
// produces it with integer line ids, typed-array Myers frontiers, and a
// recorded trace for backtracking, so the search allocates nothing per step.
//
// The output format is the reference's own: a header line
// "makefun-diff/1 old=N new=M hunks=H deleted=D inserted=I", then one hunk
// per group of change runs, each hunk headed by "@ os ol ns nl" and holding
// one line per covered line, prefixed "=" kept, "-" deleted, "+" inserted.
// A line that ends its text with no newline is written with one and followed
// by a line holding only "%".

const FORMAT = 'makefun-diff/1';
const CONTEXT = 3;

// Run kinds in the recovered edit script.
const KEEP = 0;
const DELETE = 1;
const INSERT = 2;

// Split a text into lines: cut after every "\n" (the only separator; a "\r"
// stays part of its line), and a last line with no "\n" is a line too. The
// empty text has no lines; "\n" has one, an empty line.
function tokenize(text) {
  const parts = text.split('\n');
  const lines = [];
  const last = parts.length - 1;
  for (let i = 0; i < last; i++) lines.push(parts[i] + '\n');
  if (parts[last] !== '') lines.push(parts[last]);
  return lines;
}

// Replace the two line arrays by parallel arrays of integer ids, one id per
// distinct line string, the old text interned first. Two lines are equal
// exactly when their ids are equal, so the search compares integers.
function intern(oldLines, newLines) {
  const table = new Map();
  const a = new Int32Array(oldLines.length);
  const b = new Int32Array(newLines.length);
  let next = 0;
  for (let i = 0; i < oldLines.length; i++) {
    const line = oldLines[i];
    let id = table.get(line);
    if (id === undefined) {
      id = next;
      next += 1;
      table.set(line, id);
    }
    a[i] = id;
  }
  for (let i = 0; i < newLines.length; i++) {
    const line = newLines[i];
    let id = table.get(line);
    if (id === undefined) {
      id = next;
      next += 1;
      table.set(line, id);
    }
    b[i] = id;
  }
  return { a, b };
}

// The edit runs of the trimmed middle region, in forward order, as [kind,
// count] pairs. a and b are the interned id arrays, p the prefix length, M
// and N the trimmed lengths. The search is the reference's greedy Myers:
// for d = 0, 1, 2, ... and each diagonal k = x - y from -d to d in steps of
// 2, the furthest point is one old line past the furthest (d-1)-point on
// k - 1 (a deletion) or one new line past the furthest (d-1)-point on k + 1
// (an insertion), whichever lies further into the old text, the deletion
// when both reach the same point; a move past either end is no candidate;
// no diagonal at the edges is pruned; from the chosen point the path
// follows every run of equal lines as far as it goes. The first path to
// reach both ends is the script.
//
// The frontier for each d is kept as a snapshot: the x-after-snake for every
// k, plus one bit per k saying which candidate won. Backtracking walks from
// the winning (d, k) to (0, 0), recovering the snake and the single edit at
// each step.
function middleRuns(a, b, p, M, N) {
  const xs = []; // xs[d] = Int32Array of x-after-snake, indexed by (k + d) / 2
  const cs = []; // cs[d] = Uint8Array of choice bits, 0 deletion, 1 insertion
  // Views of the middle region, so the snake indexes from zero.
  const av = a.subarray(p, p + M);
  const bv = b.subarray(p, p + N);
  // Padded copies: the pad values are distinct from each other and from any
  // real id (>= 0), so the snake's single comparison stops it at either end
  // without separate bounds checks.
  const avp = new Int32Array(M + 1);
  avp.set(av);
  avp[M] = -1;
  const bvp = new Int32Array(N + 1);
  bvp.set(bv);
  bvp[N] = -2;

  // d = 0: the snake from the start.
  let x0 = 0;
  while (avp[x0] === bvp[x0]) x0 += 1;
  xs.push(new Int32Array([x0]));
  cs.push(new Uint8Array([0]));
  if (x0 === M && x0 === N) return [];

  let dStar = -1;
  let kStar = 0;
  for (let d = 1; d <= M + N; d += 1) {
    const vcur = new Int32Array(d + 1);
    const ccur = new Uint8Array(d + 1);
    const vprev = xs[d - 1];
    let found = -1;
    let k = -d;
    for (let j = 0; j <= d; j += 1, k += 2) {
      // Deletion candidate: one old line past the (d-1)-point on k - 1;
      // insertion candidate: one new line past the (d-1)-point on k + 1.
      // An invalid candidate is -1, so one comparison picks the winner:
      // further into the old text wins, the deletion wins a tie.
      let delX = -1;
      if (j > 0) {
        const xp = vprev[j - 1];
        if (xp >= 0 && xp + 1 <= M) delX = xp + 1;
      }
      let insX = -1;
      if (j < d) {
        const xp = vprev[j];
        if (xp >= 0 && xp - k <= N) insX = xp;
      }
      if (delX < 0 && insX < 0) {
        vcur[j] = -1;
        continue;
      }
      let xc;
      let choice;
      if (delX >= insX) {
        xc = delX;
        choice = 0;
      } else {
        xc = insX;
        choice = 1;
      }
      // The snake: every equal line as far as it goes.
      let yc = xc - k;
      while (avp[xc] === bvp[yc]) {
        xc += 1;
        yc += 1;
      }
      vcur[j] = xc;
      ccur[j] = choice;
      if (xc === M && yc === N) {
        found = j;
        break;
      }
    }
    xs.push(vcur);
    cs.push(ccur);
    if (found >= 0) {
      dStar = d;
      kStar = 2 * found - d;
      break;
    }
  }
  if (dStar < 0) throw new Error('diff: the search ended without reaching both ends');

  // Backtrack: from the winning point, each step recovers the snake and the
  // single edit that led to it, then moves to the predecessor diagonal.
  // The snake length in x equals the length in y, so x alone gives it.
  const rev = [];
  let d = dStar;
  let k = kStar;
  let x = M;
  while (d > 0) {
    const j = (k + d) >> 1;
    const choice = cs[d][j];
    const kp = choice === 0 ? k - 1 : k + 1;
    const jp = (kp + d - 1) >> 1;
    const xp = xs[d - 1][jp];
    const xe = choice === 0 ? xp + 1 : xp;
    const snake = x - xe;
    if (snake > 0) rev.push([KEEP, snake]);
    rev.push([choice === 0 ? DELETE : INSERT, 1]);
    x = xp;
    k = kp;
    d -= 1;
  }
  if (x > 0) rev.push([KEEP, x]);

  // Reverse into forward order, merging runs of the same kind.
  const runs = [];
  for (let i = rev.length - 1; i >= 0; i -= 1) {
    const pair = rev[i];
    const last = runs[runs.length - 1];
    if (last !== undefined && last[0] === pair[0]) last[1] += pair[1];
    else runs.push([pair[0], pair[1]]);
  }
  return runs;
}

// One covered line as the patch writes it: the op, the line, and, when the
// line ends its text with no newline, a newline and a line holding only "%".
// The pieces are pushed separately so no string is built per line.
function pushLine(out, op, line) {
  out.push(op);
  out.push(line);
  if (!line.endsWith('\n')) out.push('\n%\n');
}

// make.fun's own patch of input.old into input.new.
export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('diff: the input is { old, new }, two strings');
  }
  const oldLines = tokenize(input.old);
  const newLines = tokenize(input.new);
  const n = oldLines.length;
  const m = newLines.length;
  const { a, b } = intern(oldLines, newLines);

  // The common prefix, then the common suffix of what is left.
  let prefix = 0;
  while (prefix < n && prefix < m && a[prefix] === b[prefix]) prefix += 1;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && a[n - 1 - suffix] === b[m - 1 - suffix]) suffix += 1;
  const M = n - prefix - suffix;
  const N = m - prefix - suffix;

  // The runs, in forward order, merging neighbours of the same kind.
  const runs = [];
  const append = (kind, count) => {
    if (count <= 0) return;
    const last = runs[runs.length - 1];
    if (last !== undefined && last[0] === kind) last[1] += count;
    else runs.push([kind, count]);
  };
  append(KEEP, prefix);
  if (M > 0 || N > 0) {
    const mid = middleRuns(a, b, prefix, M, N);
    for (let i = 0; i < mid.length; i += 1) append(mid[i][0], mid[i][1]);
  }
  append(KEEP, suffix);

  // The change runs: each a stretch of deletions and insertions between two
  // kept lines, at old line o and new line q.
  const changes = [];
  let o = 0;
  let q = 0;
  let deleted = 0;
  let inserted = 0;
  for (let i = 0; i < runs.length; i += 1) {
    const kind = runs[i][0];
    const count = runs[i][1];
    if (kind === KEEP) {
      o += count;
      q += count;
      continue;
    }
    let c = changes[changes.length - 1];
    if (c === undefined || c.o + c.dels !== o || c.q + c.ins !== q) {
      c = { o, q, dels: 0, ins: 0 };
      changes.push(c);
    }
    if (kind === DELETE) {
      c.dels += count;
      o += count;
      deleted += count;
    } else {
      c.ins += count;
      q += count;
      inserted += count;
    }
  }

  // The hunks: change runs at most 2 * CONTEXT kept lines apart share one.
  const hunks = [];
  for (let i = 0; i < changes.length; i += 1) {
    const c = changes[i];
    const h = hunks[hunks.length - 1];
    const prev = h !== undefined ? h[h.length - 1] : undefined;
    if (prev !== undefined && c.o - (prev.o + prev.dels) <= 2 * CONTEXT) h.push(c);
    else hunks.push([c]);
  }

  const out = [`${FORMAT} old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  for (let hi = 0; hi < hunks.length; hi += 1) {
    const h = hunks[hi];
    const first = h[0];
    const last = h[h.length - 1];
    const oldStart = Math.max(0, first.o - CONTEXT);
    const newStart = first.q - (first.o - oldStart);
    const after = Math.min(CONTEXT, n - (last.o + last.dels));
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.q + last.ins + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (let ci = 0; ci < h.length; ci += 1) {
      const c = h[ci];
      while (at < c.o) {
        pushLine(out, '=', oldLines[at]);
        at += 1;
      }
      for (let i = 0; i < c.dels; i += 1) pushLine(out, '-', oldLines[c.o + i]);
      for (let i = 0; i < c.ins; i += 1) pushLine(out, '+', newLines[c.q + i]);
      at = c.o + c.dels;
    }
    while (at < oldEnd) {
      pushLine(out, '=', oldLines[at]);
      at += 1;
    }
  }
  return out.join('');
}
