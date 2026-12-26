# User-owned host packaging

The root Dockerfile has `web` and `serve` targets. Both run as UID/GID 10001
under an init process. The web target runs Next's standalone server, including
its server routes; Serve never has to pretend the Next build is a static SPA.

These images, their Caddy proxy, repositories, and persistent state belong on
the **user's laptop/VPS**, never the operator's relay VPS. The proxy accepts a
host-specific `CHORUS_PUBLIC_HOST`, keeps TLS keys in host-owned storage, routes
WS and voice to Serve and other requests to Next. Set the web container's
`CHORUS_SERVE_URL=http://serve:2000`. Leave browser WS overrides unset.

Persistent data must be owned by 10001:10001. Fresh named volumes inherit the
image's private `/data` ownership. Serve uses `/data/home` as HOME, keeping
snapshot storage inside the persistent volume, and `/data/xdg-data` /
`/data/xdg-config` for engine state/config. Its provider readers honor those same
XDG roots. Mount registered repositories
separately. Unmanaged deployments supply `CHORUS_TOKEN` through a protected
deployment secret. Managed native releases use the private entry described below.

Use the native production topology below for the Cloudflare pilot. The split
container topology still needs end-to-end acceptance. Keep engine ports private
and TLS keys specific to their host.

## Container qualification

Both production targets build and boot on Linux amd64 through Docker Desktop.
`bun scripts/check-host-container.ts serve chorus-host-serve:<local-tag>` and
the corresponding `web` command use hidden Docker CLI children, private fixture
configuration, fresh named storage and loopback-only random ports. They clean up
only their own container, volume and temporary directory. No browser or agent
server starts; the native engine is invoked only with `--version`.

The checks pass with a read-only image filesystem and UID 10001: HTTP readiness,
production authorization/bootstrap rejection, engine 1.19.0, SQLite 0600 mode,
state preservation/integrity after restart, and SIGTERM shutdown under five
seconds. The web image passes HTTP readiness and bounded SIGTERM cleanup too;
installed Next exits 143 after cleanup, while Serve must exit 0. Forced kill/OOM
are failures. CI now runs these checks after each target's image build.

The paired frontend/API/TLS topology, certificate renewal, native connector and
arm64/browser/mobile acceptance remain unqualified. Existing experimental
containers must preserve any old `/home/chorus` state before migration to the
new persistent `/data/home` layout; existing bind mounts still require owner
10001:10001.

## Native production connector contract

For a native production installation, Serve and Next standalone must run on the
same machine, on private loopback ports. The managed connector currently targets
that topology; the separate container topology still needs its own qualification.
The release installer sets `CHORUS_RELAY_INSTALLATION` to a trusted installation
definition. This is not an end-user configuration screen:

```json
{
  "operator": {
    "accountOrigin": "https://accounts.operator.example",
    "tunnelOrigin": "https://connect.operator.example",
    "hostsDomain": "hosts.operator-example.net"
  },
  "ingressProvider": "frp",
  "binaryDirectory": "/opt/chorus/connectors",
  "webPort": 3000,
  "httpsPort": 2443,
  "acmePort": 2080
}
```

The binary directory contains the official `caddy`/`frpc` executables (`.exe` on
Windows) and an installer-owned `manifest.json` with `platform`, `arch`, and
`caddy: {version: "2.11.7", sha256: <reviewed digest>}` /
`frpc: {version: "0.71.1", sha256: <reviewed digest>}`. The installer must verify
release provenance and ship reviewed hashes; generating a manifest from arbitrary
downloaded executables is not a trust mechanism. No runtime download occurs.

