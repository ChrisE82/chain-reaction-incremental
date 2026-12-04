import json,glob,sys
d={(r['build'],r['set']):r['geo'] for f in glob.glob(sys.argv[1]+'/w*.txt') for l in open(f) if l.startswith('{') for r in [json.loads(l)]}
B=['size-warm','hold-cool','speed-warm','mix-warm','red-7','blue-7','even']
print(' '*9,' '.join(b[:8].rjust(8) for b in B),' min  max')
for s in sorted({k[1] for k in d}-{'none'}):
  v=[d[(b,s)]/d[(b,'none')] for b in B]
  print(s.ljust(9),' '.join(f'{x:8.2f}' for x in v), f'{min(v):5.2f} {max(v):5.2f}', 'ALWAYS' if min(v)>=1.1 else ('dud' if max(v)<1.1 else ''))
