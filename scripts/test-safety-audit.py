"""Exercise the real audit against an isolated copy of the shipped action."""
from pathlib import Path
from shutil import copyfile
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest


class SafetyReview(unittest.TestCase):
    def test_identifies_changes_without_printing_source(self):
        root = Path(__file__).resolve().parents[1]
        with TemporaryDirectory() as directory:
            checkout = Path(directory)
            for name in ['SAFETY.md', 'action.yml', 'dist/index.js', 'scripts/audit.json']:
                (checkout / name).parent.mkdir(exist_ok=True)
                copyfile(root / name, checkout / name)

            def audit():
                return subprocess.run([sys.executable, str(root / 'scripts/check-safety-audit.py')],
                                      cwd=checkout, text=True, capture_output=True, check=False)

            clean = audit()
            self.assertEqual(clean.returncode, 0, clean.stderr)
            (checkout / 'dist/index.js').rename(checkout / 'dist/moved.js')
            (checkout / 'action.yml').write_text('unreviewed content')
            changed = audit()
            self.assertEqual(changed.returncode, 1)
            self.assertEqual(changed.stderr.strip(),
                             'safety review required for action.yml, dist/index.js, dist/moved.js')


if __name__ == '__main__':
    unittest.main()
