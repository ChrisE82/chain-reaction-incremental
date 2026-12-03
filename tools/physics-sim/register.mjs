// Lets Node import the game's src/ modules unchanged. Vite allows
// `import x from './file.json'` without an import attribute; Node does not,
// so this hook serves .json files as plain ES modules.
import { register } from 'node:module'
register('./json-hook.mjs', import.meta.url)
