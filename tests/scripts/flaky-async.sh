#!/bin/bash
# T-ASY-02: repeat the async suites while the CPU is busy. Not part of the default run.
#
#   tests/scripts/flaky-async.sh [rounds, default 60] [busy loops, default 8]
set -u
cd "$(dirname "$0")/../.." || exit 1
rounds=${1:-60}
loops=${2:-8}

pids=()
for _ in $(seq 1 "$loops"); do
	node -e 'for (;;);' &
	pids+=($!)
done
trap 'kill "${pids[@]}" 2>/dev/null' EXIT

failures=0
for round in $(seq 1 "$rounds"); do
	if ! output=$(npx vitest run tests/integration/async-chain tests/integration/proxy-multi-client --config tests/scripts/flaky-async.config.ts 2>&1); then
		failures=$((failures + 1))
		echo "round $round failed"
		echo "$output" | tail -60
	fi
done
echo "$rounds rounds, $failures with failures"
[ "$failures" -eq 0 ]
