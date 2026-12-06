import hashlib
import json
from pathlib import Path
import re

audit = Path('SAFETY.md').read_text()
tiers = re.findall(r'^- \[(\w+)\]', audit, re.M)
if tiers != 'TEST ARG FV TEST FUZZ FV TEST ARG'.split():
    raise SystemExit('audit inventory drift')
files = [Path('SAFETY.md'), Path('action.yml'), *Path('dist').rglob('*.js')]
actual = {str(p): hashlib.sha256(p.read_bytes()).hexdigest() for p in files}
if actual != json.loads(Path('scripts/audit.json').read_text()):
    raise SystemExit('safety review required')
print(len(tiers), 'audit entries, zero drift')
