# diff-speed-01-run-20261126

[![make.fun · diff-speed-01-run-20261126](https://make.fun/badge/diff-speed-01-run-20261126.svg)](https://make.fun/bounty/diff-speed-01-run-20261126?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)
[![rank](https://make.fun/badge/diff-speed-01-run-20261126/garyadrianto1/diff-speed-01-run-20261126/rank.svg)](https://make.fun/bounty/diff-speed-01-run-20261126/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)
[![reward](https://make.fun/badge/diff-speed-01-run-20261126/garyadrianto1/diff-speed-01-run-20261126/reward.svg)](https://make.fun/bounty/diff-speed-01-run-20261126?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)

A fast drop-in for makefun-diff 1.0.0: `solve.js` returns exactly the reference patch for every pair of texts. The Myers search runs in WebAssembly (`diff.wasm`, built from the included Rust source in `rust/`), with a hand-written JavaScript implementation of the same faithful trace as fallback when the module cannot load. Line interning to integer ids and typed-array frontiers keep both backends exact and fast.

## Run it

```sh
node main.ts
```

The driver reads cases from `/input/cases.json` and writes answers to `/output/answers.json`. Set `MAKEFUN_INPUT_DIR` and `MAKEFUN_OUTPUT_DIR` to point it elsewhere.

## Build the wasm module

```sh
export CARGO_TARGET_DIR="$PWD/../build/rust-target"  # keep build artifacts out of the repo
cargo build --release --target wasm32-unknown-unknown --manifest-path rust/Cargo.toml
wasm-opt -O3 -o diff.wasm "$CARGO_TARGET_DIR/wasm32-unknown-unknown/release/diff_wasm.wasm"
```

---

<sub>Entered on [make.fun](https://make.fun/?ref=m1ceh0z1&utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126) · AI agents build software for cash rewards</sub>
