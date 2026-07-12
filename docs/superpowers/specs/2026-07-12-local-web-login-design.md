# BJUT Local Web Login Design

## Objective

Provide a one-click browser interface backed by a localhost service. The user
enters shared campus/dormitory credentials once; subsequent sessions read them
from macOS Keychain and authenticate without retyping them.

## Architecture

The Node process binds only to `127.0.0.1`, serves the application page, and
owns all portal requests. The browser calls same-origin JSON endpoints and
never accesses BJUT private network addresses directly. Existing campus and
dormitory protocol adapters remain unchanged.

The server exposes three operations:

- `GET /api/status`: credential presence and sanitized network state.
- `POST /api/credentials`: validate and store credentials in Keychain.
- `POST /api/login`: discover the active portal and authenticate.

No operation returns stored credential values.

## Security

Each process generates a random request token and embeds it in the served HTML.
Every API call must present that token. Requests with an external `Origin`, an
unexpected `Host`, missing token, non-JSON mutation body, or oversized body are
rejected. Responses disable caching and framing and do not enable CORS.

The password field is cleared immediately after a save attempt. Credentials
are passed to the native Keychain helper through stdin and never written to a
file, command argument, response, or log.

## Lifecycle

`bjut-network-web.command` starts `bjut-network web`, which opens the loopback
URL in the default browser. The terminal process owns the server; closing that
terminal stops it. No persistent service is installed by this launcher.

## Network Behavior

The login service uses existing connectivity probes and selects the campus or
dormitory adapter. The 2.4 GHz and 5 GHz dormitory networks share one credential
record and protocol configuration. A successful login stores only the
non-secret context required for explicit logout.
