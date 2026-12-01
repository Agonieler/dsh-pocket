#!/usr/bin/env bash
# Build the arm64 Ubuntu rootfs that ships inside the APK.
#
# The rootfs contains bash/coreutils/git/curl/python3, Node.js 24 and the
# dsh-pocket runtime itself. DSH is deliberately NOT baked in: the app installs
# it from npm on first launch, which is what makes DSH independently updatable.
set -euo pipefail

OUT="${1:-android/app/src/main/assets/rootfs.tar.gz}"
CACHE_DIR="${ROOTFS_CACHE:-rootfs-cache}"
CACHE_FILE="${CACHE_DIR}/rootfs.tar.gz"

UBUNTU_VERSION="${UBUNTU_VERSION:-24.04.5}"
UBUNTU_SHA256="${UBUNTU_SHA256:-a91d5a93010193712d346d761372b7c9db6dfcf093893161c64ca107f05914f2}"
UBUNTU_URL="${UBUNTU_URL:-https://cdimage.ubuntu.com/ubuntu-base/releases/24.04/release/ubuntu-base-${UBUNTU_VERSION}-base-arm64.tar.gz}"
NODE_VERSION="${NODE_VERSION:-24.22.1}"
NODE_SHA256="${NODE_SHA256:-33c37be234ba8bee041961047b19160f4d7d0f164e8e246f78bdd10feff148b3}"
NODE_URL="${NODE_URL:-https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}-linux-arm64.tar.gz}"

if [ -f "$CACHE_FILE" ]; then
  echo "==> Using cached rootfs: $CACHE_FILE"
  mkdir -p "$(dirname "$OUT")"
  cp "$CACHE_FILE" "$OUT"
  ls -lh "$OUT"
  exit 0
fi

if [ "$(id -u)" -eq 0 ]; then
  SUDO=""
else
  SUDO="sudo"
fi

TMP_DIR="$(mktemp -d)"
ROOT="${TMP_DIR}/rootfs"

cleanup() {
  set +e
  $SUDO rm -rf "$TMP_DIR" 2>/dev/null || true
}
trap cleanup EXIT
trap 'echo "ROOTFS FAILED: line $LINENO (exit $?)" >&2' ERR

cat > "$TMP_DIR/apt.sh" <<'EOS'
#!/bin/bash
set -e
export DEBIAN_FRONTEND=noninteractive
export TZ=Asia/Shanghai
apt-get update
apt-get install -y --no-install-recommends \
  ca-certificates curl git python3 ripgrep less procps unzip xz-utils tzdata
