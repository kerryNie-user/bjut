#!/bin/bash
set -euo pipefail
trap 'systemctl --user status bjut.service --no-pager || true; systemctl status bjut-http.socket bjut-http.service --no-pager || true' ERR
cd "$(dirname "$0")/../.."
version=$(node -p 'require("./package.json").version')
package=$(realpath ../../outputs/release/BJUT-*-Ubuntu-*.deb)
before=$(cat /etc/hosts)
export XDG_RUNTIME_DIR="/run/user/$(id -u)"
export DBUS_SESSION_BUS_ADDRESS="unix:path=$XDG_RUNTIME_DIR/bus"
sudo loginctl enable-linger "$USER"
sudo systemctl start "user@$(id -u).service"
systemctl --user set-environment GRADE_ARCHIVE_DISABLE_BACKGROUND=1
sudo apt-get install -y --no-install-recommends "$package" gnome-keyring
systemctl --global is-enabled bjut.service
systemctl --user is-enabled bjut.service
systemctl --user is-active bjut.service
systemctl is-active bjut-http.socket
verify_local() {
    /usr/lib/bjut/bjut-server --verify-ui /usr/lib/bjut/dist
    cmp dist/ui.bjut /usr/lib/bjut/dist/ui.bjut
    cmp backend/target/release/bjut-server /usr/lib/bjut/bjut-server
    echo "Installed encrypted UI and native server verified"
    grep -E '^127\.0\.0\.1 bjut\.com' /etc/hosts
    curl --retry 12 --retry-connrefused -fsS --noproxy '*' http://127.0.0.1:4319/api/updates | jq -e ".current == \"$version\""
    curl -fsS --noproxy '*' http://bjut.com/settings | grep -q 'id="root"'
    cmp <(curl -fsS --noproxy '*' http://bjut.com/api/session) <(curl -fsS --noproxy '*' http://127.0.0.1:4319/api/session)
    test -d "$HOME/.local/share/GradeArchive"
    echo "Ubuntu installed service, version, startup and local domain OK"
}
verify_local
dbus-run-session -- bash -eu -c '
    openssl rand -hex 16 | gnome-keyring-daemon --unlock --components=secrets
    cargo test --locked --manifest-path backend/Cargo.toml -- --ignored disposable_vault_roundtrip separate_service_roundtrip --test-threads=1
'
sudo /usr/lib/bjut/bjut-server --apply-domain bjut.test
curl -fsS --noproxy '*' http://bjut.test/api/health | jq -e '.status == "ok"'
sudo /usr/lib/bjut/bjut-server --apply-domain bjut.com
sudo dpkg --install "$package"
verify_local
sudo apt-get remove -y bjut
test "$before" = "$(cat /etc/hosts)"
test ! -e /usr/lib/bjut/bjut-server
test ! -e /etc/systemd/user/default.target.wants/bjut.service
test -d "$HOME/.local/share/GradeArchive"
echo "Removal retained data and restored hosts"
