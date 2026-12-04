#!/bin/sh
# Run from any directory after installing the workspace's build tools.
set -eu
root=$(cd "$(dirname "$0")/../../.." && pwd)
esbuild=${ESBUILD:-"$root/node_modules/.bin/esbuild"}
consumer=$(mktemp -d)
trap 'rm -rf "$consumer"' EXIT
cd "$consumer"
extract_package() {
  archive=$1
  target="node_modules/$2"
  mkdir -p "$target"
  tar -xzf "$archive" --strip-components=1 -C "$target"
  shasum -a 256 "$archive"
}
for package in cad cad-model cad-projection physics cad-react; do
  source="$root/packages/barocss-$package"
  version=$(node -p 'require(process.argv[1]).version' "$source/package.json")
  (cd "$source" && pnpm pack --pack-destination "$consumer" > /dev/null)
  extract_package "barocss-$package-$version.tgz" "@barocss/$package"
  if [ "$package" != cad-model ]; then
    rm -rf "node_modules/@barocss/$package/src"
  fi
done
zod=$(node -p 'require.resolve("zod/package.json", { paths: [process.argv[1]] })' "${REPO_DEPS_ROOT:-$root}/packages/barocss-cad-model")
extract_package "$(npm pack --offline --ignore-scripts --silent "$(dirname "$zod")")" zod
react=$(node -p 'require.resolve("react/package.json", { paths: [process.argv[1]] })' "${REPO_DEPS_ROOT:-$root}/packages/barocss-cad-react")
extract_package "$(npm pack --offline --ignore-scripts --silent "$(dirname "$react")")" react
cp "$root/packages/barocss-cad/scripts/packed-capabilities.mjs" check.mjs
"$esbuild" check.mjs --bundle --jsx=automatic --platform=node --format=esm --outfile=consumer.mjs --metafile=inputs.json
node --input-type=module -e '
  import assert from "node:assert/strict";
  import { existsSync, readFileSync } from "node:fs";
  import { join } from "node:path";
  const read = path => JSON.parse(readFileSync(path, "utf8"));
  const packages = ["cad", "cad-model", "cad-projection", "physics", "cad-react"];
  const inputs = Object.keys(read("inputs.json").inputs);
  const roots = packages.map(pkg => "node_modules/@barocss/" + pkg + (pkg === "cad-model" ? "/src/" : "/dist/"));
  roots.push("node_modules/react/", "node_modules/zod/");
  for (const file of inputs) {
    assert.ok(file === "check.mjs" || roots.some(root => file.startsWith(root)), file);
  }
  for (const pkg of packages) {
    const dir = "node_modules/@barocss/" + pkg;
    const manifest = read(join(dir, "package.json"));
    for (const range of Object.values(manifest.dependencies ?? {})) assert.ok(!range.startsWith("workspace:"), pkg);
    for (const [key, value] of Object.entries(manifest.exports)) {
      if (key.includes("*")) continue;
      const targets = typeof value === "string" ? [value] : Object.values(value);
      for (const target of targets) assert.ok(existsSync(join(dir, target)), pkg + " " + key + " " + target);
    }
  }
  const projection = read("node_modules/@barocss/cad-projection/package.json");
  assert.equal(projection.dependencies["@barocss/cad"], read("node_modules/@barocss/cad/package.json").version);
  for (const pkg of ["cad", "cad-projection"]) {
    const { exports } = read("node_modules/@barocss/" + pkg + "/package.json");
    for (const [key, target] of Object.entries(exports)) {
      assert.match(target.import, /^\.\/dist\/.*\.js$/);
      assert.match(target.types, /^\.\/dist\/.*\.d\.ts$/);
      await import("@barocss/" + pkg + (key === "." ? "" : key.slice(1)));
    }
  }
  assert.throws(() => import.meta.resolve("@barocss/cad/src/index.ts"), { code: "ERR_PACKAGE_PATH_NOT_EXPORTED" });
  console.log("Five package manifests checked; Node loaded five CAD and three projection entries from dist; private CAD source refused");
'
node consumer.mjs
cp "$root/packages/barocss-cad/scripts/packed-curve-interval.mjs" .
node packed-curve-interval.mjs
