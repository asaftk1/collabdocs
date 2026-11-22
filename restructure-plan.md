# Folder restructure by layer: analysis and plan (READ-ONLY, for the architect's review)

Date: 2026-11-22. Baseline: branch `CollabDoc` at `6057899` (Phase 4 done, UI side task done). Nothing was moved, edited or staged. No tests and no Docker commands were run.

## 0. The finding that decides most of this

**The two test guards pin most of the current paths.**

- `tests/unit/prior-tests-unchanged.test.js` freezes every Phase 1-2 file in `tests/api`, `tests/stack`, `tests/load`, `tests/docs`, `tests/helpers`, `tests/workos` and `tests/compose.test.yml` against `296990d`. There are **no exceptions** (P3-C), and P4-D7d 7d-1 says each frozen file that must change is **its own recorded decision**. Re-baselining was rejected 3-0 (7d-1 (iii), "weakens AC7").
- `tests/unit/phase3-tests-unchanged.test.js` freezes **every** test file that existed at `d651e63`, plus `tests/run.js` and the `package.json` `scripts`. Only the allow-list may change.
- Both guards run `git diff --no-renames --diff-filter=DMRT`. A `git mv` of a guarded test file shows up as **D** (deleted), so the guard fails even when the content is byte-identical.

The frozen Phase 1-2 tests hard-code these paths, so **none of them can move without a 7d-1 decision**:

| Pinned path | Pinned by (frozen against `296990d`) |
|---|---|
| `server.js` at the project root | `tests/api/crud.test.js:124`, `tests/api/observability.test.js:28` (spawn `node server.js`) |
| `public/` | `tests/api/ui-login.test.js:12`, `tests/helpers/editor.js:21` |
| `docker-compose.yml`, `tests/compose.test.yml` at their paths; the project root as the Compose dir | `tests/helpers/compose.js:6,17` |
| `tests/helpers/fake-workos.js` | `tests/compose.test.yml:22` |
| `scripts/backup.sh` | `tests/stack/backup.test.js:25` (mounts the host path) |
| `monitoring/` (`rules.test.yml`) | `tests/stack/monitoring.test.js:60` |
| `scripts/workos-hash.js` | `tests/workos/staging.test.js:15`, `tests/workos/linking-check.js:15` |
| `README.md` at the root, with a deploy block that runs `docker compose` at the root | `tests/stack/deploy.test.js:20` |
| `architecture-decisions.md` at the root | `tests/docs/sla.test.js:14` |
| the backup service's container path `/scripts/wipe-data.sh` | `tests/stack/wipe.test.js:21` (only the container path is pinned; the host path is set in `docker-compose.yml`) |

**No frozen Phase 1-2 test requires anything under `src/`.** The `src/` paths are pinned only by Phase 3 tests, which can change with approval plus an allow-list entry, and by Phase 4 tests, which are not frozen yet. **`src/` is the one place where a layer restructure can happen without touching a Phase 1-2 frozen file.** That shapes the options below.

---

## 1. Current structure and how it maps to the phases

```
CollabDocs/
  server.js                 P3-D5 composition root (P0-9 file, rewritten in P3)
  Dockerfile, .dockerignore P1-D4 reproducibility; COPY src (P3-D6)
  docker-compose.yml        P1-D1/D3/D4, P2-D3 (redis), P2-D4 (monitoring), P2-E1
  nginx/                    P1-D1 edge; P2-D2b and P4-D7c rate limits
  db/migrations/001-005     P1-D2 (001), P2 (002, 003, 004 for 2e), P4-D7b (005)
  scripts/                  init-schema.js (P1 item 8C), backup.sh (P1 item 4C/9),
                            wipe-data.sh (P2-E13), workos-hash.js (P2-E11, kept until decided)
  monitoring/               P2-D4 Prometheus, Alertmanager, Grafana as code
  public/                   presentation: P0-4 pages, P2 login, P4 share/history, UI-D1 app.css
  src/
    app.js                  P3-D5 createApp(deps), P3-D3 pipeline         (web layer)
    http/middleware/ (5)    P3-D3, P3-C; P4-D7c error mapper              (web layer)
    http/routes/ (3)        P3-D6                                         (web layer)
    realtime/handlers.js    P3-D2                                         (web layer)
    errors.js, log.js       P3-D3                                         (cross-cutting)
    ids.js                  P3-S4                                         (web, cross-cutting)
    ports/ (3, JSDoc only)  P3-D1/D2; P4-D7b                              (abstraction)
    adapters/ (5)           P3-D2; the only library imports               (adapters)
    domain/ (6)             P4-D7a                                        (domain)
  tests/                    grouped by type (P3-A split): unit, docs, api, load, stack,
                            contract, fakes, helpers, workos; run.js + test-counts.json (P4-D7d)
  *.md                      the decision log, phase plans/handoffs/summaries, README, design-standards
```

