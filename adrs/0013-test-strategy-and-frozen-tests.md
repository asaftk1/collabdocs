# ADR 0013: Test strategy: node:test only, in-memory doubles with shared contract tests, a fake WorkOS, prior tests frozen by git

- **Status:** accepted (built up from Phase 1 to Phase 5). In place today.
- **Date of the decision:** Phase 1 (Item 7), Phase 2 (P2-S2, P2-E3), Phase 3 (P3-A, P3-D4, P3-S2, 2026-11-17), Phase 4 (P4-D7d, 2026-11-19), Phase 5 (P5-D6, P5-D7, 2026-11-22). This record was written in Phase 6 (2026-11-24) from the decision log.
- **Source in the log (`architecture-decisions.md`):** Item 7, P2-S2, P2-E3, P3-A, P3-D4, P3-S2 (the guard), P4-D7d (frozen tests, count floors, the skip ban), P5-D6 (the Phase 4 freeze and the pinned files), P5-D7. The Phase 6 decisions on the test baseline (P6-D1, P6-D2) are not part of this record (past decisions only).

## Context
- **Real context, as recorded:** a course requirement first. The working rules for this project (HowToWork) require that every acceptance criterion has at least one automated test that runs from a clean checkout; from Phase 2 on, each worksheet also required that all prior tests still pass (P2-AC8, P3-AC4, P4-AC7, P5-AC6). The tools and the freeze mechanism were chosen for technical reasons.
- **The system is mostly integration:** nginx, two replicas, Postgres, Redis, Socket.IO across replicas, and an external identity provider. Many acceptance criteria (failover, fan-out, alerts, backups) can only be proven on a running stack.
- **A clean checkout has no secrets,** so the real WorkOS cannot be used by the default suite (P2-E3).
- **Phases 3-5 rewrote the code underneath the same behaviour** (layers, domain, use cases). The tests written in earlier phases were the proof that nothing observable changed, so they had to stay exactly as written while the code moved.
- **Team of one, no CI:** the full suite runs on the developer's machine, before each commit.

## Decision
- **One runner, almost no test dependencies (Item 7, P2-S2):** Node's built-in `node:test`, plus one devDependency, `socket.io-client` (a real client for the real-time tests). `promtool` runs from the `prom/prometheus` image to unit-test the alert rules (`monitoring/rules.test.yml`); nothing is installed on the host.
- **Five groups, run by `tests/run.js` (`npm test`):** `unit` (no infrastructure, about 1 s), `docs` (checks on the decision documents, for example the SLA table), `api` (HTTP and sockets against a running test stack), `load`, and `stack` (destructive tests, one file at a time, each on an isolated Compose project, never the dev stack). `npm run test:unit` runs alone for daily work (P3-A); `npm test` stays one command (P5-D7).
- **In-memory test doubles with shared contract tests (P3-D4):** each port has an in-memory implementation in `tests/fakes/` (`memory-storage.js` with a fault switch and a fake clock, `memory-realtime.js`, `memory-identity.js`). One contract file per port in `tests/contract/` runs the same cases against the in-memory implementation in `test:unit` and against real Postgres and the real WorkOS adapter in Docker (`tests/stack/contracts.test.js`). Handler tests start `createApp` on 127.0.0.1 inside the test process. No mocking library.
- **A fake WorkOS (P2-E3):** a small HTTP service in the test stack (`tests/helpers/fake-workos.js`) implements the WorkOS calls we use; the app reaches it through its configured base URL. One opt-in test against a real WorkOS staging environment (`npm run test:workos`, keys from `.env`) checks that the fake has not drifted; `npm test` never calls the real WorkOS. Google sign-in end-to-end stays a manual check.
- **Prior tests are frozen by git (P3-S2, P4-D7d, P5-D6):**
  - prior-tests-unchanged (a unit test; Phase 2f replaced it, see the note below): the Phase 1-2 test files must equal commit `296990d`, with no exceptions.
  - phase4-tests-unchanged (a unit test; replaced the same way): every file in `tests/` that existed at `91fe0fd` (the last commit before Phase 5) must be unchanged, except an allow-list that names the kind of change (deleted, modified with a reason, floors that may only rise); the `package.json` scripts are unchanged; the Phase 5 characterization tests (`golden-shapes.test.js`, `key-pins.test.js`) are pinned by sha256.
  - Both use `git diff --diff-filter=DMRT` against the baseline: a deleted, modified, renamed or type-changed prior file fails; an added file is allowed.
  - No test file may skip, mark todo or run only some tests (one named exception, the opt-in staging test).
  - Note (2026-12-01, P2-F2): both guards are replaced by `tests/unit/tests-frozen.test.js`, with baseline `2d8e5d7` and the same rules.
- **Count floors (P4-D7d 7d-5):** `tests/run.js` reads each group's summary and fails the run when a group runs fewer tests than its floor in `tests/test-counts.json` (unit 227, docs 2, api 99, load 3, stack 38 at the end of Phase 5), or reports a failure, a skip or a todo. The floors only rise.
- **Clean checkout:** `tests/stack/clean-checkout.test.js` and the clone-mode deploy test clone the committed repository and run there.

