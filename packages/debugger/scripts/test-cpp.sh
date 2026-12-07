#!/usr/bin/env bash
# Host tests for the C++ core, link and JS session: plain, ASan + UBSan, TSan, then the symbol checks
# and a compile check of the DebugSession bindings. Each pass also runs the link against the TypeScript
# one over a WebSocket (needs `bun install` at the root).
set -euo pipefail

package="$(cd "$(dirname "$0")/.." && pwd)"
tests="$package/test/cpp"
build="$(mktemp -d "${TMPDIR:-/tmp}/nd-test-cpp.XXXXXX")"
trap 'rm -rf "$build"' EXIT

CC="${CC:-clang}"
CXX="${CXX:-clang++}"
fixtures="$package/test/link-fixtures"
includes=(-I"$package/cpp" -I"$tests")
cflags=(-std=c99 -Wall -Wextra -Werror "${includes[@]}")
cxxflags=(-std=c++20 -Wall -Wextra -Werror "${includes[@]}" -DND_LINK_FIXTURES="\"$fixtures\"")
link=(-pthread)
# The JS session without its JSI half (HybridDebugSession.cpp), which needs Nitro's headers.
session=("$package"/cpp/session/BlobSinkWiring.cpp "$package"/cpp/session/JsSession.cpp)
# What the Swift and Kotlin APIs share.
api=("$package"/cpp/api/NativeApi.cpp)
# Linux exports an executable's symbols to dlsym only on request.
if [[ "$(uname)" == Linux ]]; then link+=(-rdynamic -ldl); fi

echo "== nitro_debug.h as C99"
"$CC" -std=c99 -Wall -Werror -I"$package/cpp" -c "$tests/header_c99.c" -o "$build/header_c99.o"
"$CC" "${cflags[@]}" -pedantic -c "$tests/header_c99.c" -o "$build/header_c99.o"

echo "== link fixtures match packages/link"
(cd "$package" && bun test ./test/link-fixtures/golden.test.ts ./test/link-fixtures/transcripts.test.ts)

