// What one stat is worth: income with +dL on one stat (all colors) vs the base build.
// node --import ./tools/physics-sim/register.mjs tools/econ/statvalue.mjs patient,skilled,planner 12,4,4,6
import { measure } from './measure.mjs'
const aims = (process.argv[2] ?? 'patient,skilled,planner').split(',')
const [N, L, dL, R] = (process.argv[3] ?? '12,4,4,6').split(',').map(Number)
for (const aim of aims) {
  const base = measure(N, L, { aim, rounds: R }).geo
  const row = [`${aim.padEnd(8)} N${N} L${L}: base ${Math.round(base)}`]
  for (const stat of ['duration', 'diameter', 'speed']) row.push(`+${dL} ${stat === 'duration' ? 'hold' : stat === 'diameter' ? 'size' : 'speed'} ×${(measure(N, L, { aim, rounds: R, stat, extra: dL }).geo / base).toFixed(2)}`)
  console.log(row.join('  '))
}
