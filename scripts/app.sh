#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
npm run build
# Assemble the bundle from an empty stage, so stale resources and unrelated
# user files can never be carried into a new app.
mkdir -p build
STAGE=$(mktemp -d "build/.okh-stage-XXXXXXXX")
trap 'rm -rf -- "$STAGE"' EXIT
APP="$STAGE/OK Harness.app"
RES="$APP/Contents/Resources"
FINAL="build/OK Harness.app"
mkdir -p "$APP/Contents/MacOS" "$RES/server" "$STAGE/Icon.iconset"
cp mac/Info.plist "$APP/Contents/Info.plist"
cp "$(command -v node)" "$RES/node"
cp "$(dirname "$(command -v node)")/../LICENSE" "$RES/Node-LICENSE" || echo 'Provide your Node license before redistribution.'
cp -R dist "$RES/"
for size in 16 32 128 256 512; do
  sips -z "$size" "$size" mac/Icon.png --out "$STAGE/Icon.iconset/icon_${size}x${size}.png" >/dev/null
  sips -z "$((size*2))" "$((size*2))" mac/Icon.png --out "$STAGE/Icon.iconset/icon_${size}x${size}@2x.png" >/dev/null
done
iconutil -c icns "$STAGE/Icon.iconset" -o "$RES/Icon.icns"
node_modules/.bin/esbuild server/main.mjs --platform=node --format=esm --target=node24 --bundle --outfile="$RES/server/main.mjs" --banner:js='import {createRequire} from "node:module";const require=createRequire(import.meta.url);'
swiftc -parse-as-library -O ${OKH_SWIFT_FLAGS:-} mac/OKHarness.swift mac/PreviewTabs.swift -o "$APP/Contents/MacOS/OKHarness"
swiftc -O mac/GrokBridge.swift -o "$APP/Contents/MacOS/GrokBridge"
codesign --force --sign - "$APP/Contents/MacOS/GrokBridge"
swiftc -O mac/PhoneBridge.swift -o "$APP/Contents/MacOS/PhoneBridge"
codesign --force --sign - "$APP/Contents/MacOS/PhoneBridge"
swiftc -O mac/ReadPDF.swift -o "$APP/Contents/MacOS/ReadPDF"
codesign --force --sign - "$APP/Contents/MacOS/ReadPDF"
for license in vendor/agent-icons vendor/grok-bot-mcp vendor/agy-powertools node_modules/gpt-tokenizer node_modules/qrcode.react node_modules/web-push node_modules/image-size node_modules/dompurify node_modules/mdast-util-from-markdown; do
  src="$license/LICENSE"
  if [[ ! -f "$src" ]]; then src="$license/license"; fi
  cp "$src" "$RES/$(basename "$license")-LICENSE"
done
codesign --force --sign - "$APP"
codesign --verify --deep --strict "$APP"
if [[ -e "$FINAL" ]]; then
  [[ ! -L "$FINAL" && "$(/usr/libexec/PlistBuddy -c 'Print CFBundleIdentifier' "$FINAL/Contents/Info.plist")" == io.github.khyronlu.ok-harness ]] || {
    echo 'Unexpected file at build target, keeping original.' >&2
    exit 1
  }
  mv "$FINAL" "$STAGE/previous.app"
fi
if ! mv "$APP" "$FINAL"; then
  if [[ -d "$STAGE/previous.app" ]]; then mv "$STAGE/previous.app" "$FINAL"; fi
  exit 1
fi
echo "$FINAL"
