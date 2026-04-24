#!/bin/bash

KEY="c940aa41aedf3fb7650fff742931090bbed6542bb40c1e931cfe125282ba854c"
URL="http://localhost:3000"

run_test() {
  local label=$1
  local payload=$2
  local start=$(date +%s%3N)
  curl -s -X POST "$URL" \
    -H "x-brain-key: $KEY" \
    -H "content-type: application/json" \
    -H "accept: application/json, text/event-stream" \
    -d "$payload" > /dev/null
  local end=$(date +%s%3N)
  echo "$label: $((end - start))ms"
}

CAPTURE='{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"capture_thought","arguments":{"content":"Timing script test: direct HTTP call to measure true server latency."}}}'
SEARCH='{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"search_thoughts","arguments":{"query":"timing server latency"}}}'

echo "--- Warm-up ---"
run_test "warmup" "$CAPTURE"

echo "--- Test runs ---"
for i in 1 2 3; do
  run_test "capture $i" "$CAPTURE"
  run_test "search  $i" "$SEARCH"
done