The tree already follows layers (P3-D6, "layers as folders"), but as **five sibling folders inside `src/`** plus root-level deploy files. It is not grouped into the three buckets you asked for.

**Two facts the restructure has to respect:**
- `src/adapters/postgres.js:6` requires `../errors` (`StorageUnavailableError`). P3-D6 calls `errors.js` "web layer, cross-cutting", so today **an adapter depends on a web-layer file**. Wherever `errors.js` goes, it must stay reachable from the adapters without an upward dependency.
- Nothing requires `src/ports/*`. The ports are JSDoc documentation; only test comments name them.

---

## 2. Options for the target layout

### Option 1: map, don't move
Keep the tree. Record the layer of every path, which is P3-D6's table extended with Platform, Generic infrastructure and Domain, in the decision log and in the diagram's subgraph titles. Optionally add a manifest test that fails on a `src/` file with no assigned layer.
- **Advantages:** zero risk; no guard, contract or test touched; done in an hour.
- **Disadvantages:** the three buckets show only in the docs, not in the tree, so the request is met only on paper.
- **Effort:** 0 files moved; 1 doc section edited (+1 new test if the manifest is wanted).
- **Risk:** none.

### Option 2: restructure `src/` by layer; the root deploy files are the Platform layer (recommended)
```
CollabDocs/
  server.js            composition root (pinned, stays)
  public/              presentation (pinned, stays)
  Dockerfile, docker-compose.yml, nginx/, db/, scripts/, monitoring/   = Platform layer (stay)
  src/
    domain/            Domain layer (unchanged, 6 files)
    infrastructure/    Generic infrastructure
      ports/           (3) the interfaces (Phase 3 abstraction)
      adapters/        (5) Postgres, Socket.IO, Redis, WorkOS, Prometheus (Phase 2 capabilities)
      errors.js        typed errors (adapters already depend on it)
      log.js
    web/               4th folder: the web layer that drives the domain (Phase 5 use cases will sit next to it)
      app.js
      http/middleware/ (5), http/routes/ (3)
      realtime/handlers.js
      ids.js
  tests/               unchanged layout (by test type)
```
- **Advantages:** inside `src/` the tree shows the layers with names close to the course buckets. No Phase 1-2 frozen file changes. `Dockerfile` (`COPY src`) and every deploy path stay the same. Moving `app.js`, `http/` and `realtime/` together keeps their requires to each other. `errors.js` sitting next to `adapters/` keeps `postgres.js:6` (`../errors`) unchanged and removes the adapter-to-web dependency. Phase 5 `src/application/` slots in next to the others.
- **Disadvantages:** the Platform layer is a set of root folders, not one folder. Pinned paths are the reason. A 4th folder (`web/`) is needed because the web layer fits none of the three buckets. About 15 Phase 3 test files change (path-only requires), each needing an allow-list entry. Five Phase 3 test comments that name old paths go stale, because editing them would also need allow-list entries.
- **Effort:** 21 files moved (`src/domain/` stays). About 25 require lines in `src/` and `server.js`, about 30 lines in 15 Phase 3 test files, 3 lines in 3 Phase 4 tests, the guard's allow-list, and the doc updates (diagram, P3-D6, README:191).
- **Risk:** low to medium. A missed require fails `npm run test:unit` at once (1 s). The Docker image is unaffected (`COPY src`).