## Alternatives Considered
Final (P3-D4 and P3-S2, confirmed 2026-11-17; P4-D7d, confirmed 2026-11-19; P3-A, P5-D6, P5-D7 as confirmed):
- **Per-test mocks or stubs as the default** (sinon, `mock.method`) (P3-D4 4B). Exact control of each call, but every test re-describes how the database behaves, tests break when call shapes change, and drift from Postgres is invisible.
- **Testcontainers** (4C). Closest to production, but needs Docker and seconds per container for the unit suite.
- **Hand-made request and response objects, or a request-injection library,** instead of loopback. Fragile and skips Express's real request handling; or a new dependency.
- **New Docker tests in a separate folder, leaving the guard as it was** (P3-S2 b). The guard unchanged, but the plan's paths change and the runner gets one more group.
- **An exception list in the Phase 1-2 guard; moving its baseline** (P4-D7d 7d-1). Invites exceptions; weakens the proof (rejected 3-0).
- **Keep old port methods so old tests run unchanged** (7d-2 ii). Dead code kept for tests.
- **Review only instead of a second guard** (7d-3 ii); **count floors only, or freeze the runner only** (7d-5 a, b). No mechanical check; or a check that lives in the runner it guards, or one that misses an approved change that still drops tests.
- **Freeze the Phase 4 tests at the end of Phase 5** (P5-D6 B); **merge the Phase 1-2 guard into the new one.** The Phase 4 tests unguarded while the handlers move; or a change to a file frozen with no exceptions.
- **Make the full suite faster or run Docker tests only on demand** (P3-A; P5-D7 B). One fast command, but it touches the timing-sensitive tests the freeze protects; or the acceptance criteria are no longer proven on every full run.

Confirmed by the architect on 2026-11-24 (P2-S2, P2-E3):
- **A hand-written Engine.IO client in the tests** (P2-S2). No dependency, but fragile, and it would test our own reimplementation instead of the library.
- **`promtool` installed on the host** (P2-S2). An extra install step for a clean checkout.
- **The real WorkOS staging environment in every run** (P2-E3). No drift, but secrets in every checkout, network-dependent and flaky; breaks the clean-checkout rule.
- **An in-process mock of WorkOS inside the app** (P2-E3). The fastest, but it does not exercise the HTTP path and puts test seams into the app.

Item 7 (`node:test`) has no alternatives recorded in the log.

## Consequences
Final (P3-A, P3-D4, P3-S2, P4-D7d, P5-D6, P5-D7, as confirmed):
- **A green unit run proves nothing about the real infrastructure;** only the full `npm test` proves the acceptance criteria. The full run takes about 23.5 minutes (stack 16.5, load 6), and it runs before each commit that changes code the server runs.
- **Every new port method is written three times** (Postgres, the in-memory implementation, a contract case), and the contract cases cover only what someone wrote: timestamp precision, real locking, Socket.IO reconnects and ordering ties can still differ. The fault switch simulates "down" and "the next call fails", not slowness or hangs.
- **The guards check git, not behaviour:** they need the history that contains the baseline (a shallow clone fails with a clear message); added files in guarded folders are not checked; the text scans see literal patterns only.
- **Frozen tests constrain the design:** R6b reacts only to restores and R9 refreshes only on load and after a server-initiated disconnect, because frozen Phase 2 tests pin the older rules; the error envelope and a `level` on the list were not added (ADR 0012).
- **Two guard files, an allow-list and a floors file to maintain;** every approved change to a prior test is its own decision.

Confirmed by the architect on 2026-11-24 (Item 7, P2-S2, P2-E3):
- **Only what `node:test` provides:** no external test-framework features (Item 7).
- **The zero-test-dependency rule from Phase 1 is given up** for `socket.io-client`; `promtool` costs one image pull (P2-S2).
- **The fake WorkOS can drift from the real one,** and only the opt-in test notices, only when someone runs it; Google sign-in is never tested automatically (P2-E3).

**Revisit when** (final, as confirmed):
- bugs keep passing `test:unit` and failing only in Docker, or running only `test:unit` before a commit becomes a habit (P3-A);
- the contract run keeps finding gaps, or a failure mode the fault switch cannot express is needed daily, or the test environment forbids local ports (P3-D4);
- the full run passes 30 minutes, the stack group passes 20 minutes, or CI becomes the bottleneck (P5-D7);
- the frozen Phase 1-2 tests are retired or re-baselined, or a frozen file truly must change (its own decision) (P4-D7d);
- the runner or the `package.json` test scripts change (review that every prior group still runs) (P3-S2).

**Revisit when**, confirmed by the architect on 2026-11-24 (Item 7, P2-S2, P2-E3):
- the suite needs features `node:test` lacks, or CI is introduced (then run the opt-in WorkOS test there on every change, with stored secrets);
- the real-time mechanism changes (the Socket.IO client dependency goes with it);
- the opt-in WorkOS test fails while the default suite passes (the fake drifted).