For a Cloudflare deployment, set `ingressProvider` to `cloudflare` in the
installation definition and match it to `RELAY_INGRESS_PROVIDER` on the relay.
Cloudflare-managed hosts also require the official `cloudflared` executable and
`cloudflared: {version: "2025.4.0", sha256: <reviewed digest>}` in the manifest.
The installed version must be 2025.4.0 or newer for
[token-file support](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/configure-tunnels/run-parameters/#token-file).
On each target platform and architecture, place the reviewed executables and
their reviewed manifest in a staging directory, then build the connector
directory for the native installer:

```sh
bun scripts/package-cloudflare-connectors.ts reviewed-connectors release/connectors
```

Use an existing output parent and a new destination. The packager verifies the
input and copies only Caddy, cloudflared, and the manifest. Point
`binaryDirectory` at the installed directory. The installer owns that directory
and should keep it read-only for the running Chorus process. The packaging command
does not publish an installer.

Open [outbound port 7844 on UDP and TCP](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/configure-tunnels/tunnel-with-firewall/).
The connector writes its token to a private file and disables automatic updates.

The vault, wrapping key, journal and Caddy certificate storage stay under the
user's private `DATA_DIR/host`. Active frpc configuration contains its scoped
machine credential and is private; normal stop removes that file. Children get
an allowlisted environment without provider credentials and start hidden on
Windows. Shutdown cancels network work and stops/kills both children within the
host's shutdown budget. Hidden configuration-only `caddy adapt`, `frpc verify`
and `frps verify` commands passed with checksum-pinned official releases. No
tunnel listener was started; real transport and certificate acceptance remain open.

In Settings → Devices → Internet access, the user names and approves their
computer with a Google/GitHub account, compares its signing fingerprint and waits
for verified HTTPS readiness. Select **Connect another device**, then scan the
QR or enter its code on the account pairing page. Sign in with the account
that approved the host and confirm the computer name. The browser can bookmark
the host address and return while its device session remains valid. The host
must stay awake and connected. Pause and resume keep the same address.

## Local entry in managed native releases

The installer enables `CHORUS_LOCAL_ENTRY_ENABLED=true` and launches Next
standalone privately at `http://localhost:3000`. Serve stores its internal signing
root in the encrypted host vault; no root token or shell command is part of the
user's first visit. A separate listener binds `127.0.0.1:2001` for that local
browser only. Do not publish, proxy, or relay 2001. The normal production Serve
listener rejects bootstrap even when its socket peer is a loopback proxy.

The local browser uses that private entry, then ordinary authenticated Next
routes and the Serve socket. Internet browsers use the public HTTPS address and
a pairing code. The browser never receives the root signing secret. This behavior
has real HTTP/SQLite coverage and a build-stage test through Next standalone;
actual browser cookie handling and packaged launcher acceptance remain required.

## Local gateway acceptance

Use a checksum-verified Caddy 2.11.7 executable, Node and OpenSSL with
`req -addext` support. From the repository root run

```sh
bun run build
bun apps/serve/src/hosting/testing/gateway-smoke.ts /absolute/path/to/caddy
```

The check validates both generated configurations with Caddy. It then starts
each gateway on loopback with Next standalone, a fresh SQLite session registry
and a fixture backend that verifies real Chorus cookies and emits one test
event per command. The frp listener uses a disposable TLS certificate in place
of ACME. The Cloudflare listener receives HTTP with the configured host header,
as it would from a local connector. Neither test opens a tunnel.

The checks cover host and origin isolation, bootstrap and management denials,
cookie isolation, cache headers, authenticated HTTP and WebSocket forwarding,
and event delivery through the gateway. The Cloudflare listener also compares
50 requests and 50 upgrades to a direct connection after five warmups each.
The check fails above 10 ms added p95 for either operation. This local budget
excludes the public network, the connector and provider services.

## Build and rehearse a macOS host

Run on the target architecture with a clean checkout, Bun, a standalone
Node 22 distribution, Xcode command-line tools, and reviewed connector inputs.
Verify the runtimes, their licenses and the connector hashes against the
upstream releases before packaging. Use a clean build environment without
personal configuration or production credentials. The operator file contains
only the three fields inside the operator object above. Use separate test
origins and a dedicated host domain for qualification.

```sh
bun ci
bun run build
deploy/host/macos/package.sh "$NODE_DIST" "$CONNECTORS" "$OPERATOR_JSON" "$NEW_DIR" --unsigned-test
(cd "$NEW_DIR" && shasum -a 256 -c *.sha256)
deploy/host/macos/smoke.sh "$NEW_DIR"/*.pkg
```

The test package is for extraction only. The smoke test executes trusted
payloads under a temporary home, adjusts the extracted connector directory,
checks port conflicts and anonymous access, then reuses a local session across
a restart. Leave loopback ports 2000, 2001 and 3000 free. No system install,
provider call or remote enrollment is needed.

For a release build replace the last argument with the full Developer ID
Installer identity. The script checks the installer signature. Qualify all
embedded executable signatures, license notices, notarization, stapling and
Gatekeeper on a clean Mac before distribution. Recalculate and publish the
checksum after stapling. Signing an installer alone does not meet these gates.

The installer targets `/Library/Application Support/Chorus Host`. Run
`Chorus.command` as the logged-in user and follow its loopback link. Stop it
with Control-C. The machine payload stays separate from each user's private
`~/Library/Application Support/Chorus` data. Keep that data when rolling back
the application. Remove remote access from Settings before retiring a host.
