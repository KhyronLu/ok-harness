#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
DIST=false
case "${1:-}" in
  --distribution) DIST=true ;;
  "") ;;
  *) echo 'Expected --distribution or no arguments.' >&2; exit 1 ;;
esac
SIGN_IDENTITY=${OKH_SIGN_IDENTITY-}
if [[ -z "${OKH_SIGN_IDENTITY+x}" ]]; then
  SIGN_IDENTITY="-"
  if git rev-parse --git-dir >/dev/null 2>&1; then
    if SIGN_IDENTITY=$(git config --local --get okh.signingIdentity); then
      [[ "$SIGN_IDENTITY" != "-" ]] || { echo 'Expected a configured certificate fingerprint.' >&2; exit 1; }
    else
      [[ $? -eq 1 ]] || exit 1
      SIGN_IDENTITY="-"
    fi
  fi
fi
SIGN_FLAGS=(--force --sign "$SIGN_IDENTITY")
if "$DIST"; then
  node scripts/verify-signer.mjs "$SIGN_IDENTITY" --distribution
  : "${OKH_NOTARY_PROFILE:?Set the name of a notarytool Keychain profile}"
  SIGN_FLAGS+=(--options runtime --timestamp)
  [[ -z "${OKH_SWIFT_FLAGS:-}" ]] || { echo 'Custom Swift flags blocked for distribution.' >&2; exit 1; }
elif [[ "$SIGN_IDENTITY" != "-" ]]; then
  node scripts/verify-signer.mjs "$SIGN_IDENTITY"
elif [[ "$(git config --local --bool --get okh.requireSigning 2>/dev/null || true)" == true ]]; then
  echo 'This checkout requires a verified signing certificate.' >&2
  exit 1
fi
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
mkdir -p "$APP/Contents/Library/LaunchAgents"
cp mac/LoginService.plist "$APP/Contents/Library/LaunchAgents/io.github.khyronlu.ok-harness.service.plist"
cp "$(command -v node)" "$RES/node"
cp "$(dirname "$(command -v node)")/../LICENSE" "$RES/Node-LICENSE" || {
  if "$DIST"; then echo 'Missing Node distribution license.' >&2; exit 1; fi
  echo 'Provide your Node license before redistribution.'
}
cp -R dist "$RES/"
for size in 16 32 128 256 512; do
  sips -z "$size" "$size" mac/Icon.png --out "$STAGE/Icon.iconset/icon_${size}x${size}.png" >/dev/null
  sips -z "$((size*2))" "$((size*2))" mac/Icon.png --out "$STAGE/Icon.iconset/icon_${size}x${size}@2x.png" >/dev/null
done
iconutil -c icns "$STAGE/Icon.iconset" -o "$RES/Icon.icns"
node_modules/.bin/esbuild server/main.mjs --platform=node --format=esm --target=node24 --bundle --outfile="$RES/server/main.mjs" --banner:js='import {createRequire} from "node:module";const require=createRequire(import.meta.url);'
min_os=$(/usr/libexec/PlistBuddy -c 'Print LSMinimumSystemVersion' "$APP/Contents/Info.plist")
target="$(uname -m)-apple-macosx$min_os"
swiftc -parse-as-library -O -target "$target" ${OKH_SWIFT_FLAGS:-} mac/OKHarness.swift mac/System.swift mac/PreviewTabs.swift -o "$APP/Contents/MacOS/OKHarness"
for helper in GrokBridge GeminiBridge PhoneBridge ReadPDF; do
  swiftc -O -target "$target" "mac/$helper.swift" -o "$APP/Contents/MacOS/$helper"
  codesign "${SIGN_FLAGS[@]}" "$APP/Contents/MacOS/$helper"
done
for license in node_modules/ws vendor/agent-icons vendor/grok-bot-mcp vendor/agy-powertools node_modules/gpt-tokenizer node_modules/qrcode.react node_modules/web-push node_modules/image-size node_modules/dompurify node_modules/mdast-util-from-markdown; do
  src="$license/LICENSE"
  if [[ ! -f "$src" ]]; then src="$license/license"; fi
  cp "$src" "$RES/$(basename "$license")-LICENSE"
done
if "$DIST"; then
  otool -L "$RES/node" > "$STAGE/dependencies"
  if tail -n +2 "$STAGE/dependencies" | grep -Ev '^[[:space:]]+/(usr/lib/|System/Library/)'; then
    echo 'Use a self-contained Node binary with only macOS system dependencies.' >&2
    exit 1
  fi
  codesign "${SIGN_FLAGS[@]}" --entitlements mac/Node.entitlements "$RES/node"
  codesign --verify --strict "$RES/node"
  "$RES/node" -e "require('node:sqlite'); if (process.versions.node.split('.')[0] !== '24') process.exit(1)"
elif [[ "$SIGN_IDENTITY" != "-" ]]; then
  codesign "${SIGN_FLAGS[@]}" "$RES/node"
fi
codesign "${SIGN_FLAGS[@]}" "$APP"
codesign --verify --deep --strict "$APP"
if "$DIST"; then
  version=$(/usr/libexec/PlistBuddy -c 'Print CFBundleShortVersionString' "$APP/Contents/Info.plist")
  [[ "$version" == "$(node -p 'require("./package.json").version')" && "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]
  name="OK-Harness-$version-$(uname -m).dmg"
  [[ ! -e "build/$name" && ! -e "build/$name.sha256" ]] || { echo 'Release already exists.' >&2; exit 1; }
  mkdir "$STAGE/image"
  mv "$APP" "$STAGE/image/"
  ln -s /Applications "$STAGE/image/Applications"
  dmg="$STAGE/$name"
  hdiutil create -format UDZO -volname "OK Harness" -srcfolder "$STAGE/image" "$dmg"
  codesign "${SIGN_FLAGS[@]}" "$dmg"
  codesign --verify --strict "$dmg"
  xcrun notarytool submit "$dmg" --keychain-profile "$OKH_NOTARY_PROFILE" --wait --output-format json > "$STAGE/report.json"
  if [[ "$(plutil -extract status raw "$STAGE/report.json")" != Accepted ]]; then
    echo 'Notarization failed. Review the submission in notarytool history.' >&2
    exit 1
  fi
  xcrun stapler staple "$dmg"
  xcrun stapler validate "$dmg"
  spctl --assess --type open --context context:primary-signature --verbose=2 "$dmg"
  spctl --assess --type execute --verbose=2 "$STAGE/image/OK Harness.app"
  (cd "$STAGE" && shasum -a 256 "$name" > "$name.sha256")
  mv "$dmg" "$dmg.sha256" build/
  echo "build/$name"
  exit 0
fi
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
