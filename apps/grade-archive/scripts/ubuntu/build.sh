#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/../.."
arch=$(dpkg --print-architecture)
case "$arch" in amd64|arm64) ;; *) echo "Unsupported processor $arch"; exit 1;; esac
version=$(node -p 'require("./package.json").version')
test "$(backend/target/release/bjut-server --version)" = "BJUT $version"
backend/target/release/bjut-server --verify-ui dist
if grep -aFq "$HOME/" backend/target/release/bjut-server; then echo "Build path found in binary"; exit 1; fi
root=$(mktemp -d)
trap 'rm -rf "$root"' EXIT
out=../../outputs/release
mkdir -p "$out" "$root/DEBIAN" "$root/usr/lib/bjut" "$root/usr/lib/systemd/user"
chmod 755 "$root"
install -m755 backend/target/release/bjut-server "$root/usr/lib/bjut/"
cp -R dist "$root/usr/lib/bjut/dist"
install -d "$root/usr/share/doc/bjut"
cat dist/LICENSE.txt dist/LICENSE.network.txt dist/THIRD-PARTY.txt > "$root/usr/share/doc/bjut/copyright"
cd scripts/ubuntu
cat > "$root/DEBIAN/control" <<EOF
Package: bjut
Version: $version
Architecture: $arch
Maintainer: kerryNie-user <181686151+kerryNie-user@users.noreply.github.com>
Section: education
Priority: optional
Depends: libc6 (>= 2.39), libssl3t64, libwebkit2gtk-4.1-0, ca-certificates, libsecret-tools, iproute2, zenity, xdg-utils, xdg-user-dirs, systemd, dbus-user-session, pkexec, libnotify-bin, libglib2.0-bin
Recommends: network-manager, gnome-keyring
Description: BJUT personal campus dashboard
 Local Rust service and browser interface for grades, schedules and coursework.
EOF
install -m755 postinst prerm "$root/DEBIAN/"
install -m755 sessions "$root/usr/lib/bjut/"
install -Dm755 bjut "$root/usr/bin/bjut"
install -Dm644 bjut.service "$root/usr/lib/systemd/user/bjut.service"
install -Dm644 bjut-http.socket "$root/usr/lib/systemd/system/bjut-http.socket"
install -Dm644 bjut-http.service "$root/usr/lib/systemd/system/bjut-http.service"
install -Dm644 bjut.desktop "$root/usr/share/applications/bjut.desktop"
install -Dm644 bjut.png "$root/usr/share/icons/hicolor/256x256/apps/bjut.png"
cd ../..
target="$out/BJUT-$version-Ubuntu-$arch.deb"
dpkg-deb -Zxz --root-owner-group --build "$root" "$target"
dpkg-deb --info "$target"
(cd "$out" && sha256sum "$(basename "$target")" > "$(basename "$target").sha256")
