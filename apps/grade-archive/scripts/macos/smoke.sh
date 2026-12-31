#!/bin/bash
# Run on a disposable Apple Silicon GitHub runner. Never install into a user's Mac.
set -euo pipefail
[[ "${RUNNER_ENVIRONMENT:-}" == github-hosted && "$RUNNER_OS" == macOS && "$(uname -m)" == arm64 ]]
cd "$(dirname "$0")/../.."
version=$(node -p 'require("./package.json").version')
image="../../outputs/release/BJUT-$version-macOS-arm64.dmg"
work=$(mktemp -d)
mount="$work/volume"
keychain="$work/ci.keychain-db"
original=$(security default-keychain -d user | sed -E 's/^[[:space:]]*"//;s/"$//')
cleanup() {
  if [[ -f "$keychain" ]]; then
    security default-keychain -d user -s "$original"
    security delete-keychain "$keychain"
  fi
  if [[ -d "$mount" ]]; then hdiutil detach -quiet "$mount" || true; fi
  rm -rf "$work"
}
trap cleanup EXIT
hdiutil attach -quiet -nobrowse -readonly -mountpoint "$mount" "$image"
bundle="$mount/安装 BJUT.app"
server="$bundle/Contents/Helpers/bjut-server"
codesign --verify --deep --strict "$bundle"
test "$(lipo -archs "$server")" = arm64
test "$(lipo -archs "$bundle/Contents/MacOS/BJUTInstaller")" = arm64
test "$("$server" --version)" = "BJUT $version"
"$server" --verify-bundle "$bundle/Contents/Resources"
cmp "$mount/LICENSE.txt" dist/LICENSE.txt
test "$(lipo -archs ../../packages/network/bin/keychain-helper)" = arm64
(cd ../../packages/network && node --test test/smoke.test.mjs)

pass=$(openssl rand -hex 24)
security create-keychain -p "$pass" "$keychain"
security default-keychain -d user -s "$keychain"
security unlock-keychain -p "$pass" "$keychain"
unset pass
cargo test --locked --manifest-path backend/Cargo.toml -- --ignored disposable_vault_roundtrip separate_service_roundtrip --test-threads=1
