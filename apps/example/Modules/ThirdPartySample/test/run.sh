#!/usr/bin/env bash
set -euo pipefail

module="$(cd "$(dirname "$0")/.." && pwd)"
repo="$(cd "$module/../../../.." && pwd)"
debugger="$repo/packages/debugger"
build="$(mktemp -d "${TMPDIR:-/tmp}/tps-test.XXXXXX")"
trap 'rm -rf "$build"' EXIT

CXX="${CXX:-clang++}"
warnings=(-std=c++20 -Wall -Wextra -Werror)
link=(-pthread)
if [[ "$(uname)" == Linux ]]; then link+=(-rdynamic -ldl); fi

echo "== vendored nitro_debug.h"
sed '1,/^ \*\/$/d' "$module/cpp/ThirdPartySample/nitro_debug.h" |
  diff - "$debugger/cpp/NitroDebugger/nitro_debug.h"
echo "matches the original"

run() {
  local name="$1"
  shift
  local out="$build/$name"
  mkdir -p "$out/core"
  echo "== $name"
  local flags=("${warnings[@]}" -g -O1 "$@")
  "$CXX" "${flags[@]}" -I"$module/cpp" -c "$module/cpp/SampleBinding.cpp" -o "$out/binding.o"
  local pids=() source pid
  for source in "$debugger"/cpp/core/*.cpp "$debugger"/cpp/link/*.cpp; do
    "$CXX" "${flags[@]}" -I"$debugger/cpp" -DNITRO_DEBUGGER_ENABLED=1 -c "$source" \
      -o "$out/core/$(basename "$source" .cpp).o" &
    pids+=($!)
  done
  for pid in "${pids[@]}"; do wait "$pid"; done
  local with=("${flags[@]}" -I"$module/cpp" -I"$debugger/cpp" -I"$debugger/test/cpp" -DNITRO_DEBUGGER_ENABLED=1)
  "$CXX" "${with[@]}" "$module/test/present_test.cpp" "$debugger/test/cpp/main.cpp" \
    "$out/binding.o" "$out"/core/*.o "${link[@]}" -o "$out/present"
  "$out/present"
  "$CXX" "${with[@]}" "$module/test/host_device.cpp" "$out/binding.o" "$out"/core/*.o "${link[@]}" -o "$out/host_device"
  "$CXX" "${flags[@]}" -I"$module/cpp" "$module/test/absent_test.cpp" "$out/binding.o" "${link[@]}" -o "$out/absent"
  "$out/absent"
}

run plain
UBSAN_OPTIONS=print_stacktrace=1 run asan-ubsan -fsanitize=address,undefined -fno-sanitize-recover=all
TSAN_OPTIONS=halt_on_error=1 run tsan -fsanitize=thread

echo "== no link-time dependency on the debugger"
if nm -u "$build/plain/binding.o" | grep nitro_debug; then
  echo "the binding refers to a debugger symbol"
  exit 1
fi
echo "the binding refers to no debugger symbol"

echo "== iOS simulator SDK (-fsyntax-only)"
for source in SampleLoaderApple.mm SampleBinding.cpp SampleJni.cpp; do
  xcrun --sdk iphonesimulator clang++ "${warnings[@]}" -target arm64-apple-ios16.0-simulator -fobjc-arc \
    -I"$module/cpp" -fsyntax-only "$module/cpp/$source"
  echo "$source ok"
done

echo "== Android NDK (-fsyntax-only)"
sdk="${ANDROID_HOME:-$HOME/Library/Android/sdk}"
ndk="${ANDROID_NDK_HOME:-$(ls -d "$sdk"/ndk/* | sort -V | tail -n 1)}"
echo "NDK $(basename "$ndk")"
android=("$(ls -d "$ndk"/toolchains/llvm/prebuilt/*/bin | head -n 1)/aarch64-linux-android24-clang++")
for source in SampleJni.cpp SampleBinding.cpp; do
  "${android[@]}" "${warnings[@]}" -I"$module/cpp" -fsyntax-only "$module/cpp/$source"
  echo "$source ok"
done
"${android[@]}" "${warnings[@]}" -I"$module/cpp" -c "$module/cpp/SampleJni.cpp" -o "$build/jni.o"
symbol="$(sed -n 's/.*LINKER:--undefined=\([A-Za-z0-9_]*\).*/\1/p' "$module/android/nitro-ui.cmake")"
nm -g "$build/jni.o" | grep " T $symbol\$" >/dev/null || { echo "nitro-ui.cmake names no function: $symbol"; exit 1; }
echo "nitro-ui.cmake names the JNI function"

echo "== tools/check.ts type check"
(cd "$debugger" && bunx tsc --version && bunx tsc -p "$module/tools" --typeRoots "$debugger/node_modules/@types")
echo "no type errors"

echo "== tools/check.ts against a real hub"
(cd "$module" && TPS_HOST_DEVICE="$build/plain/host_device" bun test ./test/check.test.ts)

echo "All checks passed."
