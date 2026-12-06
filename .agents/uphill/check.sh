set -eu
python3 scripts/check-safety-audit.py
echo 'audit dist/index.js pass' >> "$UPHILL_METRICS"
python3 verify/smt/run_smt_suite.py --check
echo 'pins dist/index.js pass' >> "$UPHILL_METRICS"