apt-get clean
rm -rf /var/lib/apt/lists/*
EOS
chmod +x "$TMP_DIR/apt.sh"

install_packages () {
  local host_arch
  host_arch="$(uname -m)"
  if [ "$host_arch" = "aarch64" ] || [ "$host_arch" = "arm64" ]; then
    echo "==> Native arm64 host: chrooting directly"
    $SUDO cp /etc/resolv.conf "$ROOT/etc/resolv.conf"
    $SUDO cp "$TMP_DIR/apt.sh" "$ROOT/root/apt.sh"
    $SUDO chroot "$ROOT" /bin/bash /root/apt.sh
    $SUDO rm -f "$ROOT/root/apt.sh"
    return
  fi

  if command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1; then
    echo "==> Building packages in an arm64 Docker container"
    docker run --rm --platform linux/arm64 \
      -v "$ROOT":/rootfs \
      -v "$TMP_DIR/apt.sh":/build-apt.sh:ro \
      -v /dev:/rootfs/dev \
      ubuntu:24.04 \
      bash -c 'cp /etc/resolv.conf /rootfs/etc/resolv.conf; cp /build-apt.sh /rootfs/root/apt.sh; chroot /rootfs /bin/bash /root/apt.sh; rm -f /rootfs/root/apt.sh'
    return
  fi

  echo "==> Docker unavailable; falling back to host qemu-user-static"
  if [ ! -x /usr/bin/qemu-aarch64-static ]; then
    $SUDO apt-get update -qq
    $SUDO apt-get install -y -qq qemu-user-static binfmt-support || {
      $SUDO add-apt-repository -y universe || true
      $SUDO apt-get update -qq
      $SUDO apt-get install -y -qq qemu-user-static binfmt-support
    }
  fi
  $SUDO update-binfmts --enable qemu-aarch64 2>/dev/null || true
  $SUDO cp /etc/resolv.conf "$ROOT/etc/resolv.conf"
  $SUDO cp "$TMP_DIR/apt.sh" "$ROOT/root/apt.sh"
  $SUDO chroot "$ROOT" /bin/bash /root/apt.sh
  $SUDO rm -f "$ROOT/root/apt.sh"
}

echo "==> Downloading Ubuntu Base ${UBUNTU_VERSION} (arm64)"
curl -fL --retry 3 --retry-delay 2 -o "$TMP_DIR/ubuntu.tar.gz" "$UBUNTU_URL"
echo "${UBUNTU_SHA256}  ${TMP_DIR}/ubuntu.tar.gz" | sha256sum -c -

mkdir -p "$ROOT"
$SUDO tar -xzf "$TMP_DIR/ubuntu.tar.gz" -C "$ROOT"

echo "==> Installing Ubuntu packages inside the arm64 rootfs"
install_packages

echo "==> Installing Node.js ${NODE_VERSION} (arm64)"
curl -fL --retry 3 --retry-delay 2 -o "$TMP_DIR/node.tar.gz" "$NODE_URL"
echo "${NODE_SHA256}  ${TMP_DIR}/node.tar.gz" | sha256sum -c -
$SUDO mkdir -p "$ROOT/opt"
$SUDO tar -xzf "$TMP_DIR/node.tar.gz" -C "$ROOT/opt"
$SUDO mv "$ROOT/opt/node-v${NODE_VERSION}-linux-arm64" "$ROOT/opt/node"
$SUDO ln -sf /opt/node/bin/node "$ROOT/usr/local/bin/node"
$SUDO ln -sf /opt/node/bin/npm "$ROOT/usr/local/bin/npm"
$SUDO ln -sf /opt/node/bin/npx "$ROOT/usr/local/bin/npx"

echo "==> Copying dsh-pocket into the guest"
$SUDO mkdir -p "$ROOT/root/dsh-pocket"
for item in bin lib scripts package.json README.md LICENSE; do
  if [ -e "$item" ]; then
    $SUDO cp -a "$item" "$ROOT/root/dsh-pocket/"
  fi
done

$SUDO tee "$ROOT/usr/local/bin/dsh-mobile" >/dev/null <<'EOF'
#!/bin/sh
export PATH=/opt/node/bin:$PATH
exec /opt/node/bin/node /root/dsh-pocket/bin/dsh-mobile.mjs "$@"
EOF
$SUDO chmod 755 "$ROOT/usr/local/bin/dsh-mobile"

$SUDO mkdir -p "$ROOT/root/.dsh-pocket" "$ROOT/root/workspace" "$ROOT/mnt/phone"
$SUDO chmod 1777 "$ROOT/tmp"

$SUDO tee "$ROOT/root/.dsh-pocket/config.json" >/dev/null <<'EOF'
{
  "channel": "latest",
  "registry": "https://registry.npmmirror.com",
  "engine": { "host": "127.0.0.1", "port": 3080, "autoPort": true },
  "panel": { "host": "127.0.0.1", "port": 7080 },
  "keepVersions": 2,
  "autoCheck": true,
  "prune": true,
  "minFreeGb": 1.5
}
EOF

$SUDO tee "$ROOT/root/.npmrc" >/dev/null <<'EOF'
registry=https://registry.npmmirror.com
fund=false
audit=false
update-notifier=false
EOF

$SUDO tee "$ROOT/etc/profile.d/dsh.sh" >/dev/null <<'EOF'
export PATH=/opt/node/bin:$PATH
export LANG=C.UTF-8
EOF

$SUDO tee "$ROOT/etc/resolv.conf" >/dev/null <<'EOF'
nameserver 223.5.5.5
nameserver 119.29.29.29
nameserver 8.8.8.8
options timeout:2 attempts:2
EOF

# Build-only artifacts must not leak into the runtime image.
$SUDO rm -f "$ROOT/usr/bin/qemu-aarch64-static" "$ROOT/root/apt.sh"
$SUDO rm -rf "$ROOT/var/cache/apt/archives" "$ROOT/var/lib/apt/lists" "$ROOT/tmp/"*

mkdir -p "$(dirname "$OUT")" "$CACHE_DIR"
$SUDO tar -czf "$OUT" -C "$ROOT" .
$SUDO chown "$(id -u):$(id -g)" "$OUT" 2>/dev/null || true
cp "$OUT" "$CACHE_FILE"

echo "==> Rootfs ready"
ls -lh "$OUT"
