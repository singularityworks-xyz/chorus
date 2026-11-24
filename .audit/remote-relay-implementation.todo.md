# Remote relay implementation

## Phase A: Frame

- [x] Read the poteto-mode Principles section and relevant pstack workflows.
- [x] Define completion: existing frp users remain compatible; opted-in Cloudflare hosts use a single stable HTTPS origin; QR and manual pairing end in one host session; live state catches up safely; revoke/remove closes access; quotas and abuse budgets work across workers.
- [x] Scope: eight implementation units from the saved plan. Largest risks are Cloudflare provider reconciliation, host credential lifecycle, and pairing/session idempotence. Real Cloudflare acceptance needs staging credentials and a disposable DNS zone; mobile acceptance needs physical iOS and Android devices.
- [x] Rigor: high because this changes internet-facing authentication, account-owned provider resources, and existing paired sessions.

## Phase B: Design the workflow

- [x] Keep the existing frp connector and add a discriminated provider boundary for Cloudflare.
- [x] Put shared account, host, and pairing budgets in PostgreSQL; keep device-local limits on the host.
- [x] Use the saved plan's seven implementation units and dependency order.
- [x] Capture the pre-change baseline before each unit.

## Phase C: Run the loop

- [x] 1. Lock down the managed host gateway and keep legacy frp behavior. Focused auth and route tests pass; Caddy binary adaptation and HTTPS acceptance remain for staging.
- [x] 2. Add durable Cloudflare provisioning, DNS quota reservation, and cleanup. Provider operations are deterministic and retryable; real Cloudflare API and zone quota acceptance remain for staging.
- [x] 3. Run cloudflared safely and verify public readiness. Connector selection, binary integrity checks, private token files, and public-host probing are implemented; release packaging and outbound 7844 acceptance remain release gates.
- [x] 4. Add relay-side QR/manual claims, signed host proofs, shared pairing budgets, and safe retries for completed browser handoffs. Contract tests and repository checks pass; PostgreSQL integration remains skipped without `CHORUS_TEST_POSTGRES_URL`.
- [x] 5. Add host credential handoff and idempotent session issuance. The host redeems its signed handoff into one local device session, resumes after response loss, limits attempts, and sets secure host-only cookies; focused host tests, `bun run check`, and `bun run check-types` pass.
- [ ] 6. Add account portal pairing and machine UI.
- [ ] 7. Fix live-board identity, reconnect, and abuse budgets.
- [ ] 8. Add packaging, operations, staging checks, and pilot controls.
- [x] Verify gateway, provider, and connector code units before continuing. Focused tests, `bun run check`, and `bun run check-types` pass; PostgreSQL integration cases were skipped because `CHORUS_TEST_POSTGRES_URL` is unset.

## Phase D: Keep the audit trail

- [x] Record important decisions, changes, and verification results in `.audit/remote-relay-implementation.tsv`.
- [ ] Audit the log against the current Codex session before handoff.
- [ ] Get an independent review of the trail and implementation before calling the work complete.

## Phase E: Verify and hand back

- [ ] Run required checks and inspect the final diff and working tree.
- [ ] Separate verified results from Cloudflare, packaging, and physical-device checks that remain unavailable locally.
