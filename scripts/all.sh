set -eu
node -v
node --check dist/index.js
node --test
bash scripts/verify.sh
node scripts/fuzz.js
node scripts/fuzz-controls.js
node bench/run.js
metrics=$(mktemp)
trap 'rm -f "$metrics"' EXIT
UPHILL_METRICS="$metrics" bash .agents/uphill/check.sh
cat "$metrics"
