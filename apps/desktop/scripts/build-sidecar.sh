#!/usr/bin/env bash
# 把 daemon(packages/core)打成自包含可执行(Node SEA),作为 Tauri sidecar。
# 因为后端用了 node:sqlite(Node 内置),只能走 SEA;bun/pkg 都不支持。
set -euo pipefail

HERE="$(cd "$(dirname "$0")/.." && pwd)"        # apps/desktop
REPO="$(cd "$HERE/../.." && pwd)"               # 仓库根
CORE_ENTRY="$REPO/packages/core/src/index.ts"
BUILD="$HERE/.sidecar-build"
NODE_BIN="$(command -v node)"
TRIPLE="$(rustc -vV | awk '/host/{print $2}')"
OUT_DIR="$HERE/src-tauri/binaries"
OUT="$OUT_DIR/iwork-daemon-$TRIPLE"

echo "▸ node: $NODE_BIN ($(node -v))  triple: $TRIPLE"
rm -rf "$BUILD" && mkdir -p "$BUILD" "$OUT_DIR"

echo "▸ 1/5 esbuild 打包 → bundle.cjs"
"$REPO/node_modules/.bin/esbuild" "$CORE_ENTRY" \
  --bundle --platform=node --format=cjs --target=node22 \
  --external:bufferutil --external:utf-8-validate \
  --outfile="$BUILD/bundle.cjs" --log-level=warning

echo "▸ 2/5 生成 SEA blob"
cat > "$BUILD/sea-config.json" <<JSON
{ "main": "bundle.cjs", "output": "sea-prep.blob", "disableExperimentalSEAWarning": true }
JSON
( cd "$BUILD" && node --experimental-sea-config sea-config.json )

echo "▸ 3/5 复制 node 二进制并去签名"
cp "$NODE_BIN" "$OUT"
chmod +w "$OUT"
codesign --remove-signature "$OUT" 2>/dev/null || true

echo "▸ 4/5 注入 SEA blob(postject)"
npx --yes postject "$OUT" NODE_SEA_BLOB "$BUILD/sea-prep.blob" \
  --sentinel-fuse NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2 \
  --macho-segment-name NODE_SEA

echo "▸ 5/5 ad-hoc 重新签名"
codesign --sign - "$OUT"

echo "✓ sidecar 完成: $OUT"
ls -lh "$OUT"
