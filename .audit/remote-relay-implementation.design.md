# Remote relay implementation design

## Data shapes

The host connection is a discriminated union. Cloudflare owns a tunnel ID and
one scoped connector token. frp keeps its existing client ID and secret. The
host gateway owns the public route policy; its ingress mode is explicit so a
newly paired Cloudflare host cannot fall back to reusable root-token login.

```ts
type RelayMachineConnection =
  | { provider: "frp"; hostId: HostId; hostname: string; clientId: string; clientSecret: string; serverUrl: string; issuer: string; audience: string; tokenEndpoint: string }
  | { provider: "cloudflare"; hostId: HostId; hostname: string; tunnelId: string; tunnelToken: string }

type SharedRateDecision = { allowed: boolean; retryAfterSeconds: number }
consume(policy: RatePolicy, principal: RatePrincipal): Promise<SharedRateDecision>
```

Pairing is one persisted intent with separate QR and manual secrets, one owner,
one host generation, one expiry, and one browser-bound completion. A claim is
not a session; the host allocates one device and consumes the handoff in the
same transaction.

## Considered shapes

1. Replace frp with Cloudflare in the existing connection fields. This is
   smaller initially, but changes the meaning of fields, breaks enrolled frp
   hosts, and spreads provider assumptions into the host runtime.
2. Keep provider-specific connection variants and adapters behind an explicit
   provider tag. This adds a narrow dispatch point and lets each provider own
   its credential format, provisioning, and cleanup. Chosen because it keeps
   state ownership clear and existing hosts usable.

For shared budgets, process-local counters are rejected because each relay
worker can independently admit a request. A separate Redis service would add
another product dependency. PostgreSQL is already the authoritative shared
store, so use atomic token buckets there and hash principal keys with a relay
secret. Keep workspace device budgets in the host process and never rate-limit
an established session because the account store is temporarily unavailable.

## Trust boundary

Only a verified account, an enrolled host, a pairing intent, a browser attempt,
or the direct socket peer can identify a budget. Do not trust `X-Forwarded-For`,
`X-Real-IP`, or a client-provided Cloudflare header unless the deployment has
proved the immediate peer is a configured proxy. Never persist presented
codes, connector tokens, or raw IP addresses in the limiter table.
