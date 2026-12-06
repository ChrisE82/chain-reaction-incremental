// node --import ./tools/ml-balance/register.mjs …  (lets Node import src/*.js, which import JSON)
import { register } from 'node:module'
register('./json-hook.mjs', import.meta.url)
