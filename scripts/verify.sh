set -eu
python3 scripts/check-safety-audit.py
python3 scripts/test-safety-audit.py
python3 verify/smt/run_smt_suite.py --check
python3 verify/smt/run_smt_suite.py
(
  tmp=$(mktemp -d)
  trap 'rm -rf "$tmp"' EXIT
  cp -R dist action.yml verify "$tmp/"
  cd "$tmp"
  echo '// drift' >> dist/index.js
  if python3 verify/smt/run_smt_suite.py --check; then exit 1; fi
)
cd verify/lean
lake build
