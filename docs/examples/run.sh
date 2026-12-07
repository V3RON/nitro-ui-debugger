#!/usr/bin/env bash
# Checks everything the docs show; no app build, simulator or emulator. Needs `bun install` at the
# repository root. Other folders are used read-only.
#   - snippets match their files, and relative links resolve
#   - the TypeScript examples: type check with TypeScript 5.9.3, then against a real hub
#   - the C++ example: against a copy of nitro_debug.h, then run on the debugger's core
#   - the sample libraries the library guide quotes, with their own checks (the JS one is checked above)
set -euo pipefail

examples="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$examples/../.." && pwd)"
debugger="$repo/packages/debugger"
build="$(mktemp -d "${TMPDIR:-/tmp}/docs-test.XXXXXX")"
trap 'rm -rf "$build"' EXIT

CXX="${CXX:-clang++}"
flags=(-std=c++20 -Wall -Wextra -Werror)
link=(-pthread)
# Linux exports an executable's symbols to dlsym only on request.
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
# The header as a third party has it: its own copy, and nothing else of the debugger's.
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
