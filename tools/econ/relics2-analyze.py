import json,glob,sys,itertools
rows=[json.loads(l) for f in glob.glob(sys.argv[1]+'/w*.txt') for l in open(f) if l.startswith('{')]
d={(r['build'],r['set']):r['geo'] for r in rows}
B=['size-warm','hold-cool','speed-warm','mix-warm','red-7','even']
base=d[('even','none')]
sets=[]
for r in rows:
  if r['set'] not in sets: sets.append(r['set'])
def line(s):
  v=[d.get((b,s),0)/base for b in B]; return v
print('set'.ljust(22),' '.join(b[:9].rjust(9) for b in B),' best')
singles=[s for s in sets if '+' not in s]
for s in singles:
  v=line(s); print(s.ljust(22),' '.join(f'{x:9.2f}' for x in v),' ',B[v.index(max(v))])
# pairs: synergy = best(pair) / max(best(a), best(b)) per build
syn=[]
for s in sets:
  if s.count('+')!=1: continue
  a,b=s.split('+')
  for bi in B:
    p=d[(bi,s)]; sa=d[(bi,a)]; sb=d[(bi,b)]; n=d[(bi,'none')]
    # multiplicative expectation: n*(sa/n)*(sb/n)
    exp=sa*sb/n
    syn.append((p/exp,s,bi,p/base))
syn.sort()
print('\nWORST pair synergy (actual/expected):'); [print(f'{x:.2f} {s} {b} -> x{v:.2f}') for x,s,b,v in syn[:12]]
print('\nBEST pair synergy:'); [print(f'{x:.2f} {s} {b} -> x{v:.2f}') for x,s,b,v in syn[-12:]]
top=sorted(((d[k]/base,k) for k in d),reverse=True)[:12]
print('\nTOP absolute:'); [print(f'x{v:.1f} {k}') for v,k in top]
# best build count per pair
from collections import Counter
c=Counter()
for s in sets:
  v=line(s); c[B[v.index(max(v))]]+=1
print('\nbest-build counts over all sets:',dict(c))
