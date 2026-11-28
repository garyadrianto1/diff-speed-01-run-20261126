// diff-wasm: the WebAssembly search backend for the diff-speed entry.
// It runs the faithful greedy Myers trace of makefun-diff 1.0.0 on the
// middle region of two texts (the caller trims the common prefix and suffix).
// The caller copies the trimmed integer line-id arrays into wasm memory,
// calls search, and reads back the edit runs as i32 pairs [kind, count]:
// kind 0 = keep, 1 = delete (old only), 2 = insert (new only).
//
// The trace reproduces the reference's exact script: the deletion-wins-tie
// rule, no diagonal pruning, no move past either end, snake-following of
// equal lines, and the first path to reach both ends wins. One V array per
// edit count (the x reached on each diagonal k) plus one choice bit per k
// are snapshotted, and the runs are recovered by backtracking from the end.

use std::slice;

#[no_mangle]
pub extern "C" fn alloc_bytes(n: usize) -> *mut u8 {
    let mut v = vec![0u8; n];
    let p = v.as_mut_ptr();
    std::mem::forget(v);
    p
}

#[no_mangle]
pub extern "C" fn free_bytes(ptr: *mut u8, n: usize) {
    if n == 0 || ptr.is_null() {
        return;
    }
    unsafe {
        let _ = Vec::from_raw_parts(ptr, n, n);
    }
}

#[no_mangle]
pub extern "C" fn search(
    a_ptr: *const i32,
    a_len: usize,
    b_ptr: *const i32,
    b_len: usize,
    out_ptr: *mut i32,
) -> usize {
    let a = unsafe { slice::from_raw_parts(a_ptr, a_len) };
    let b = unsafe { slice::from_raw_parts(b_ptr, b_len) };
    let runs = myers(a, b);
    let out = unsafe { slice::from_raw_parts_mut(out_ptr, runs.len() * 2) };
    for (i, (kind, count)) in runs.iter().enumerate() {
        out[2 * i] = *kind as i32;
        out[2 * i + 1] = *count;
    }
    runs.len()
}

// The edit runs of a into b, as [kind, count] pairs in order.
// a and b are the trimmed middle regions (integer line ids).
fn myers(a: &[i32], b: &[i32]) -> Vec<(u8, i32)> {
    let n = a.len() as i32;
    let m = b.len() as i32;
    let a_ptr = a.as_ptr();
    let b_ptr = b.as_ptr();
    if n == 0 && m == 0 {
        return Vec::new();
    }
    // Flat snapshots. For edit count d, its d+1 entries live at offset
    // d*(d+1)/2, index (k+d)/2. snap_v holds the x-after-snake per diagonal;
    // snap_c holds the choice bit (1 = deletion won, 0 = insertion won).
    let mut snap_v: Vec<i32> = Vec::new();
    let mut snap_c: Vec<u8> = Vec::new();

    // d = 0: the common prefix of the middle region (k = 0, y = x).
    let mut x0: i32 = 0;
    unsafe {
        while x0 < n && x0 < m && *a_ptr.add(x0 as usize) == *b_ptr.add(x0 as usize) {
            x0 += 1;
        }
    }
    snap_v.push(x0);
    snap_c.push(0);
    if x0 == n && x0 == m {
        return if x0 > 0 { vec![(0, x0)] } else { Vec::new() };
    }

    let win_d: i32;
    let win_k: i32;
    let mut d: i32 = 0;
    'outer: loop {
        d += 1;
        // Offsets of the previous and current frontiers in the flat snapshots.
        let off_prev = ((d - 1) * d / 2) as usize;
        let off_cur = (d * (d + 1) / 2) as usize;
        let need = off_cur + d as usize + 1;
        // Grow both snapshot vectors so this d's frontier fits, then write
        // it through raw pointers: no bounds checks and no per-step push.
        // set_len leaves the new slots uninitialized; every slot is written
        // below before it is ever read (slots past an early break are never
        // read, since backtracking only follows the winning path).
        if snap_v.len() < need {
            snap_v.reserve(need - snap_v.len());
            snap_c.reserve(need - snap_c.len());
            unsafe {
                snap_v.set_len(need);
                snap_c.set_len(need);
            }
        }
        let base_v = snap_v.as_mut_ptr();
        let base_c = snap_c.as_mut_ptr();
        let mut found: Option<(i32, i32)> = None;
        for i in 0..=(d as usize) {
            let k = -d + 2 * (i as i32);
            // Deletion candidate: one old line past V[d-1][k-1].
            // Valid only when that diagonal exists and its line exists.
            let mut del_x: i32 = -1;
            // Insertion candidate: one new line past V[d-1][k+1]; x unchanged.
            // Valid only when that diagonal exists and its new line exists.
            let mut ins_x: i32 = -1;
            if i > 0 {
                let xp = unsafe { *base_v.add(off_prev + i - 1) };
                if xp >= 0 && xp < n {
                    del_x = xp + 1;
                }
            }
            if i < d as usize {
                let xp = unsafe { *base_v.add(off_prev + i) };
                if xp >= 0 {
                    let y = xp - k;
                    if y <= m {
                        ins_x = xp;
                    }
                }
            }
            // The candidate further into the old text wins; on a tie the
            // deletion wins. -1 means "no candidate".
            let (mut x, is_del) = if del_x >= 0 && (ins_x < 0 || del_x >= ins_x) {
                (del_x, true)
            } else if ins_x >= 0 {
                (ins_x, false)
            } else {
                unsafe {
                    *base_v.add(off_cur + i) = -1;
                    *base_c.add(off_cur + i) = 0;
                }
                continue;
            };
            // Snake: follow equal lines as far as they go.
            let mut y = x - k;
            unsafe {
                while x < n && y < m && *a_ptr.add(x as usize) == *b_ptr.add(y as usize) {
                    x += 1;
                    y += 1;
                }
                *base_v.add(off_cur + i) = x;
                *base_c.add(off_cur + i) = is_del as u8;
            }
            if x == n && y == m {
                found = Some((d, k));
                break;
            }
        }
        if let Some((wd, wk)) = found {
            win_d = wd;
            win_k = wk;
            break 'outer;
        }
    }

    // Backtrack from (win_d, win_k), collecting runs backwards.
    let mut runs: Vec<(u8, i32)> = Vec::new();
    let mut x: i32;
    let mut k = win_k;
    for d in (1..=win_d).rev() {
        let off = (d * (d + 1) / 2) as usize;
        let i = ((k + d) / 2) as usize;
        let is_del = snap_c[off + i] == 1;
        x = snap_v[off + i];
        let off_prev = ((d - 1) * d / 2) as usize;
        if is_del {
            let prev_x = snap_v[off_prev + i - 1];
            let edit_x = prev_x + 1;
            if x > edit_x {
                runs.push((0, x - edit_x));
            }
            runs.push((1, 1));
            k -= 1;
        } else {
            let prev_x = snap_v[off_prev + i];
            let edit_x = prev_x;
            if x > edit_x {
                runs.push((0, x - edit_x));
            }
            runs.push((2, 1));
            k += 1;
        }
    }
    // The d = 0 snake, from the start to the first edit.
    if x0 > 0 {
        runs.push((0, x0));
    }
    runs.reverse();
    // Merge adjacent runs of the same kind and drop empty ones.
    let mut merged: Vec<(u8, i32)> = Vec::new();
    for (kind, count) in runs {
        if count == 0 {
            continue;
        }
        if let Some(last) = merged.last_mut() {
            if last.0 == kind {
                last.1 += count;
                continue;
            }
        }
        merged.push((kind, count));
    }
    merged
}
