// Serves .json imports as ES modules so Node can load the game's src/ unchanged
// (Vite allows `import x from './file.json'` without an import attribute; Node does not).
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
export async function load(url, context, nextLoad) {
  if (url.endsWith('.json')) {
    const text = await readFile(fileURLToPath(url), 'utf8')
    return { format: 'module', shortCircuit: true, source: `export default ${text}` }
  }
  return nextLoad(url, context)
}
