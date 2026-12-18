#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
npm run build
APP="build/OK Harness.app"
RES="$APP/Contents/Resources"
mkdir -p "$APP/Contents/MacOS" "$RES/server" build/Icon.iconset
cp mac/Info.plist "$APP/Contents/Info.plist"
cp "$(command -v node)" "$RES/node"
cp "$(dirname "$(command -v node)")/../LICENSE" "$RES/Node-LICENSE" || echo 'Provide your Node license before redistribution.'
cp -R dist "$RES/"
for size in 16 32 128 256 512; do
  sips -z "$size" "$size" mac/Icon.png --out "build/Icon.iconset/icon_${size}x${size}.png" >/dev/null
  sips -z "$((size*2))" "$((size*2))" mac/Icon.png --out "build/Icon.iconset/icon_${size}x${size}@2x.png" >/dev/null
done
iconutil -c icns build/Icon.iconset -o "$RES/Icon.icns"
node_modules/.bin/esbuild server/main.mjs --platform=node --format=esm --target=node24 --bundle --outfile="$RES/server/main.mjs" --banner:js='import {createRequire} from "node:module";const require=createRequire(import.meta.url);'
swiftc -parse-as-library -O ${OKH_SWIFT_FLAGS:-} mac/OKHarness.swift -o "$APP/Contents/MacOS/OKHarness"
codesign --force --sign - "$APP"
codesign --verify --deep --strict "$APP"
echo "$APP"