### Option 3: three top-level folders, including the deploy files
```
platform/  Dockerfile, nginx/, db/, scripts/, monitoring/, (server.js?)
infrastructure/  ports/, adapters/, errors.js, log.js
domain/
web/ or app/  app.js, http/, realtime/, public/
docker-compose.yml, README.md, *.md   (must stay at root: docker compose runs there)
```
- **Advantages:** matches the request literally at the root.
- **Disadvantages:** changes **at least 9 frozen Phase 1-2 tests** (`crud`, `observability`, `ui-login`, `helpers/editor`, `backup`, `monitoring`, both `workos` files, plus `helpers/compose` if Compose moves). Under 7d-1 each one is its own decision, and AC7's "unchanged since 296990d" proof is gone. It also needs a new `COPY` layout in the `Dockerfile`, a `build.dockerfile` in Compose, new volume paths for nginx and monitoring, the README deploy block, and `.dockerignore`. `docker-compose.yml` cannot really leave the root unless every operator command gets `-f`.
- **Effort:** about 50 files moved; about 80 references; 9+ frozen-test decisions.
- **Risk:** high. Deploy, clean-checkout, backup and monitoring stack tests are the only proof, and they take about 24 min.

### Option 4: npm workspaces (`packages/domain`, `packages/infrastructure`, ...)
- **Advantages:** package boundaries enforce the dependency rule through `package.json` dependencies.
- **Disadvantages:** a multi-package `Dockerfile` and lockfile, frozen `package.json` scripts, every frozen test path. It is far more than one small app needs (P3-D6 already notes the tree "heavier than the code").
- **Effort/risk:** the largest. Not recommended; listed so the record shows it was weighed.

### Recommendation: Option 2
It is the only option that puts the layers into the folder tree without breaking a frozen Phase 1-2 test or the AC7 proof. It also fixes a real smell: today an adapter imports a web-layer file. The Platform layer stays as the root deploy folders. That is honest, because those files *are* the platform (Compose runs them at the root), and the decision log and diagram can name them as one layer.

**Timing:** do it **right before the Phase 5 test baseline is set**. P4-D7d's "Revisit when" already says Phase 5 freezes the Phase 4 tests at a new commit and empties the allow-lists. If the move commit *is* that baseline, the 15 Phase 3 path-only changes need no long-lived allow-list entries. Doing it now also works. It just adds the entries to the current allow-list first. See open question 1.

---

## 3. Full mapping table (Option 2)

| Current path | Layer | New path | Created by |
|---|---|---|---|
| `src/domain/*.js` (6) | Domain | unchanged | P4-D7a |
| `src/ports/storage.js`, `realtime.js`, `identity.js` | Generic infra (abstraction) | `src/infrastructure/ports/` | P3-D1, P3-D2; P4-D7b |
| `src/adapters/postgres.js`, `socketio.js`, `redis-fanout.js`, `workos.js`, `prometheus.js` | Generic infra (adapters over Phase 2 off-the-shelf) | `src/infrastructure/adapters/` | P3-D2 over P1-D2, P2-D3, P2-E1, P2-D4 |
| `src/errors.js` | Generic infra (cross-cutting) | `src/infrastructure/errors.js` | P3-D3 |
| `src/log.js` | Generic infra (cross-cutting) | `src/infrastructure/log.js` | P3-D3, P1-D5 |
| `src/app.js` | Web | `src/web/app.js` | P3-D5 |
| `src/http/middleware/*` (5) | Web | `src/web/http/middleware/` | P3-D3, P3-C, P4-D7c |
| `src/http/routes/*` (3) | Web | `src/web/http/routes/` | P3-D6, P4-D7c |
| `src/realtime/handlers.js` | Web | `src/web/realtime/handlers.js` | P3-D2, P4-D7c |
| `src/ids.js` | Web | `src/web/ids.js` | P3-S4 |
| `server.js` | Composition root | unchanged (pinned) | P3-D5 |
| `public/*` | Presentation | unchanged (pinned) | P0-4, P2, P4-D7c, UI-D1 |
| `Dockerfile`, `.dockerignore` | Platform | unchanged | P1-D4, P3-D6 |
| `docker-compose.yml` | Platform | unchanged (pinned) | P1-D1/D3/D4, P2 |
| `nginx/` | Platform (edge) | unchanged | P1-D1, P1 item 2B |
| `db/migrations/` | Platform (data) | unchanged | P1-D2 ... P4-D7b |
| `scripts/init-schema.js`, `backup.sh`, `wipe-data.sh` | Platform (operations) | unchanged (`backup.sh` pinned) | P1 items 8C, 4C, 9; P2-E13 |
| `scripts/workos-hash.js` | Generic infra tooling (2e leftover) | unchanged (pinned; kept until you decide) | P2-E11 |
| `monitoring/` | Platform (observability) | unchanged (pinned) | P2-D4 |
| `tests/**` | Test only | unchanged (by type) | P3-A, P3-D4, P4-D7d |
| `*.md` docs | Docs | unchanged (root) | HowToWork |
| `data/` (untracked, gitignored, 1 JSON file) | Phase 0 leftover (P0-2 file storage) | delete by hand (your call; not tracked, so no git change) | P0-2 |

