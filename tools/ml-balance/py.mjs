#!/usr/bin/env node
// tools/ml-balance/py.mjs — run a script with the tool's Python venv (tools/ml-balance/.venv), any OS.
//   node tools/ml-balance/py.mjs rl/train_tap.py --hours 4
// Setup once: python -m venv tools/ml-balance/.venv, then install tools/ml-balance/rl/requirements.txt
// (torch from the CUDA index: pip install torch --index-url https://download.pytorch.org/whl/cu130).
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const py = process.platform === 'win32' ? join(here, '.venv', 'Scripts', 'python.exe') : join(here, '.venv', 'bin', 'python')
if (!existsSync(py)) { console.error(`No venv at ${py}. See the setup note at the top of tools/ml-balance/py.mjs.`); process.exit(1) }
const [script, ...rest] = process.argv.slice(2)
const r = spawnSync(py, ['-u', join(here, script), ...rest], { stdio: 'inherit', cwd: join(here, '..', '..') })
process.exit(r.status ?? 1)
