# Central connection infrastructure

This deployment belongs on the operator's VPS. It runs the relay account
application and PostgreSQL. Existing frp deployments also run HAProxy, Caddy,
and frps here. **Do not run Chorus Serve, OpenCode, workspace databases, or user
repositories here.**

The host images in the root Dockerfile belong on user machines. They are not
relay images. For frp, central Caddy owns account and tunnel-control TLS keys;
user HTTPS is passed by SNI to frps and terminates on each user's host. With
Cloudflare ingress, the user's `cloudflared` connects directly to Cloudflare, so
the relay VPS does not carry that user's workspace traffic.

## Status

Implementation is in progress. This is not yet a public deployment quickstart.
Cloudflare tunnel and DNS provisioning, shared provider limits, and host-side
`cloudflared` supervision are implemented. Remote browser pairing, binary
packaging, real Cloudflare acceptance, tunnel readiness under failure, mobile
acceptance and the security assessment remain release gates. Do not open public
registration before these pass. Existing frp routing and CA renewal also remain
release gates for frp deployments.

### PostgreSQL qualification

The real PostgreSQL suite passed against official PostgreSQL 17.11, image
`postgres@sha256:3645570cccdfa447589da9f57dd740faa29b30938e861289a5574b6ca6b03826`.
It covers per-account quota races, exactly 100 admissions from 105 concurrent
registry requests, duplicate identity ownership, rollback, enrollment delivery,
token/JWKS verification, revocation and expiration. This validates registry
transactions; it is not a 100-tunnel throughput measurement.

The suite is opt-in via `CHORUS_TEST_POSTGRES_URL`, restricted to a loopback
database named `chorus_relay_test` with no URL query overrides. It creates and
removes a random private schema, and never discovers or clears an operator's
database. Run `bun test ./apps/relay/src/postgres.integration.test.ts
./apps/relay/src/testing/postgres.test.ts` against an isolated test instance.
Nine tests pass; three repeated runs pass 27 tests/294 assertions. Schema cleanup
was verified. Normal unit runs skip these integration cases without that explicit
test connection. No Windows browser or E2E runner is used.

## Configuration and routing

Use the example environment with real operator-owned domains, a dedicated
database role, Google/GitHub OAuth applications (callbacks under
`/api/auth/callback/google` and `/api/auth/callback/github`), and Turnstile keys
restricted to the account hostname. Never commit the resulting environment.

To select Cloudflare-managed host ingress, set
`RELAY_INGRESS_PROVIDER=cloudflare`, `RELAY_CLOUDFLARE_API_TOKEN`,
`RELAY_CLOUDFLARE_ACCOUNT_ID`, `RELAY_CLOUDFLARE_ZONE_ID`, and
`RELAY_CLOUDFLARE_ZONE_DOMAIN`. The token needs only Cloudflare Tunnel Write
for the chosen account and DNS Write for the chosen zone. The implementation
creates one remotely managed tunnel and one tagged, proxied CNAME per enrolled
host, and removes both when the owner removes that host. Sleeping or paused hosts
keep their allocation so they can resume without reprovisioning. [Tunnel API
permissions](https://developers.cloudflare.com/api/resources/zero_trust/subresources/tunnels/subresources/cloudflared/methods/create/)
· [DNS API permissions](https://developers.cloudflare.com/api/resources/dns/subresources/records/methods/create/)

The default `RELAY_MAX_CLOUDFLARE_TUNNELS=150` is intentionally below the
included 1,000-tunnel account limit and leaves DNS capacity for other records on
a newly created Free zone (200 records). Set it to the remaining record budget
for the actual host zone after checking its plan and current usage; a full zone
rejects new host DNS records. The cap counts active, provisioning, and cleanup
reservations, so a failed cleanup does not silently spend capacity twice.
[Tunnel capacity](https://developers.cloudflare.com/tunnel/features/tunnels-for-platforms/)
· [DNS record quotas](https://developers.cloudflare.com/dns/manage-dns-records/)

The account and connect domains and `*.RELAY_HOSTS_DOMAIN` resolve to the relay.
Use a separate registered domain for user hostnames. Obtain enough certificate
issuance capacity for unique host keys before public signup.

Build the relay portal with `bun run --cwd apps/relay build`, explicitly migrate
with `bun apps/relay/src/migrate.ts`, and render proxy configuration with
`bun apps/relay/src/render-config.ts <private-output-directory>`. Then validate
the generated HAProxy, Caddy, and frps configs with their actual binaries before
starting them. These are operator installation steps, not end-user onboarding.

The current implementation targets frp **0.71.1** and Caddy **2.11.7**. Pin
verified artifacts in the release pipeline; no runtime download or `latest` tag
is permitted. The generated configuration assumes services on one Linux host:

- Public: TCP 80 (ACME challenges only), TCP 443 (TLS routing).
- Loopback only: 7000 (frp control), 7080/7443 (ACME/encrypted host traffic),
  8080/8444 (central Caddy), 8081 (accounts), 8082 (frp authorization), PostgreSQL.
- Caddy accepts PROXY protocol only from loopback and overwrites client IP
  headers. Never expose the account/plugin listeners or trust arbitrary headers.

frpc's default TLS verifier is unsafe without an explicit CA file. User hosts
must supply the pinned CA bundle configuration implemented by `tunnel-config.ts`.
This was confirmed in the pinned frp source, not assumed from its TLS flag:
https://github.com/fatedier/frp/blob/v0.71.1/pkg/transport/tls.go

Public access is dependency-sensitive: relay failure interrupts remote
connections while local work continues. Revocation blocks new routes and must
close existing streams through heartbeat rejection within the configured bound;
qualify that behavior with real frp before release.
