// diff-speed v2: solve.js — a fast drop-in for makefun-diff 1.0.0.
// The Myers search runs in WebAssembly (diff.wasm, built from the included
// Rust source) when the module loads, and falls back to a hand-written
// JavaScript implementation of the same faithful trace when it cannot load.
// Line splitting, interning, prefix/suffix trimming and patch building are
// shared by both backends and follow the reference's semantics exactly.

import { readFileSync } from 'node:fs';

// ------------------------------------------------------------ wasm backend

let wasm = null;
try {
  const bytes = readFileSync(new URL('./diff.wasm', import.meta.url));
  // Synchronous Module + Instance: WebAssembly.instantiateSync does not
  // exist in the Node versions this runs on (22/24), so compile and
  // instantiate the classic synchronous way. Any failure falls back to JS.
  wasm = new WebAssembly.Instance(new WebAssembly.Module(bytes), {}).exports;
} catch {
  wasm = null;
}

// Run the WebAssembly search on the trimmed id arrays. Returns the middle
// region's runs as [kind, count] pairs: kind 0 keep, 1 delete, 2 insert.
function wasmSearch(a, aOff, aLen, b, bOff, bLen) {
  // An empty middle region has no runs; skip the wasm call entirely
  // (allocating a zero-byte input buffer would hand back a dangling
  // pointer that Int32Array refuses as a byte offset).
  if (aLen === 0 && bLen === 0) return [];
  const mem = wasm.memory;
  const total = aLen + bLen;
  const inPtr = wasm.alloc_bytes(total * 4);
  const inView = new Int32Array(mem.buffer, inPtr, total);
  inView.set(a.subarray(aOff, aOff + aLen), 0);
  inView.set(b.subarray(bOff, bOff + bLen), aLen);
  const outCap = (total + 2) * 2;
  const outPtr = wasm.alloc_bytes(outCap * 4);
  const nRuns = wasm.search(inPtr, aLen, inPtr + aLen * 4, bLen, outPtr);
  // The search may have grown the memory, so fetch the buffer fresh.
  const flat = Array.from(new Int32Array(mem.buffer, outPtr, nRuns * 2));
  wasm.free_bytes(outPtr, outCap * 4);
  wasm.free_bytes(inPtr, total * 4);
  const runs = [];
  for (let i = 0; i < flat.length; i += 2) runs.push([flat[i], flat[i + 1]]);
  return runs;
}

// ------------------------------------------------------- javascript fallback

// The same faithful Myers trace, in JavaScript: one V array per edit count
// (the x reached on each diagonal) plus a choice bit per diagonal, with
// snapshots kept for backtracking. Used when the wasm module cannot load.
function jsSearch(a, aOff, aLen, b, bOff, bLen) {
  const n = aLen;
  const m = bLen;
  if (n === 0 && m === 0) return [];
  const snapV = [];
  const snapC = [];
  // d = 0: the common prefix of the middle region (k = 0, y = x).
  let x0 = 0;
  while (x0 < n && x0 < m && a[aOff + x0] === b[bOff + x0]) x0++;
  snapV.push(new Int32Array([x0]));
  snapC.push(new Uint8Array([0]));
  if (x0 === n && x0 === m) return x0 > 0 ? [[0, x0]] : [];
  let winD = -1;
  let winK = 0;
  let done = false;
  for (let d = 1; !done; d++) {
    const vp = snapV[d - 1];
    const vd = new Int32Array(d + 1);
    const cd = new Uint8Array(d + 1);
    vd.fill(-1);
    for (let i = 0; i <= d; i++) {
      const k = -d + 2 * i;
      // Deletion candidate: one old line past V[d-1][k-1].
      let delX = -1;
      // Insertion candidate: one new line past V[d-1][k+1]; x unchanged.
      let insX = -1;
      if (i > 0) {
        const xp = vp[i - 1];
        if (xp >= 0 && xp < n) delX = xp + 1;
      }
      if (i < d) {
        const xp = vp[i];
        if (xp >= 0) {
          const y = xp - k;
          if (y <= m) insX = xp;
        }
      }
      // The candidate further into the old text wins; on a tie the
      // deletion wins. -1 means "no candidate".
      let x;
      let isDel;
      if (delX >= 0 && (insX < 0 || delX >= insX)) {
        x = delX;
        isDel = 1;
      } else if (insX >= 0) {
        x = insX;
        isDel = 0;
      } else {
        continue;
      }
      // Snake: follow equal lines as far as they go.
      let y = x - k;
      while (x < n && y < m && a[aOff + x] === b[bOff + y]) {
        x++;
        y++;
      }
      vd[i] = x;
      cd[i] = isDel;
      if (x === n && y === m) {
        winD = d;
        winK = k;
        done = true;
        break;
      }
    }
    snapV.push(vd);
    snapC.push(cd);
  }
  // Backtrack from (winD, winK), collecting runs backwards.
  const runs = [];
  let x = n;
  let k = winK;
  for (let d = winD; d >= 1; d--) {
    const vd = snapV[d];
    const cd = snapC[d];
    const i = (k + d) >> 1;
    const isDel = cd[i] === 1;
    x = vd[i];
    const vp = snapV[d - 1];
    if (isDel) {
      const prevX = vp[i - 1];
      const editX = prevX + 1;
      if (x > editX) runs.push([0, x - editX]);
      runs.push([1, 1]);
      x = prevX;
      k -= 1;
    } else {
      const prevX = vp[i];
      const editX = prevX;
      if (x > editX) runs.push([0, x - editX]);
      runs.push([2, 1]);
      x = prevX;
      k += 1;
    }
  }
  if (x0 > 0) runs.push([0, x0]);
  runs.reverse();
  const merged = [];
  for (const [kind, count] of runs) {
    if (count === 0) continue;
    const last = merged[merged.length - 1];
    if (last && last[0] === kind) last[1] += count;
    else merged.push([kind, count]);
  }
  return merged;
}

