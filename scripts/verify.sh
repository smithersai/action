set -eu
python3 scripts/check-safety-audit.py
python3 scripts/test-safety-audit.py
python3 verify/smt/run_smt_suite.py --check
python3 verify/smt/run_smt_suite.py
python3 scripts/test-model-pins.py
cd verify/lean
lake build
