"""Re-measures saved renders from scripts/eval-identity.mts with the current measuring code.

No new renders (no cost): each run folder already has person.jpg and render-N.jpg. Writes one JSON
line per render, used to calibrate the tolerances in apps/api/src/identity.ts.

  python3 apps/vision/eval/remeasure.py <run folder> <models folder> > measures.jsonl
"""
import glob
import json
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..'))
from stylist_vision import measure as M  # noqa: E402

run, models = sys.argv[1], sys.argv[2]
m = M.Models(models)
for d in sorted(glob.glob(os.path.join(run, '*__*'))):
    person = M.decode(open(os.path.join(d, 'person.jpg'), 'rb').read())
    for r in sorted(glob.glob(os.path.join(d, 'render-*.jpg'))):
        out, rep = M.lock(m, person, M.decode(open(r, 'rb').read()))
        n = os.path.basename(r)[len('render-'):-len('.jpg')]
        open(os.path.join(d, f'relocked-{n}.jpg'), 'wb').write(M.encode(out))
        print(json.dumps({'case': os.path.basename(d), 'render': int(n), 'report': rep}, default=float))
