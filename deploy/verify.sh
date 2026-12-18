#!/bin/bash
set -euo pipefail
archive=${1:?Expected pond archive}
scratch=$(mktemp -d)
function cleanup() {
    if [[ -n "${server_pid:-}" ]]; then
        kill "$server_pid" 2>/dev/null || true
        wait "$server_pid" 2>/dev/null || true
    fi
    rm -rf -- "$scratch"
}
trap cleanup EXIT
[[ $(tar -tzf "$archive" | LC_ALL=C sort) == $'index.html\nserver.mjs' ]]
tar -xzf "$archive" -C "$scratch"
[[ -f "$scratch/index.html" && ! -L "$scratch/index.html" && -f "$scratch/server.mjs" && ! -L "$scratch/server.mjs" ]]
HOST=127.0.0.1 PORT=0 POND_DB=:memory: POND_KILL_HASH='' node "$scratch/server.mjs" > "$scratch/address" &
server_pid=$!
for attempt in {1..80}; do
    if [[ -s "$scratch/address" ]]; then break; fi
    kill -0 "$server_pid"
    sleep 0.1
done
read -r address < "$scratch/address"
[[ "$address" =~ ^http://127\.0\.0\.1:[0-9]+$ ]]
node --input-type=module - "$address" "$scratch/index.html" <<'JS'
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const [address, page] = process.argv.slice(2);
const signal = AbortSignal.timeout(8000);
const homepage = await fetch(address, { signal });
assert.equal(homepage.status, 200);
assert.equal(await homepage.text(), readFileSync(page, 'utf8'));
const stream = await fetch(`${address}/api/pond`, { signal });
assert.equal(stream.status, 200);
assert.match(stream.headers.get('content-type'), /^text\/event-stream/);
const reader = stream.body.pipeThrough(new TextDecoderStream()).getReader();
let first = '';
while (!first.includes('\n\n')) {
  const { value, done } = await reader.read();
  assert.ok(!done, 'Missing initial pond snapshot');
  first += value;
}
await reader.cancel();
const snapshot = JSON.parse(first.match(/^data: (.+)$/m)[1]);
assert.deepEqual(snapshot.fish, []);
console.log('PASS: packaged homepage and SSE snapshot (in-memory database)');
JS