---

## 4. References that must change (Option 2)

**Runtime code**
- `server.js:9-16`: 8 requires (`./src/app` -> `./src/web/app`, `./src/log` -> `./src/infrastructure/log`, `./src/adapters/*` -> `./src/infrastructure/adapters/*`, `./src/realtime/handlers` -> `./src/web/realtime/handlers`). `server.js:27` `staticDir` is unchanged.
- `src/web/http/middleware/error-mapper.js:1-2`: `../../errors` -> `../../../infrastructure/errors`; `../../domain/errors` -> `../../../domain/errors`
- `src/web/http/middleware/require-json.js:1`, `session.js:2`: errors path (+1 level)
- `src/web/http/routes/docs.js:2,6,7`: errors and domain paths (+1 level). `:5` `../../ids` is unchanged.
- `src/web/http/routes/auth.js:2`: errors path
- `src/web/realtime/handlers.js:4,7,8,9`: errors and domain paths. `:5,6` are unchanged.
- `src/web/app.js:2-9`: unchanged (it moves together with `http/`)
- `src/infrastructure/adapters/postgres.js:6` `../errors`: unchanged
- `Dockerfile`, Compose, nginx, monitoring, scripts: **unchanged**

**Phase 3 tests (frozen at `d651e63`; each needs an allow-list entry, "path-only change, same claim")**
- `tests/unit/architecture.test.js:23-28,30,52,53,57,97,105`: the library-to-file map, `fetchSite`, `./src/app`, `src/http/routes`
- `tests/unit/middleware.test.js:8-10`
- `tests/unit/public-collision.test.js:9-10`
- `tests/unit/workos-adapter.test.js:9,119`
- `tests/unit/metrics.test.js:8`
- `tests/unit/contracts.test.js:8` (already allow-listed for a Phase 4 reason; its reason text grows)
- `tests/fakes/test-app.js:5,6,10`
- `tests/fakes/memory-storage.js:17` (already allow-listed)
- `tests/contract/sessions.contract.js:6`, `users.contract.js:5`, `documents.contract.js:9,234` (the last one already allow-listed)
- `tests/contract/postgres.run.js:6`, `workos.run.js:4`
- Comment-only, best left stale: `tests/unit/realtime-handlers.test.js:1`, `tests/fakes/memory-identity.js:1`, `memory-realtime.js:1-2`, `tests/contract/identity.contract.js:1`, `tests/stack/contracts.test.js:3,32`

**Phase 4 tests (not frozen; changed freely, shown in the diff)**
- `tests/unit/domain-boundary.test.js:85-86`: `listJs('src/http')`, `listJs('src/realtime')`, `src/realtime/handlers.js` -> `src/web/...`. **This is check (4), the AC3 heuristic.** If it still scanned the old paths it would scan nothing. Line 86 has a self-check, so it would fail loudly rather than pass silently, but this needs a mutation check after the move.
- `tests/unit/metrics-phase4.test.js:5`; `tests/contract/postgres-lock.run.js:12`
- `tests/unit/phase3-tests-unchanged.test.js:18-26`: the allow-list itself

**Unchanged:** `package.json` (`main` absent, scripts are by test type), `tests/run.js`, `tests/helpers/*`, `.dockerignore`, `.gitignore`.

