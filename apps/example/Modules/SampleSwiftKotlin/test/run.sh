#!/usr/bin/env bash
# SampleSwiftKotlin's host checks; no app build, simulator or emulator. Needs `bun install` at the
# repository root and, for Kotlin, a JDK and the Kotlin compiler a Gradle build has downloaded.
#   - the sample's Swift domain on nitro-ui-debugger's Swift API, and its Kotlin domain on the Kotlin API
#     (through the real JNI), each on the real core, checked by check.ts through a real hub
#   - both in a Release build, where every call does nothing
#   - the JNI file against the Android NDK, and the names nitro-ui.cmake keeps
set -euo pipefail

module="$(cd "$(dirname "$0")/.." && pwd)"
repo="$(cd "$module/../../../.." && pwd)"
debugger="$repo/packages/debugger"
host="$module/test/host"
build="$(mktemp -d "${TMPDIR:-/tmp}/ssk-test.XXXXXX")"
trap 'rm -rf "$build"' EXIT

CXX="${CXX:-clang++}"
warnings=(-std=c++20 -Wall -Wextra -Werror)
includes=(-I"$debugger/cpp" -I"$debugger/native-api/include" -I"$host")
sources=("$debugger"/cpp/core/*.cpp "$debugger"/cpp/link/*.cpp "$debugger"/cpp/session/BlobSinkWiring.cpp
  "$debugger"/cpp/api/NativeApi.cpp "$debugger/native-api/NitroDebuggerNative.cpp" "$host/host_device.cpp")

# compile <directory> <flags...>: every source, in parallel.
compile() {
  local out="$1" source pid pids=()
  shift
  mkdir -p "$out"
  for source in "${sources[@]}"; do
    "$CXX" "${warnings[@]}" "${includes[@]}" "$@" -c "$source" -o "$out/$(basename "$source" .cpp).o" &
    pids+=($!)
  done
  for pid in "${pids[@]}"; do wait "$pid"; done
}

# swift_device <directory> <flags...>: the debugger's Swift API as a module of its own, then the sample.
swift_device() {
  local out="$1"
  shift
  mkdir -p "$out/modules"
  cat >"$out/modules/module.modulemap" <<MAP
module NitroDebuggerNative { header "$debugger/native-api/include/NitroDebuggerNative.h" export * }
module HostDevice { header "$host/host_device.h" export * }
MAP
  local flags=(-swift-version 5 -cxx-interoperability-mode=default -enable-upcoming-feature InternalImportsByDefault
    -warnings-as-errors -I "$out/modules" "$@")
  swiftc "${flags[@]}" -module-name NitroDebugger -parse-as-library -emit-module \
    -emit-module-path "$out/modules/NitroDebugger.swiftmodule" -emit-object -wmo "$debugger/ios/NitroDebug.swift" \
    -o "$out/modules/NitroDebugger.o"
  swiftc "${flags[@]}" -module-name SampleHost -import-objc-header "$host/host_device.h" -wmo \
    "$module/ios/SampleDomain.swift" "$host/main.swift" "$out/modules/NitroDebugger.o" "$out"/*.o -lc++ -o "$out/device"
}

echo "== Swift"
compile "$build/swift" -DNITRO_DEBUGGER_ENABLED=1
swift_device "$build/swift" -DDEBUG
echo "the sample compiles against the NitroDebugger module"

echo "== Swift, Release"
mkdir -p "$build/swift-release"
"$CXX" "${warnings[@]}" "${includes[@]}" -DNDEBUG -c "$debugger/native-api/NitroDebuggerNative.cpp" \
  -o "$build/swift-release/NitroDebuggerNative.o"
# Nothing of the core is linked: Release has none.
echo 'extern "C" void host_device_run(void) {}' >"$build/swift-release/no_device.cpp"
"$CXX" -c "$build/swift-release/no_device.cpp" -o "$build/swift-release/no_device.o"
swift_device "$build/swift-release"
"$build/swift-release/device" --release
export SSK_SWIFT_DEVICE="[\"$build/swift/device\"]"

echo "== Kotlin"
caches="${GRADLE_USER_HOME:-$HOME/.gradle}/caches/modules-2/files-2.1"
# The newest such jar, or nothing.
jar() { { find "$caches/$1" -name "$2-[0-9]*.jar" ! -name '*-sources.jar' 2>/dev/null || true; } | sort -V | tail -n 1; }
compiler="$(jar org.jetbrains.kotlin/kotlin-compiler-embeddable kotlin-compiler-embeddable)"
if [[ -z "$compiler" ]]; then
  echo "SKIPPED: no Kotlin compiler in the Gradle cache. Build an Android app once, then run this again."
else
  version="$(basename "$compiler" .jar)"
  version="${version#kotlin-compiler-embeddable-}"
  stdlib="$(jar "org.jetbrains.kotlin/kotlin-stdlib/$version" kotlin-stdlib)"
  classpath="$compiler:$stdlib"
  classpath+=":$(jar "org.jetbrains.kotlin/kotlin-script-runtime/$version" kotlin-script-runtime)"
  classpath+=":$(jar "org.jetbrains.kotlin/kotlin-daemon-embeddable/$version" kotlin-daemon-embeddable)"
  classpath+=":$(jar org.jetbrains.intellij.deps/trove4j trove4j)"
  classpath+=":$(jar org.jetbrains/annotations annotations)"
  classpath+=":$(jar org.jetbrains.kotlinx/kotlinx-coroutines-core-jvm kotlinx-coroutines-core-jvm)"
  java_home="${JAVA_HOME:-$(/usr/libexec/java_home)}"

  # kotlin_classes <directory> <BuildConfig.DEBUG>
  kotlin_classes() {
    mkdir -p "$1/java"
    cat >"$1/java/BuildConfig.java" <<JAVA
package com.margelo.nitroui.runtime;

public final class BuildConfig {
  public static final boolean DEBUG = $2;
}
JAVA
    "$java_home/bin/javac" -d "$1" "$1/java/BuildConfig.java" "$host/kotlin/Log.java" "$host/kotlin/DoNotStrip.java"
    "$java_home/bin/java" -cp "$classpath" org.jetbrains.kotlin.cli.jvm.K2JVMCompiler -Werror -no-stdlib -no-reflect \
      -jvm-target 17 -classpath "$stdlib:$1" -d "$1" \
      "$debugger/android/src/main/java/com/margelo/nitro/app/nitrodebugger/NitroDebug.kt" \
      "$module/android/src/main/java/com/margelo/nitro/app/sampleswiftkotlin/SampleDomain.kt" \
      "$host/kotlin/Stubs.kt" "$host/kotlin/HostMain.kt"
  }

  kotlin_classes "$build/kotlin" true
  echo "the sample compiles against the Kotlin API"
  jni=(-DNITRO_DEBUGGER_ENABLED=1 -DND_JNI_HOST_TEST -I"$java_home/include" -I"$java_home/include/darwin")
  sources+=("$debugger/cpp/android/NitroDebuggerApiJni.cpp")
  compile "$build/jni" "${jni[@]}" -fPIC
  "$CXX" -shared "$build/jni"/*.o -o "$build/jni/libNitroUIRuntime.dylib"

  echo "== Kotlin, Release"
  kotlin_classes "$build/kotlin-release" false
  "$java_home/bin/java" -cp "$stdlib:$build/kotlin-release" HostMain --release
  export SSK_KOTLIN_DEVICE="[\"$java_home/bin/java\",\"-Xcheck:jni\",\"-Djava.library.path=$build/jni\",\"-cp\",\"$stdlib:$build/kotlin\",\"HostMain\"]"
fi

echo "== Android NDK (-fsyntax-only)"
sdk="${ANDROID_HOME:-$HOME/Library/Android/sdk}"
ndk="${ANDROID_NDK_HOME:-$(ls -d "$sdk"/ndk/* | sort -V | tail -n 1)}"
android="$(ls -d "$ndk"/toolchains/llvm/prebuilt/*/bin | head -n 1)/aarch64-linux-android24-clang++"
for source in cpp/android/NitroDebuggerApiJni.cpp cpp/android/NitroDebuggerJni.cpp cpp/api/NativeApi.cpp; do
  for mode in -DNITRO_DEBUGGER_ENABLED=1 -DNDEBUG; do
    "$android" "${warnings[@]}" -I"$debugger/cpp" "$mode" -fsyntax-only "$debugger/$source"
  done
  echo "$source ok"
done
# Every `external fun` needs its linker line, or Android drops the function.
kotlin="$debugger/android/src/main/java/com/margelo/nitro/app/nitrodebugger/NitroDebug.kt"
declared="$(sed -n 's/.*external fun \(native[A-Za-z]*\)(.*/\1/p' "$kotlin" | sort)"
kept="$(sed -n 's/.*_NitroDebugNative_\(native[A-Za-z]*\).*/\1/p' "$debugger/android/nitro-ui.cmake" | sort)"
defined="$(sed -n 's/^ND_API([a-z]*, \(native[A-Za-z]*\)).*/\1/p' "$debugger/cpp/android/NitroDebuggerApiJni.cpp" | sort)"
[[ -n "$declared" && "$declared" == "$kept" && "$declared" == "$defined" ]] ||
  { echo "NitroDebug.kt, nitro-ui.cmake and the JNI file name different functions"; exit 1; }
echo "nitro-ui.cmake keeps every JNI function"

echo "== tools/check.ts against a real hub"
(cd "$module" && bun test ./test/check.test.ts)

echo "All checks passed."
