#!/bin/bash
# Use the public download URL like an installed client. Never run the downloaded program.
set -euo pipefail
case "$1" in
  previous)
    version=0.6.1
    test_name=signed_previous_release_is_offline_only_in_its_own_slot
    ;;
  current)
    version=$(node -p 'require("./apps/grade-archive/package.json").version')
    if [[ "${GITHUB_EVENT_NAME:-}" == release ]]; then test "$GITHUB_REF_NAME" = "v$version"; fi
    test_name=signed_release_matches_local_installer
    ;;
  *) exit 2 ;;
esac
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ && "$SUFFIX" =~ ^[a-zA-Z0-9.-]+$ ]]
dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT
name="BJUT-$version-$SUFFIX"
for file in BJUT-release.json "$name" "$name.sha256"; do
  curl --fail --silent --show-error --location --proto '=https' --retry 3 --retry-all-errors \
    --max-filesize 128000000 --connect-timeout 20 --max-time 120 --output "$dir/$file" \
    "https://github.com/kerryNie-user/bjut/releases/download/v$version/$file"
done
(
  cd "$dir"
  node -e '
    const fs = require("node:fs");
    const name = process.argv[1];
    const sum = require("node:crypto").createHash("sha256").update(fs.readFileSync(name)).digest("hex");
    if (fs.readFileSync(name + ".sha256", "utf8").trim() !== sum + "  " + name) process.exit(1);
  ' "$name"
)
if [[ "$1" == previous ]]; then
  mkdir "$dir/manifests"
  mv "$dir/BJUT-release.json" "$dir/manifests/BJUT-$version.json"
fi
if [[ "${RUNNER_OS:-}" == Windows ]]; then dir_for_rust=$(cygpath -w "$dir"); else dir_for_rust="$dir"; fi
export BJUT_PACKAGE_DIR="$dir_for_rust"
cargo test --locked --manifest-path apps/grade-archive/backend/Cargo.toml "$test_name" -- --ignored | tee "$dir/result"
grep -Fq "::$test_name ... ok" "$dir/result"