**Docs**
- `architecture-decisions.md`: the diagram's subgraph titles (`Web layer: src/app.js, src/http, src/realtime`, `src/ports`, `src/adapters`), the legend, and a P3-D6 amendment (or a new decision, see section 8)
- `README.md:191`
- `phase4-summary.md` section 3 and section 6 (`src/adapters/`, `src/domain/`). The older summaries and plans are history: leave them.
- `HowToWork.md` `current_phase` names `src/ports/`, `src/adapters/` etc. That is your file: I only flag it, I never stage or edit it.

---

## 5. Contract and test impact

- **External contracts:** none change. The document shape, C1-C15, the auth status order, R1-R9, socket payloads, metrics and the image's runtime behaviour are all the same, because only module paths inside the image move.
- **Layering rules:** "libraries only in adapters" is kept (the folder becomes `src/infrastructure/adapters/`); `server.js` stays the only composition root; `createApp(deps)` is unchanged. The *wording* of these rules in `phase3-summary.md` section 6 and `phase4-summary.md` section 6 names `src/adapters/`, so they need a path update. That is a stability-list wording change, which needs your approval.
- **Needs your approval:**
  1. About 15 Phase 3 test files: path-only edits, each an allow-list entry in `phase3-tests-unchanged.test.js`, with the mapping "old path -> new path, claim unchanged". This is the 7d-2 process.
  2. Editing the allow-list (a Phase 4 guard file).
  3. **No Phase 1-2 frozen file changes** under Option 2, so no 7d-1 decision is needed. Option 3 would need one per file (at least 9).
- **Test meaning:** every AC test keeps its meaning. The architecture scan and the domain-boundary check (4) must be re-proved by mutation checks after the move, because their *paths* are what they guard.
- **Count floors:** unchanged (no test added or removed under Option 2 unless you pick the layer check).

---

## 6. Layering enforcement (optional)

After Option 2 the rules become folder rules:
1. `src/domain/` imports nothing outside itself (**already enforced**, `domain-boundary.test.js`)
2. `src/infrastructure/` imports nothing from `src/web/` or `src/domain/` (**new**; today it is true but only claimed, P4-D7a/7b-1)
3. libraries only in `src/infrastructure/adapters/` (Express only in `src/web/app.js`) (**already enforced**, `architecture.test.js`)

A cheap check is one new test file, `tests/unit/layer-rules.test.js`. It reuses the same text scan (literal relative `require` paths only), takes about 20 lines and raises the unit floor by 1. P4-D7a's "Revisit when" says to merge the import rules into one file when another layer gets its own rule. That merge belongs to Phase 5, so for now this is **an option only**.

---

## 7. Execution plan (Option 2), each step with a check and a rollback

All moves use `git mv` so history follows. Stage by explicit path only, using `-f` when needed (the parent `.gitignore` starts with `*`). Never stage `.env`, `backups/`, `HowToWork.md`, `phases0-1-study-guide.md`, `.vscode/`. Nothing is committed until you say so.

| # | Step | Check | Rollback |
|---|---|---|---|
| 0 | Approve: the option, the allow-list entries, the decision text (section 8) | - | - |
| 1 | `git mv src/ports src/adapters src/errors.js src/log.js` -> `src/infrastructure/`; fix `server.js` and the web-file requires to them | each moved module loads: `node -e "require('./src/infrastructure/adapters/postgres')"` (the unit suite fails until step 3 by design) | `git mv` back, `git checkout -- <files>` (no `reset --hard`) |
| 2 | `git mv src/app.js src/http src/realtime src/ids.js` -> `src/web/`; fix the domain and errors paths | each moved module loads with `node -e "require(...)"` | `git mv` back, `git checkout -- <files>` |
| 3 | Edit the 15 Phase 3 test files (paths only), 3 Phase 4 tests, and the allow-list with reasons | `npm run test:unit`: all 134 pass, both guards pass | `git checkout -- tests/` |
| 4 | Mutation checks: (a) put a `require('pg')` in a web file -> `architecture.test` fails; (b) put a level name in `src/web/http/routes/docs.js` -> `domain-boundary` check (4) fails; (c) delete `src/web/realtime/` temporarily -> check (4) self-check fails; restore each | each fails, then passes after restore | restore the file |
| 5 | (optional) `tests/unit/layer-rules.test.js` + floor +1, with a mutation check | `npm run test:unit` | delete the new file, revert the floor |
| 6 | Docs: diagram subgraph titles, P3-D6 amendment / new decision, README:191, `phase4-summary.md` path wording (whole files output, per HowToWork) | Mermaid renders; `npm run test:docs` | `git checkout -- <doc>` |
| 7 | `DEPLOY_SOURCE=worktree npm test` once (about 24 min, test stacks only) | exit 0, floors held | fix forward or revert steps 1-6 |
| 8 | Show `git status` and `git diff --cached --stat`; commit only on your word; then rerun the clone-mode deploy test and the clean-checkout test and report | both pass on the committed state | `git revert <commit>` (no force-push) |

