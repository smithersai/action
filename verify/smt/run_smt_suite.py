"""Check reviewed runtime and SMT artifacts before querying Z3."""
import argparse
import hashlib
import json
from pathlib import Path
import subprocess

parser = argparse.ArgumentParser()
parser.add_argument('--check', action='store_true', help='validate pins without solving')
args = parser.parse_args()
base = Path('verify/smt')
proofs = [base / 'proofs' / (name + '.smt2') for name in ('dispatch', 'result', 'output')]
paths = [Path('dist/index.js'), Path('action.yml'), *proofs]
pins = {p.as_posix(): hashlib.sha256(p.read_bytes()).hexdigest() for p in paths}
if pins != json.loads((base / 'model_pins.json').read_text()):
    raise SystemExit('model pin drift')
if not args.check:
    for proof in proofs:
        result = subprocess.run(['z3', str(proof)], capture_output=True, text=True, timeout=15)
        if result.returncode or result.stderr or result.stdout.split() != ['sat', 'unsat']:
            raise SystemExit(f'{proof}: {result}')
        print(proof, 'sat witness, unsat counterexample')
