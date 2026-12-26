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

The Cloudflare pilot includes tunnel and DNS provisioning, signed host
readiness, account pairing, browser sessions, and connector packaging. Qualify a
signed native installer, real Cloudflare transport, mobile pairing, and the
staging load targets before opening public registration.

### PostgreSQL qualification

Use a disposable loopback database named `chorus_relay_test`. Set
`CHORUS_TEST_POSTGRES_URL` to its connection URL without query parameters.
CI uses the PostgreSQL image pinned in [the workflow](../../.github/workflows/ci.yml).
Each run creates a random private schema and drops it on teardown. The
integration tests skip when the variable is unset.

```sh
bun test ./apps/relay/src/testing/postgres.integration.test.ts ./apps/relay/src/testing/postgres.test.ts
```

Check that the integration tests ran with no skips. They exercise quota races,
100 admissions from 105 concurrent registry requests, duplicate identities,
rollback, token verification and revocation. They also race QR and manual claims
and verify that expired pairing records can be pruned without breaking retries.

The Cloudflare test uses the production provider adapter with simulated HTTP
responses. It loses responses after tunnel creation, DNS creation, token
retrieval and DNS deletion. Fresh workers reconcile the same database and
must retain the tunnel reservation until cleanup succeeds. Repeat provisioning
and removal on a staging zone before admitting pilot hosts.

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

For Cloudflare ingress, point the account hostname at the relay VPS. Put the
host subdomain in the configured Cloudflare zone and let the relay create
individual proxied CNAME records there. Use hostnames that the zone's edge
certificate covers and verify HTTPS on the first provisioned name. Keep the
account domain isolated from user hostnames.

On a Cloudflare-only relay, terminate account HTTPS in Caddy and proxy to
`127.0.0.1:8081`. For a DNS-only account hostname connected directly to this
Caddy listener, set `header_up X-Real-IP {remote_host}` so client-supplied
addresses cannot set their own rate limit key. If an edge proxy sits in front,
configure trusted client IP handling for that proxy before accepting traffic.
Keep PostgreSQL and the relay app private. frp routing is only needed for frp
hosts.

## Pilot and rollback

Cloudflare defaults to paused when the enrollment setting is absent. Existing
frp deployments without a setting keep their open default. The example starts
paused for both. An explicit open setting still takes precedence, including
when switching providers. Check this value before starting a new deployment.
Only set `RELAY_ENROLLMENT_MODE=open` on an access-controlled test deployment
or after the operator approves enrollment. Restart all relay workers together.

1. Migrate PostgreSQL and run the relay behind account HTTPS. Confirm that
   signup works in the configured OAuth providers and Turnstile.
2. Package the native connector for one laptop and one VPS. Enable internet
   access, compare the fingerprint, approve each host, and wait until it is
   online in the directory. On a phone using cellular data, pair once by QR and
   once by manual code in fresh browser sessions. Bookmark the host and return.
3. Confirm live board updates, disconnect and reconnect the phone, sleep and
   wake the laptop, restart the host, and revoke a browser from Devices. Remove
   a test host and confirm that both its DNS record and tunnel are gone in
   Cloudflare. Exercise an expired code, an incorrect account, and repeated
   requests from a shared address.
4. Record connect time, reconnect time, the provider cleanup backlog, and
   rate limit denials by operation. Start with two test hosts, then 10 accounts.
   Advance to 25 and 100 only after the previous group can pair, reconnect, and
   remove hosts cleanly, and the actual DNS and tunnel budgets can cover it.

Set `RELAY_ENROLLMENT_MODE=paused` and restart the relay to pause new enrollments
and approvals. Provisioning already underway can finish. Pairing existing hosts
and removing hosts remain available. If a host must be taken offline, use
**Pause internet access** on that machine or remove it from the account portal.
Preserve host workspace storage and the host vault when rolling back a build.

The updated Cloudflare host must renew its authorization with the account relay
to keep serving remote traffic. If renewals fail for 90 seconds, the host stops
its remote connector and keeps serving locally. Removing a host takes effect
in the registry before provider cleanup. The directory shows **Removing access**
while cleanup is pending, and the reservation counts toward quota until cleanup
succeeds. Retain the Cloudflare credentials on a relay switched back to frp
until its remaining Cloudflare hosts have been removed.

### frp compatibility deployment

For frp, the account and connect domains and `*.RELAY_HOSTS_DOMAIN` resolve to the
relay. Obtain sufficient certificate issuance capacity for unique host keys.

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
