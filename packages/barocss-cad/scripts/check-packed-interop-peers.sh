#!/bin/sh
# From a built workspace, run a neutral and a Three-only offline consumer.
set -eu
root=$(cd "$(dirname "$0")/../../.." && pwd)
work=$(mktemp -d)
for package in cad cad-interop; do
  (cd "$root/packages/barocss-$package" && pnpm pack --pack-destination "$work" > /dev/null)
done
three_dir=$(node -e 'const path = require("node:path"); const entry = require.resolve("three", { paths: [process.argv[1]] }); console.log(path.dirname(path.dirname(entry)));' "$root/packages/barocss-cad-interop")
(cd "$work" && npm pack --offline --ignore-scripts --silent "$three_dir" > /dev/null)
shasum -a 256 "$work/"*.tgz

check() (
  mode=$1
  shift
  mkdir "$work/$mode"
  cd "$work/$mode"
  printf '{"name":"packed-interop-check","private":true,"type":"module"}\n' > package.json
  npm install --offline --ignore-scripts --no-audit --no-fund "$work"/barocss-cad-*.tgz "$@"
  cp "$root/packages/barocss-cad/scripts/packed-interop-peers.mjs" .
  node packed-interop-peers.mjs "$mode"
)

check neutral
check three "$work"/three-*.tgz
printf 'Packed consumer evidence: %s\n' "$work"
