#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
ndk="${ANDROID_HOME:-$HOME/Android/Sdk}/ndk/28.2.13676358"
export PATH="$ndk/toolchains/llvm/prebuilt/linux-x86_64/bin:$PATH"
export CARGO_TARGET_AARCH64_LINUX_ANDROID_LINKER=aarch64-linux-android29-clang
export CARGO_TARGET_X86_64_LINUX_ANDROID_LINKER=x86_64-linux-android29-clang
for arch in arm64-v8a x86_64; do
    target="${arch/arm64-v8a/aarch64}-linux-android"
    cargo build --manifest-path ../core/Cargo.toml --locked --release --target "$target"
    install -Dm644 "../core/target/$target/release/libleoposta_core.so" "app/build/native/$arch/libleoposta_core.so"
done