// ------------------------------------------------------------- lines + patch

// Split a text into lines: cut after every newline (the only separator; a
// carriage return is part of its line), and a last line with no newline is
// a line too. The empty text has no lines; a lone newline is one empty line.
function splitLines(text) {
  const parts = text.split('\n');
  const lines = [];
  for (let i = 0; i < parts.length - 1; i++) lines.push(parts[i] + '\n');
  const last = parts[parts.length - 1];
  if (last !== '') lines.push(last);
  return lines;
}

// Map every distinct line to a small integer id, old lines first, then new
// lines reusing ids they already have. Two lines are equal exactly when
// their ids are equal.
function internLines(oldLines, newLines) {
  const map = new Map();
  const a = new Int32Array(oldLines.length);
  const b = new Int32Array(newLines.length);
  let next = 0;
  for (let i = 0; i < oldLines.length; i++) {
    const s = oldLines[i];
    let id = map.get(s);
    if (id === undefined) {
      id = next++;
      map.set(s, id);
    }
    a[i] = id;
  }
  for (let i = 0; i < newLines.length; i++) {
    const s = newLines[i];
    let id = map.get(s);
    if (id === undefined) {
      id = next++;
      map.set(s, id);
    }
    b[i] = id;
  }
  return { a, b };
}

// A line as the patch writes it: its op, the line, and a "%" line of its own
// when the line ends its text with no newline.
function written(op, line) {
  return line.endsWith('\n') ? op + line : op + line + '\n%\n';
}

// Build the patch from the full run list (absolute positions).
// kind 0 = keep, 1 = delete, 2 = insert.
function buildPatch(aLines, bLines, runs) {
  const n = aLines.length;
  const m = bLines.length;
  const changes = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (const [kind, count] of runs) {
    if (kind === 0) {
      o += count;
      p += count;
      continue;
    }
    let c = changes[changes.length - 1];
    if (!c || c.o + c.dels !== o || c.p + c.ins !== p) {
      c = { o, p, dels: 0, ins: 0 };
      changes.push(c);
    }
    if (kind === 1) {
      c.dels += count;
      o += count;
      deleted += count;
    } else {
      c.ins += count;
      p += count;
      inserted += count;
    }
  }
  const hunks = [];
  for (const c of changes) {
    const h = hunks[hunks.length - 1];
    const prev = h && h[h.length - 1];
    if (prev && c.o - (prev.o + prev.dels) <= 6) h.push(c);
    else hunks.push([c]);
  }
  const out = [`makefun-diff/1 old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  for (const h of hunks) {
    const first = h[0];
    const last = h[h.length - 1];
    const oldStart = Math.max(0, first.o - 3);
    const newStart = first.p - (first.o - oldStart);
    const after = Math.min(3, n - (last.o + last.dels));
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (const c of h) {
      for (; at < c.o; at++) out.push(written('=', aLines[at]));
      for (let i = 0; i < c.dels; i++) out.push(written('-', aLines[c.o + i]));
      for (let i = 0; i < c.ins; i++) out.push(written('+', bLines[c.p + i]));
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) out.push(written('=', aLines[at]));
  }
  return out.join('');
}

// ---------------------------------------------------------------------- run

// makefun-diff 1.0.0's answer for one case's input: { old, new }.
export function run(input) {
  const aLines = splitLines(input.old);
  const bLines = splitLines(input.new);
  const { a, b } = internLines(aLines, bLines);
  const n = a.length;
  const m = b.length;
  // The common prefix, then the common suffix of what is left.
  let prefix = 0;
  while (prefix < n && prefix < m && a[prefix] === b[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && a[n - 1 - suffix] === b[m - 1 - suffix]) suffix++;
  const aLen = n - prefix - suffix;
  const bLen = m - prefix - suffix;
  const midRuns = wasm
    ? wasmSearch(a, prefix, aLen, b, prefix, bLen)
    : jsSearch(a, prefix, aLen, b, prefix, bLen);
  const runs = [];
  if (prefix > 0) runs.push([0, prefix]);
  for (const r of midRuns) runs.push(r);
  if (suffix > 0) runs.push([0, suffix]);
  const merged = [];
  for (const [kind, count] of runs) {
    if (count === 0) continue;
    const last = merged[merged.length - 1];
    if (last && last[0] === kind) last[1] += count;
    else merged.push([kind, count]);
  }
  return buildPatch(aLines, bLines, merged);
}
