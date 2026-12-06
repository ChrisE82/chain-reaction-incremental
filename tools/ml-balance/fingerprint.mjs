// tools/ml-balance/fingerprint.mjs — hash of every file that decides the game's rules.
// Results and learned strategies record it; a parity check is valid only for the
// fingerprint it ran on.
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
export const RULE_FILES = [
  'src/main.js', 'src/rules.js', 'src/store.js', 'src/relics.js', 'src/rng.js',
  'src/balance/config.js', 'src/balance/balance.live.json',
  'tools/ml-balance/engine.js',
]

export function economyFingerprint(root = ROOT) {
  const h = createHash('sha256')
  for (const f of RULE_FILES) {
    // normalise line endings so a CRLF checkout hashes the same as LF
    h.update(f + '\0' + readFileSync(join(root, f), 'utf8').replace(/\r\n/g, '\n') + '\0')
  }
  return h.digest('hex').slice(0, 16)
}
