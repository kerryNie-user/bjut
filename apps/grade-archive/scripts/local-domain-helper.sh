#!/bin/sh
set -eu

fail() {
  printf '%s\n' "$1" >&2
  exit 2
}

[ "$#" -eq 2 ] && [ "$1" = "apply" ] || fail "用法：cn.local.grade-archive-domain apply <domain>"
domain=$(printf '%s' "$2" | /usr/bin/tr '[:upper:]' '[:lower:]')
[ "${#domain}" -le 253 ] || fail "本地域名无效"
case "$domain" in
  ''|.*|*.|*..*|*[!a-z0-9.-]*) fail "本地域名无效" ;;
esac
case "$domain" in
  *.*) ;;
  *) fail "本地域名无效" ;;
esac
if printf '%s' "$domain" | /usr/bin/grep -Eq '^[0-9.]+$'; then fail "本地域名无效"; fi

old_ifs=$IFS
IFS=.
set -- $domain
IFS=$old_ifs
for label in "$@"; do
  [ "${#label}" -le 63 ] || fail "本地域名无效"
  case "$label" in
    ''|-*|*-) fail "本地域名无效" ;;
  esac
done

if [ "$(/usr/bin/id -u)" -eq 0 ]; then
  root=""
else
  root=${BJUT_HELPER_TEST_ROOT:-}
  [ -n "$root" ] || fail "该命令必须以 root 运行"
fi

hosts="$root/etc/hosts"
support="$root/Library/Application Support/BJUTApp"
/bin/mkdir -p "$support"
temporary=$(/usr/bin/mktemp "$support/hosts.XXXXXX")
trap '/bin/rm -f "$temporary"' EXIT

/usr/bin/awk '
  $0 == "# BEGIN BJUT APP" { managed = 1; next }
  $0 == "# END BJUT APP" { managed = 0; next }
  !managed { print }
' "$hosts" > "$temporary"
printf '# BEGIN BJUT APP\n127.0.0.1 %s\n# END BJUT APP\n' "$domain" >> "$temporary"

if [ -z "$root" ]; then
  /usr/bin/install -o root -g wheel -m 644 "$temporary" "$hosts"
  printf '%s\n' "$domain" > "$support/domain"
  /usr/sbin/chown root:wheel "$support/domain"
  /bin/chmod 644 "$support/domain"
  /usr/bin/dscacheutil -flushcache
  /usr/bin/killall -HUP mDNSResponder 2>/dev/null || true
else
  /bin/mv "$temporary" "$hosts"
  printf '%s\n' "$domain" > "$support/domain"
fi

/bin/rm -f "$temporary"
trap - EXIT
printf '已应用本地域名：http://%s\n' "$domain"