run() {
  local name="$1"
  shift
  local out="$build/$name"
  mkdir -p "$out"
  echo "== $name"
  local pids=()
  local source
  for source in "$package"/cpp/core/*.cpp "$package"/cpp/link/*.cpp "${session[@]}" "${api[@]}" \
    "$tests"/*.cpp "$tests"/session/*.cpp "$tests"/link/*.cpp; do
    "$CXX" "${cxxflags[@]}" -g -O1 -DNITRO_DEBUGGER_ENABLED=1 "$@" -c "$source" -o "$out/$(basename "$source" .cpp).o" &
    pids+=($!)
  done
  "$CC" "${cflags[@]}" -g -O1 "$@" -c "$tests/third_party.c" -o "$out/third_party.o"
  local pid
  for pid in "${pids[@]}"; do wait "$pid"; done
  # The bridge is a program of its own: the same core, link and JS session, with its own main.
  local objects=()
  for source in "$package"/cpp/core/*.cpp "$package"/cpp/link/*.cpp "${session[@]}" "${api[@]}"; do
    objects+=("$out/$(basename "$source" .cpp).o")
  done
  "$CXX" "${cxxflags[@]}" -g -O1 -DNITRO_DEBUGGER_ENABLED=1 "$@" "$tests/link/bridge/bridge_main.cpp" \
    "${objects[@]}" "${link[@]}" -o "$out/bridge"
  "$CXX" "$@" "$out"/*.o "${link[@]}" -o "$out/tests"
  "$out/tests"
  (cd "$package" && ND_BRIDGE_BIN="$out/bridge" bun test ./test/link-fixtures/bridge.test.ts)
}

run plain
# AddressSanitizer on macOS does not look for leaks.
if [[ "$(uname)" == Darwin ]]; then
  echo "== leaks"
  leaks --atExit -- "$build/plain/tests" >"$build/leaks.log" 2>&1 || { cat "$build/leaks.log"; exit 1; }
  grep 'leaks for' "$build/leaks.log"
fi
UBSAN_OPTIONS=print_stacktrace=1 run asan-ubsan -fsanitize=address,undefined -fno-sanitize-recover=all
TSAN_OPTIONS=halt_on_error=1 run tsan -fsanitize=thread

echo "== symbols"
# `nm -g` output, defined symbols only, without the Mach-O underscore.
defined() { nm -g "$@" | awk 'NF == 3 && $2 != "U" { sub(/^_/, "", $3); print $3 }'; }

defined "$build/plain/tests" | grep -x nitro_debug_api_v1 >/dev/null || { echo "nitro_debug_api_v1 is not exported"; exit 1; }
echo "nitro_debug_api_v1 is exported"

yyjson="$(defined "$build/plain/nd_yyjson.o")"
[[ -n "$yyjson" ]] || { echo "nd_yyjson.o defines no symbols"; exit 1; }
if grep -v '^nd_' <<<"$yyjson"; then
  echo "unprefixed yyjson symbols: add them to cpp/core/nd_yyjson_prefix.h"
  exit 1
fi
echo "yyjson symbols are prefixed"

echo "== Release: nothing is compiled without DEBUG"
mkdir -p "$build/release" "$build/debug"
for source in "$package"/cpp/core/*.cpp "$package"/cpp/link/*.cpp "${session[@]}" "${api[@]}"; do
  name="$(basename "$source" .cpp)"
  "$CXX" "${cxxflags[@]}" -O1 -DNDEBUG -c "$source" -o "$build/release/$name.o"
done
if [[ -n "$(defined "$build"/release/*.o)" ]]; then
  defined "$build"/release/*.o
  echo "Release objects define symbols"
  exit 1
fi
echo "Release objects define no symbols"
# The Swift API's C functions stay in Release and reach nothing.
native=("$package/native-api/NitroDebuggerNative.cpp" -I"$package/native-api/include")
"$CXX" "${cxxflags[@]}" -O1 -DDEBUG -c "${native[@]}" -o "$build/debug/native.o"
"$CXX" "${cxxflags[@]}" -O1 -DNDEBUG -c "${native[@]}" -o "$build/release/native.o"
if nm -u "$build/release/native.o" | c++filt | grep 'nitrodebugger::'; then
  echo "the Release native API refers to the core"
  exit 1
fi
echo "the Release native API refers to nothing in the core"
# DEBUG alone turns the core on, which is how SwiftPM builds it; DEBUG=0 does not.
for flag in -DDEBUG -DDEBUG=1 -DDEBUG=; do
  "$CXX" "${cxxflags[@]}" "$flag" -c "$package/cpp/core/CApi.cpp" -o "$build/debug/CApi.o"
  defined "$build/debug/CApi.o" | grep -x nitro_debug_api_v1 >/dev/null || { echo "$flag does not enable the core"; exit 1; }
done
echo "DEBUG enables the core"
"$CXX" "${cxxflags[@]}" -DDEBUG=0 -c "$package/cpp/core/CApi.cpp" -o "$build/debug/CApi.o"
[[ -z "$(defined "$build/debug/CApi.o")" ]] || { echo "DEBUG=0 enables the core"; exit 1; }
echo "DEBUG=0 does not"

echo "== DebugSession bindings (compiled against Nitro and JSI, not run)"
# Resolved from this package, so the pinned versions are the ones checked.
nitro="$(cd "$package" && bun -e 'console.log(require.resolve("nitro-core/package.json"))')"
nitro="$(dirname "$nitro")/native/cpp/include"
jsi="$(ls -d "$package"/../../node_modules/.bun/nitro-hermes@*/node_modules/nitro-hermes/hermes/API/jsi | head -n 1)"
generated="$package/nitrogen/generated"
[[ -d "$generated" ]] || { echo "no generated bindings: run \`bunx nitro-ui prepare\` in apps/example"; exit 1; }
bindings=(-I"$generated/shared/c++/include" -isystem "$nitro" -isystem "$jsi")
mkdir -p "$build/glue"
for mode in -DDEBUG -DNDEBUG; do
  for source in "$package/cpp/session/HybridDebugSession.cpp" "$generated"/shared/c++/HybridDebugSessionSpec.cpp \
    "$generated"/apple/c++/HybridDebugSessionSpecClass.cpp "$generated"/android/c++/HybridDebugSessionSpecClass.cpp; do
    "$CXX" "${cxxflags[@]}" "${bindings[@]}" "$mode" -fsyntax-only "$source"
  done
  echo "compiles with $mode"
done
"$CXX" "${cxxflags[@]}" "${bindings[@]}" -DNDEBUG -O1 -c "$package/cpp/session/HybridDebugSession.cpp" -o "$build/glue/release.o"
# The module's own namespace also ends in `nitrodebugger`; only the core's must be gone.
if nm -u "$build/glue/release.o" | c++filt | sed 's/margelo::nitro::app::nitrodebugger::/module::/g' | grep 'nitrodebugger::'; then
  echo "the Release HybridDebugSession refers to the core"
  exit 1
fi
echo "the Release HybridDebugSession refers to nothing in the core"

echo "All checks passed."
