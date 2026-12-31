#!/usr/bin/env bash
set -euo pipefail

# Local macOS Developer ID build script for MeiRouteTransparentProxy.systemextension
# (Separate from CI/release builds; uses local macOS signing identity.)

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
SRC_DIR="$ROOT_DIR/src-tauri/macos-transparent-proxy"
OUT_BASE="$ROOT_DIR/src-tauri/target/macos-transparent-proxy"
EXT_BUNDLE="$OUT_BASE/MeiRouteTransparentProxy.systemextension"
APP_BUNDLE="${APP_BUNDLE:-/Applications/MeiRoute.app}"
SIGN_IDENTITY="${SIGN_IDENTITY:-Developer ID Application: Income Mei (8KV7MAV54M)}"
TEAM_ID="${TEAM_ID:-8KV7MAV54M}"

echo "[1/4] Compiling MeiRouteTransparentProxy (Swift)..."
mkdir -p "$EXT_BUNDLE/Contents/MacOS"
swiftc \
  -O \
  -module-name MeiRouteTransparentProxy \
  -framework Foundation \
  -framework Network \
  -framework NetworkExtension \
  "$SRC_DIR/main.swift" \
  "$SRC_DIR/TransparentProxyProvider.swift" \
  -o "$EXT_BUNDLE/Contents/MacOS/MeiRouteTransparentProxy"

echo "[2/4] Preparing Info.plist..."
sed \
  -e "s/\$(TeamIdentifierPrefix)/${TEAM_ID}./g" \
  -e "s/\$(PRODUCT_MODULE_NAME)/MeiRouteTransparentProxy/g" \
  "$SRC_DIR/Info.plist" > "$EXT_BUNDLE/Contents/Info.plist"

if [ -n "${PROVISIONING_PROFILE:-}" ] && [ -f "$PROVISIONING_PROFILE" ]; then
  cp "$PROVISIONING_PROFILE" "$EXT_BUNDLE/Contents/embedded.provisionprofile"
fi

echo "[3/4] Signing system extension with: $SIGN_IDENTITY"
codesign --force --options runtime --timestamp \
  --entitlements "$SRC_DIR/Entitlements.plist" \
  --sign "$SIGN_IDENTITY" \
  "$EXT_BUNDLE"

if [ -d "$APP_BUNDLE" ]; then
  echo "[4/4] Embedding into $APP_BUNDLE/Contents/Library/SystemExtensions/ ..."
  mkdir -p "$APP_BUNDLE/Contents/Library/SystemExtensions"
  rm -rf "$APP_BUNDLE/Contents/Library/SystemExtensions/MeiRouteTransparentProxy.systemextension"
  cp -R "$EXT_BUNDLE" "$APP_BUNDLE/Contents/Library/SystemExtensions/"
  echo "Done! Embedded at: $APP_BUNDLE/Contents/Library/SystemExtensions/MeiRouteTransparentProxy.systemextension"
else
  echo "[4/4] Built signed artifact at: $EXT_BUNDLE (APP_BUNDLE not found at $APP_BUNDLE)"
fi
