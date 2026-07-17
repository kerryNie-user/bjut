# BJUT Network Design

## Objective

Build a macOS command-line tool that signs in to Beijing University of
Technology campus and dormitory networks without opening a browser. One set of
credentials is shared by both environments and stored only in macOS Keychain.

## User Interface

The `bjut-network` command supports:

- `setup`: ask for the account and password through native hidden dialogs and
  store the resulting JSON secret in Keychain.
- `login`: check connectivity, discover the active portal, and authenticate
  only when required.
- `status`: report online, captive, or unavailable state without authenticating.
- `logout`: explicitly sign out through the discovered environment adapter.
- `test`: run non-mutating discovery and report whether credentials exist.
- `install-agent`: install a per-user LaunchAgent that runs `login
  --non-interactive` every 60 seconds.
- `uninstall-agent`: remove that LaunchAgent.

A Finder-launchable `.command` file runs `login`. The first interactive login
invokes `setup` if credentials are absent. Background runs never prompt.

## Credential Storage

A small Swift helper uses Security.framework directly. It reads credential
JSON from standard input and writes a generic-password item with service
`cn.edu.bjut.network` and account `default`. Retrieval writes the secret only
to a private pipe. Passwords are never passed as process arguments, written to
configuration files, or included in logs.

## Discovery

The tool requests standard HTTP connectivity endpoints with redirects
disabled:

- A `204` response means Internet access is already available.
- A redirect or intercepted portal document is classified by host, path, and
  Dr.COM markers.
- `wlgn.bjut.edu.cn` or legacy `/drcom/` markers select the campus adapter.
- `a79.htm` or `/eportal/portal/` markers select the dormitory adapter.

All requests have short timeouts. Errors and retries never include credential
query strings.

## Dormitory Adapter

The adapter fetches the redirected `a79.htm` page and parses the current client
IP, VLAN, MAC placeholder, and ePortal HTTP port. It base64-encodes the client
IP for `page/loadConfig`, then reads `account_suffix`, `login_method`, and the
configured ePortal port from the JSONP response. It obtains `jsVersion` from
the portal JavaScript when available.

Login is a JSONP GET to `/eportal/portal/login` using runtime-discovered
values. The entered account receives the configured suffix only when it is
not already present. A response with `result=1` or `result="ok"` is success.

## Campus Adapter

The campus adapter targets the discovered legacy portal origin, defaulting to
`http://wlgn.bjut.edu.cn`. It uses `/drcom/chkstatus`, `/drcom/login`, and
`/drcom/logout`. Login sends the raw account without the dormitory suffix and
the legacy fields used by the Dr.COM page. JSONP responses determine success
and supply safe error messages.

## Retry and Logging

Login performs at most three attempts with bounded exponential delays. It does
not retry explicit credential rejection. Console and LaunchAgent logs include
only timestamps, environment, state, result code, and sanitized messages.

## LaunchAgent

`install-agent` copies the runtime and native helper into
`~/Library/Application Support/BJUT Network`, writes
`~/Library/LaunchAgents/cn.edu.bjut.network.autologin.plist`, and loads it with
`launchctl bootstrap`. The agent runs once at load and every 60 seconds. It is
not installed automatically.

## Testing

Node built-in tests cover JSONP parsing, portal classification, dynamic dorm
configuration, campus requests, suffix handling, retry policy, CLI behavior,
redacted errors, and LaunchAgent generation. Local HTTP fixtures model both
portals and assert exact request fields without real credentials. The Swift
helper is compiled and exercised with a non-Keychain validation command; tests
do not create or delete the user's real Keychain item.

## Non-Goals

- No bypass of account limits, billing, or school access controls.
- No credential capture from browsers or existing Keychain entries.
- No automatic logout.
- No hard-coded dormitory gateway, client IP, MAC address, account suffix, or
  ePortal port.
