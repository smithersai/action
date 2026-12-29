"""Check the real model inventory, including the failure reason, in a clean copy."""
from pathlib import Path, PureWindowsPath
from runpy import run_path
from shutil import copyfile, copytree
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch


class ModelPins(unittest.TestCase):
    def test_rejects_runtime_drift(self):
        root = Path(__file__).resolve().parents[1]
        with TemporaryDirectory() as directory:
            checkout = Path(directory)
            (checkout / 'dist').mkdir()
            for name in ['dist/index.js', 'action.yml']:
                copyfile(root / name, checkout / name)
            copytree(root / 'verify/smt', checkout / 'verify/smt')

            def check():
                return subprocess.run([sys.executable, 'verify/smt/run_smt_suite.py', '--check'],
                                      cwd=checkout, text=True, capture_output=True, check=False)

            clean = check()
            self.assertEqual(clean.returncode, 0, clean.stderr)
            with (checkout / 'dist/index.js').open('ab') as action:
                action.write(b'\n// drift\n')
            changed = check()
            self.assertEqual(changed.returncode, 1)
            self.assertEqual(changed.stderr.strip(), 'model pin drift')

    def test_windows_paths_match_the_same_manifest(self):
        # Exercise Windows path formatting while reading the real files on this host.
        root = Path.cwd()

        class WindowsInput(PureWindowsPath):
            def read_bytes(self):
                return (root / self.as_posix()).read_bytes()

            def read_text(self):
                return (root / self.as_posix()).read_text()

        with patch('pathlib.Path', WindowsInput), patch.object(sys, 'argv', ['check', '--check']):
            run_path('verify/smt/run_smt_suite.py')


if __name__ == '__main__':
    unittest.main()