---

## 8. Open questions (few and concrete)

1. **Timing:** do it now as a side task (the allow-list grows by about 13 entries), or as the step just before the Phase 5 test baseline (the move commit becomes the baseline, no lasting entries)? My recommendation: before the Phase 5 baseline.
2. **The 4th folder:** is `src/web/` (app, http, realtime) acceptable as a 4th group, or do you want it under `src/infrastructure/` as a "driving adapter" (hexagonal view)? I recommend a separate `web/`, because it is the layer that calls the domain and Phase 5 puts use cases between them.
3. **Ports:** under `src/infrastructure/ports/` (recommended; the Phase 3 abstraction over Phase 2 capabilities), or a separate `src/abstraction/` so the tree matches the diagram's subgraph names one to one?
4. **The layer-rules test** (section 6): add it now, or leave it to Phase 5's merge of import rules?

---

## 9. DRAFT decision-log entry (not written into `architecture-decisions.md`)

## P4-S? / UI-?: Source tree grouped by layer (amends P3-D6). **DRAFT, not approved**

- **Choice (DRAFT):** `src/` is grouped into `src/domain/` (unchanged), `src/infrastructure/` (`ports/`, `adapters/`, `errors.js`, `log.js`) and `src/web/` (`app.js`, `http/`, `realtime/`, `ids.js`). The Platform layer is the root deploy folders, which stay where they are: `Dockerfile`, `docker-compose.yml`, `nginx/`, `db/`, `scripts/`, `monitoring/`. `server.js` (composition root), `public/` (presentation), `tests/` (by type) and the docs stay at the root.
- **Why (DRAFT):** the tree shows the layers the course built (P3-D6's own "Revisit when: Phase 4 adds a domain layer ... the tree is updated"). It moves the typed errors out of the web layer, so adapters no longer depend on it (`postgres.js` -> `errors.js`). It keeps AC7: the paths that frozen Phase 1-2 tests pin (`server.js`, `public/`, `scripts/backup.sh`, `monitoring/`, `docker-compose.yml`, `README.md`, `architecture-decisions.md`) do not move, so `296990d` still proves those tests unchanged (P4-D7d 7d-1). The image is unchanged (`COPY src`).
- **Considered (DRAFT):**
  - map only, no move: zero risk; the layers show only in the docs;
  - `src/` by layer (chosen): layers visible, no frozen Phase 1-2 file touched; about 15 Phase 3 tests change paths with allow-list entries;
  - three top-level folders including deploy files: matches the request literally; changes 9+ frozen Phase 1-2 tests (each its own 7d-1 decision), Dockerfile, Compose and README deploy block;
  - npm workspaces: boundaries enforced by packages; far more structure than one small app needs.
- **Tradeoff (DRAFT):** the Platform layer is several root folders, not one; a 4th group (`web/`) exists beside the three requested; about 15 Phase 3 test files change (path only) and five test comments name old paths; the stability-list wording "libraries only in `src/adapters/`" becomes `src/infrastructure/adapters/`.
- **Revisit when (DRAFT):** the frozen Phase 1-2 tests are retired or re-baselined (then `platform/` as one top-level folder becomes possible); Phase 5 adds `src/application/` (use cases) and merges the import rules into one test; the project moves to TypeScript or workspaces; a folder ends up holding one small file (merge).
