# Local relay qualification · December 26, 2026

**Keep pilot enrollment paused.** These measurements cover local application
work and recovery. The staging inventory, public tunnel recovery, signed
installer, physical phones, named operator and rollback rehearsal remain open.
No live user traffic, physical phones or public host routes were tested.
A local threshold pass cannot establish a safe staging host count.

## Environment and reproduction

Use the [operator commands](README.md#local-workload-checks)
from the repository root. The measurements used Bun 1.4.4 on arm64 macOS with
ten logical CPUs. A loopback Linux container ran PostgreSQL 17.11 on arm64.
Production mode was enabled for the load scripts. Test credentials and private
schemas were disposable. The machine also ran development work. Reported load
averages are one-minute values sampled at the start and end or before each
alternating block. They lag short bursts of CPU and disk contention.

## Combined host and relay

At `e104afb`, the expanded database command passed 30 tests with 344
assertions and no skips on PostgreSQL 17.11. The complete suite passed 1,385
tests, skipping seven optional live voice checks. Lint, type checks,
production builds and the loopback Caddy 2.11.7 gateway checks passed for
Cloudflare and frp. The release tree with documentation updates at `65f2b74`
passed 70 production browser cases with two intentional skips. The skipped
cases cover live agent execution and the phone layout on desktop.

The focused pairing matrix passed 27 cases on desktop Chromium, phone-sized
Chromium and WebKit with an iPhone viewport. This run used the browser test
commits based on `47dd4e4` and locally cached WebKit build 2413. It exercised
the real portal client against simulated account APIs, a simulated QR issuer,
and a separate pair of local sessions on Serve. Revocation cleared the paired
browser's live workspace and cached snapshot while the owner stayed signed in.
Real camera scanning, OAuth and mobile network transitions remain untested.

An unsigned macOS arm64 test package passed checksum validation and a
temporary extraction rehearsal. The supervisor rejected a port collision and
anonymous workspace access. An authenticated local session survived restart.
The rehearsal used reserved example domains, with only the connector path
relocated to the extracted payload. It did not install system files.

## Live connector transport

A single disposable named tunnel with a fixed 404 response reached healthy
status with three connections in 2,876 ms. After stopping and restarting the
connector, the same tunnel reported two connections in 2,817 ms. Cleanup
confirmed zero active matches by the test name. No DNS records changed.
The operator login could inspect the zone but the DNS record read returned
HTTP 403. These two samples show connector transport only. End-to-end HTTPS,
stable URL recovery and a reachability p95 remain unmeasured.

## Isolating shared rate decisions

At `4f05106`, each worker spends one database token at a time for an
account and policy. Concurrent requests for that bucket share a denial
only while they are waiting. New traffic checks PostgreSQL again. A busy
account cannot occupy the entire connection pool with one rate key.
The full suite passed 1,388 tests with seven optional voice skips. The
separate PostgreSQL command passed 30 tests with no skips. Type checks,
lint, the production build and both Caddy gateway modes passed.

These are fresh, sequential runs on a local PostgreSQL 17.11 container,
using the operator commands above and 30 new schemas per run. Each row
covers 3,000 approval attempts, 3,000 rate decisions and 1,500 pairings.
No operations failed. The retry runs simulate 100 ms of provider delay.

| Candidate and load | Approval p95 | Rate decision p95 | Rate rounds over 50 ms | Pairing p95 |
| --- | ---: | ---: | ---: | ---: |
| `958dcf8` retries | 32.52 ms | 46.90 ms | 2/30 | 100.83 ms |
| `4f05106` retries | 35.17 ms | 38.48 ms | 0/30 | 169.15 ms |
| `4f05106` distinct owners | 55.93 ms | 14.37 ms | 0/30 | 144.43 ms |

The new runs meet all three pooled latency budgets. Pairing took longer
on the second retry run. Machine load varied across runs, so compare these
measurements with the earlier slower results below and repeat them on staging.

A separate paced comparison alternated the before and after order over
30 pairs on the same 16 open connections. Each burst mixed 50 requests
to one account with 50 requests to distinct accounts. Both versions
granted exactly 56 requests each time. Connection checkouts fell from
100 to 58 per burst. Median burst p95 fell from 56.33 ms to 40.39 ms
and improved in 25 pairs. The number of bursts at or above 50 ms fell
from 20 to three. This stress check measured only the rate limiter.
A strict per-burst guarantee remains unproven.

## Database and workload baseline

At `5529f9a`, the PostgreSQL CI command passed three times with 75 tests,
1,005 assertions, zero skips and no leftover fixture schemas. The full suite
with PostgreSQL enabled passed 1,335 tests and skipped seven Groq voice tests.
Lint and all nine workspace type checks passed. Chromium at 390 and 1440 px
verified approval, reload during setup, terminal failure, offline and signed
online states. Browser requests went to in-process relay handlers using a test
account session. Host credentials and signed messages were also exercised
through the real host vault and client in a separate PostgreSQL-backed test.

The production provider adapter received simulated HTTP responses. The tests
dropped responses after remote writes, restarted workers with separate
connection pools and checked that deletion must finish before quota returns.
A registration pause still allowed completion, recovery from a lost
acknowledgement after vault reopen, pairing and removal. Switching back to
frp issued new frp credentials and retained cleanup of earlier managed hosts.
These tests did not terminate an operating system process or contact a provider.

Thirty rounds per mode completed with **zero failed operations**. Each cell
shows pooled p95 and the number of individual rounds missing the threshold.
The exit status uses the pooled values.

| Workload | Distinct, zero delay | Retries, 100 ms delay | Target |
| --- | ---: | ---: | ---: |
| 3,000 approval attempts | 60.90 ms · 0 misses | 67.05 ms · 0 misses | <250 ms |
| 3,000 shared rate decisions | 43.16 ms · 3 misses | **72.27 ms · 13 misses** | <50 ms |
| 1,500 signed pairings | 132.68 ms · 0 misses | 260.24 ms · 1 miss | <300 ms |
| 30 full setup batches | 391.36 ms | 2,968.54 ms | Diagnostic only |

The distinct-host command exited 0 with load moving from 4.40 to 4.50.
The retry command exited 1 with load moving from 4.50 to 5.39. Rate checks ran
after queue processing, so their latency excludes the simulated provider call.
Recheck shared decisions on an isolated staging database before admitting
pilot traffic. The local comparison cannot establish the cause of this miss.

## Approval, rate decisions and signed pairing

Each round created a clean schema and two relay instances with separate registry
and lock pools. The default workload prepared 100 independent challenge and
owner pairs, then raced 100 approvals. Retry mode submitted two concurrent
approvals for each of 50 owners and hosts. Both modes required one credential
per host. Approval timing covered the service call, pool wait and durable
reservation. It excluded initial challenge creation, HTTP, authentication and
subsequent provider work. The setup timer also covered draining the queue
through manually invoked workers, without production timer waits, real provider
limits or network delays.

Each round then timed 100 rate decisions, split evenly between a repeated
principal and distinct principals. Exactly six requests for the repeated
principal could succeed. Fifty pairings used 25 QR and 25 manual continuations.
Timing started at claim and included signed verification and completion,
redemption through the host handler, SQLite session issuance and a check for
exactly one session. It excluded continuation creation, browser interaction,
OAuth and network travel. The script uses the nearest-rank p95 and fails on
an unsuccessful operation or a missed pooled target. Each mode is evaluated separately.

## What changed under contention

Each comparison alternated five blocks of six rounds per version. The table
uses the median of the 30 individual round p95s, with the range and the number
of rounds missing the 250 ms approval target. Each row covers 3,000 approval
calls. All calls completed successfully.

| Scenario | Revision | Median p95 | Range | Missed |
| --- | --- | ---: | ---: | ---: |
| 50 owners plus retries, 100 ms provider delay | Synchronous `6b3787c` | 1,493.59 ms | 1,402.00–1,621.94 ms | 30/30 |
| Same workload | Queued `cc62551` | 90.14 ms | 60.11–905.30 ms | 1/30 |
| 100 distinct owners, zero delay | Exclusive quota `0b38af1` | 277.07 ms | 109.62–839.40 ms | 16/30 |
| Same workload | Bounded parallel quota `ececc9a` | 99.69 ms | 55.56–487.64 ms | 2/30 |

The first comparison separates operator approval from tunnel setup. The
synchronous baseline includes the injected delay and cannot stand in for a
provider-excluded production measurement. In an earlier zero-delay exploratory
trial on a busy machine, pooled approval, rate and pairing p95s reached about
1,218 ms, 557 ms and 1,675 ms respectively. Under contention a preliminary
queued-worker trial still missed all three budgets at 341 ms, 89 ms and 326 ms.

During the distinct-owner comparison load ranged from 8.39 to 14.00. Browser,
build and VM activity overlapped the run. All 3,000 pairing operations across
both versions succeeded. Pairing median round p95 was 220.63 ms before and
220.66 ms after. Seven rounds before and eight after missed 300 ms. Eleven
rounds before and ten after missed 50 ms for rate decisions. This change
improved reservation contention without eliminating sensitivity to host load.

With builds paused, a separate 30-round check of the bounded quota code had
pooled p95s of 95.14 ms for approvals, 44.20 ms for rate checks and 285.90 ms
for pairing. Zero approval rounds, five rate rounds and one pairing round
missed their thresholds. Load moved from 9.87 to 9.60. One complete run can
hide a slow burst, so keep the per-round output for any staging decision.

## Local board control

At `503991a`, ten pairs of ten-second blocks alternated which condition ran
first. Every block committed 50 moves per second with one local WebSocket
mirror. The second condition added two authenticated managed sockets. This
ran alongside the longer soak on the same machine. Each condition delivered
5,000 edits locally. Managed sockets received 10,000 updates in total. All
mirrors converged without dropped frames or pending work at the final checks.

| Condition | Median block p95 commit | Median block p95 local application | Worst local application |
| --- | ---: | ---: | ---: |
| Local client alone | 0.890 ms | 1 ms | 65 ms |
| Local plus two managed clients | 1.377 ms | 1.5 ms | 127 ms |

The loaded condition showed a small increase. The measurements include
concurrent machine work and client projection, and do not measure screen
painting. Repeat on isolated pilot hardware before claiming unaffected local
board performance.

## One-hour WebSocket soak

The run started at 10:24:12 UTC at `823e63e` and finished in 3,600.003 s.
It predates the later admission, pairing and rate changes. The process
exited successfully with 180,000 scheduled moves and 1,200 offline moves.
All 60 reconnect samples and the final snapshot had 200 matching clients,
no dropped frames and no pending work. Median resident memory was 88.11 MiB
for the first ten samples and 85.98 MiB for the last ten. The sampled peak
was 104.03 MiB.

| Observation | Samples | p95 | Maximum |
| --- | ---: | ---: | ---: |
| Client application | 361,200 | 2 ms | 1,213 ms |
| Cursor recovery | 1,200 | 25 ms | 48 ms |

The harness uses 100 independent SQLite
workspace stores, production WebSocket handlers and 200 authenticated Bun
clients in one process on loopback. It schedules 50 moves per second across
the group, rotating the active workspace every second. Each minute 20 clients
disconnect, miss an extra move and resume with a cursor. Each mirror checks
the resulting board and sequence against the host.

Delivery measures event timestamp through client projection. Recovery measures
reconnect start through applying the missed event. Neither measures physical
screen rendering, real mobile networking or public tunnel reachability.
