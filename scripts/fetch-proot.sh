#!/usr/bin/env bash
# Download the pinned, statically-linked PRoot build and place it in jniLibs
# so Android extracts it to nativeLibraryDir with the executable bit set.
set -euo pipefail

OUT_DIR="${1:-android/app/src/main/jniLibs/arm64-v8a}"
VERSION="v26.10.08-a179d3e"
SHA256="d621d71fb68bf07accbada37ffc4208cf4a963eed70916ee68f848cbd9555cc3"
URL="https://github.com/ahmed-alnassif/proot/releases/download/${VERSION}/proot-aarch64.zip"

TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

echo "==> Downloading PRoot ${VERSION}"
curl -fL --retry 3 --retry-delay 2 -o "$TMP_DIR/proot.zip" "$URL"

echo "${SHA256}  ${TMP_DIR}/proot.zip" | sha256sum -c -

unzip -q "$TMP_DIR/proot.zip" -d "$TMP_DIR/out"
mkdir -p "$OUT_DIR"
install -m 755 "$TMP_DIR/out/proot" "$OUT_DIR/libproot.so"
install -m 755 "$TMP_DIR/out/loader" "$OUT_DIR/libprootloader.so"

echo "==> PRoot binaries:"
ls -l "$OUT_DIR/libproot.so" "$OUT_DIR/libprootloader.so"
