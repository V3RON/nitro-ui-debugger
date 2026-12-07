#!/usr/bin/env bash
set -euo pipefail

examples="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$examples/../.." && pwd)"
debugger="$repo/packages/debugger"
build="$(mktemp -d "${TMPDIR:-/tmp}/docs-test.XXXXXX")"
trap 'rm -rf "$build"' EXIT

CXX="${CXX:-clang++}"
flags=(-std=c++20 -Wall -Wextra -Werror)
link=(-pthread)
if [[ "$(uname)" == Linux ]]; then link+=(-rdynamic -ldl); fi

echo "== snippets and links"
(cd "$repo" && bun "$examples/check-docs.ts")

echo "== TypeScript examples: type check"
tsc="$debugger/node_modules/.bin/tsc"
"$tsc" --version
"$tsc" -p "$examples" --typeRoots "$debugger/node_modules/@types"
echo "no type errors"

echo "== TypeScript examples: against a real hub"
(cd "$repo" && bun test ./docs/examples/test)

echo "== C++ example"
mkdir -p "$build/vendor/AcmeStorage"
cp "$debugger/cpp/NitroDebugger/nitro_debug.h" "$build/vendor/AcmeStorage/"
"$CXX" "${flags[@]}" -I"$build/vendor" -c "$examples/third-party/cpp/AcmeStorageDebugging.cpp" -o "$build/acme.o"
if nm -u "$build/acme.o" | grep nitro_debug; then
  echo "the example refers to a debugger symbol"
  exit 1
fi
echo "compiles against its own copy of the header"
with=("${flags[@]}" -I"$build/vendor" -I"$examples/third-party/cpp" -I"$debugger/cpp" -I"$debugger/test/cpp" -DNITRO_DEBUGGER_ENABLED=1)
objects=()
pids=()
for source in "$debugger"/cpp/core/*.cpp "$debugger"/cpp/link/*.cpp; do
  object="$build/$(basename "$source" .cpp).o"
  "$CXX" "${with[@]}" -c "$source" -o "$object" &
  pids+=($!)
  objects+=("$object")
done
for pid in "${pids[@]}"; do wait "$pid"; done
"$CXX" "${with[@]}" "$examples/third-party/test/acme_test.cpp" "$debugger/test/cpp/main.cpp" "$build/acme.o" \
  "${objects[@]}" "${link[@]}" -o "$build/acme_test"
"$build/acme_test"

echo "== ThirdPartySample"
bash "$repo/apps/example/Modules/ThirdPartySample/test/run.sh"

echo "== SampleSwiftKotlin"
bash "$repo/apps/example/Modules/SampleSwiftKotlin/test/run.sh"

echo "All docs checks passed."
