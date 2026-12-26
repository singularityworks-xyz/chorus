# Remote relay implementation

## Phase A: Frame

- [x] Read the poteto-mode Principles section and relevant pstack workflows.
- [x] Define completion: existing frp users remain compatible; opted-in Cloudflare hosts use a single stable HTTPS origin; QR and manual pairing end in one host session; live state catches up safely; revoke/remove closes access; quotas and abuse budgets work across workers.
- [x] Scope: eight implementation units from the saved plan. Largest risks are Cloudflare provider reconciliation, host credential lifecycle, and pairing/session idempotence. Real Cloudflare acceptance needs staging credentials and a disposable DNS zone; mobile acceptance needs physical iOS and Android devices.
- [x] Rigor: high because this changes internet-facing authentication, account-owned provider resources, and existing paired sessions.

## Phase B: Design the workflow

- [x] Keep the existing frp connector and add a discriminated provider boundary for Cloudflare.
- [x] Put shared account, host, and pairing budgets in PostgreSQL; keep device-local limits on the host.
- [x] Follow the saved plan's dependency order and split independently reviewable fixes into separate commits.
- [x] Capture the pre-change baseline before each unit.

## Phase C: Run the loop

- [x] 1. Lock down the managed host gateway and keep legacy frp behavior. Focused auth and route tests pass; Caddy binary adaptation and HTTPS acceptance remain for staging.
- [x] 2. Add durable Cloudflare provisioning, DNS quota reservation, and cleanup. Provider operations are deterministic and retryable; real Cloudflare API and zone quota acceptance remain for staging.
- [x] 3. Run cloudflared safely and verify public readiness. Connector selection, binary integrity checks, private token files, and public-host probing are implemented; release packaging and outbound 7844 acceptance remain release gates.
- [x] 4. Add relay-side QR/manual claims, signed host proofs, shared pairing budgets, and safe retries for completed browser handoffs. Contract tests and repository checks pass; PostgreSQL integration remains skipped without `CHORUS_TEST_POSTGRES_URL`.
- [x] 5. Add host credential handoff and idempotent session issuance. The host redeems its signed handoff into one local device session, resumes after response loss, limits attempts, and sets secure host-only cookies; focused host tests, `bun run check`, and `bun run check-types` pass.
- [x] 6. Add account portal pairing and machine UI. Code entry and QR capture reached computer confirmation in the local browser fixture. The live OAuth and host handoff remain staging checks.
- [x] 7. Add live-board identity invalidation, cursor resume, silent socket recovery, and device budgets for connects and commands. Confirm real mobile and workload timings in staging.
- [x] 8. Add a verified connector packaging command, an enrollment pause control, and the operator runbook.
- [x] Run PostgreSQL integration against the CI image. The December 26 follow-up below supersedes the initial database skips.
- [ ] Qualify the signed native installer and real Cloudflare flow on the test laptop, VPS, and phones. Run the staging load targets and confirm provider cleanup before opening registration.
- [x] Verify gateway, provider, and connector code units before continuing. Focused tests, `bun run check`, and `bun run check-types` pass; PostgreSQL integration cases were skipped because `CHORUS_TEST_POSTGRES_URL` is unset.

## Phase D: Keep the audit trail

- [x] Record important decisions, changes, and verification results in `.audit/remote-relay-implementation.tsv`.
- [x] Audit the log against the current Codex session before handoff.
- [x] Get an independent review of the trail and implementation. GPT-6.2 Astra flagged stale rate limit entries and refresh recovery. The follow-up adds cleanup, a per-browser budget, a bounded retry window, and a return link. Verify same-tab recovery through the account portal on physical phones.

## Phase E: Verify and hand back

- [x] Run required checks and inspect the final diff and working tree.
- [x] Record verification limits. The local suite passed 367 tests. It skipped 13 PostgreSQL cases because the disposable database could not start under the local process restrictions. Browser confirmation used simulated relay responses. The connector packaging fixture passed without publishing installer artifacts.

## PostgreSQL follow-up on December 26, 2026

At `e14148b`, the [database checks](../deploy/relay/README.md#postgresql-qualification)
passed three times on PostgreSQL 17.11 with `--rerun-each=3` (39 passes, 525
assertions, zero skips). No fixture schemas remained. The same checks passed
once on PostgreSQL 18.7 (13 passes, 175 assertions). The full suite with
PostgreSQL 17.11 enabled passed 1,317 tests and skipped seven Groq voice cases.
Lint and all nine package type checks passed.

The enrollment test replaces worker instances after a simulated failed
token request. They share a real database pool. It does not kill an operating
system process or contact Cloudflare. The host replay test uses local session
storage and simulated relay replies. Live transport, physical phone pairing
and staging load tests are still open.

## Admission and workload follow-up

At `5529f9a`, the expanded PostgreSQL suite passed three times (75 passes,
1,005 assertions, zero skips). Workers now have separate connection pools
sharing one test schema. The full suite passed 1,335 tests and skipped seven
Groq voice cases. The [local qualification record](../deploy/relay/qualification.md)
lists the mixed retry rate-check miss and remaining staging checks.
