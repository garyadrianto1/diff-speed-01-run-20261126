// Driver for the diff-speed entry: reads every case, answers each one with
// run() from solve.js, and writes the answers out, in order.
//
// The input and output directories come from the environment when set, and
// fall back to /input and /output. V8's incremental marking is turned off
// before solve.js is imported, so all of its work runs without it.

import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setFlagsFromString } from 'node:v8';

setFlagsFromString('--no-incremental-marking');

const { run } = (await import(new URL('./solve.js', import.meta.url).href)) as {
  run: (input: unknown) => unknown;
};

const inputDir = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

const cases = JSON.parse(readFileSync(join(inputDir, 'cases.json'), 'utf8')) as Array<{
  id: string;
  input: unknown;
}>;

const answers: unknown[] = [];
for (let i = 0; i < cases.length; i += 1) answers.push(run(cases[i].input));

writeFileSync(join(outputDir, 'answers.json'), JSON.stringify(answers));
