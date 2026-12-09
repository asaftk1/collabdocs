# CollabDocs: Architecture Decisions (running log)

Single source of truth for architecture decisions, organized by phase (layer). Every decision is recorded in the 5-field format: **Choice, Why, Considered, Tradeoff, Revisit when.**

How to read the status markers:
- **Phase 1 decisions D1-D5 and D2b** were approved by the Software Architect in the Phase 1 log. Their Choice, Why, Considered and Tradeoff text is carried over from that log with nothing dropped; it was only re-sorted into the 5 fields. The **spec-step choices** are also approved, but their original table gave one cell per item, so some Why and Tradeoff lines there were written by the agent and are marked DRAFT.
- **Phase 0 decisions** are taken from `phase0.md` section 7 ("Key decisions and why"). Only Choice and Why come from that source. Their Considered and Tradeoff text is **DRAFT**, written by the agent from those Why lines.
- **Every "Revisit when" line is DRAFT** until the Software Architect confirms it can explain it. A DRAFT line is not a decision.
- Material that was in the old Phase 1 log but does not fit one of the 5 fields (deferred items, the "15 developers vs 1" note, the explicit Phase 2 deferrals) is kept under the field it belongs to and labelled as carried over.

---

# Architecture diagram (cumulative)

**Current state: as-built Phase 0 + 1 + 2 (including 2e and 2f) + 3 + 4 + 5 (Phase 6 changed no runtime). STATUS: approved by the Software Architect as drawn, including the four differences listed below the legend (2f-6, 2026-12-03). The previous approved diagram (Phase 0-5, 2026-11-23) is in git history at commit `ca42573`.** It parses and renders with Mermaid 10.9.1 (checked 2026-12-03 with `@mermaid-js/mermaid-cli` 10.9.1: 44 nodes, 58 edges, 11 subgraphs). It was written from the code at `9d4e874` (the 2f-5 follow-up), starting from the 2f target of `phase2f-plan.md` section 9; the differences from that target are listed below the legend.

```mermaid
flowchart TB
  user([User])
  operator([Operator])

  subgraph PRES["Presentation layer: browser"]
    login["login.html<br/>Sign in or create an account<br/>Continue with Google"]
    idx["index.html<br/>documents list (own + shared, from the API)<br/>create, log out"]
    doc["doc.html<br/>CodeMirror 6 editor on a Yjs document<br/>sync + updates over the socket, no autosave PUT<br/>save status: Saved only on a covering saved event (10 s timeout)<br/>banners: too_large, compacted, frozen, forbidden (R7),<br/>gone (R8), restored (generic text), localcopy<br/>R9 Viewer read-only via access/me"]
    bundle["public/vendor/editor.bundle.js<br/>Yjs, CodeMirror 6, y-codemirror.next,<br/>y-indexeddb; 374.7 KB of 600 KB, sha256-tested<br/>built by tools/editor-bundle (one-off)"]
    idb[("IndexedDB<br/>local copy per user and document:<br/>unsynced updates survive a tab close;<br/>cleared on logout, delete, gone")]
    share["share.html<br/>owner: access list, grant,<br/>change level, remove"]
    hist["history.html<br/>Owner, Editor: revisions,<br/>view, restore (version seen)"]
    css["app.css<br/>design tokens, shared components<br/>linked by every page<br/>(rules: design-standards.md)"]
  end

  subgraph EXT["External identity (SaaS, HTTPS)"]
    workos["WorkOS AuthKit<br/>hosted sign-in page, users"]
    google["Google OAuth"]
  end

  subgraph EDGE["Edge layer: Docker Compose, one host"]
    nginx["nginx 1.27<br/>reverse proxy, passive failover, WebSocket<br/>rate limits: login, callback<br/>+ PUT /api/docs/*/access: 10/min per session (429)"]
  end

  subgraph APP["Application: app1 + app2 (same image, Node 22, stateless; mem_limit 2560m)"]
    root["server.js: composition root<br/>builds adapters, createApplication,<br/>AuthService, real-time handlers,<br/>createApp(deps); 60 s sweep timer"]
    subgraph WEB["Web layer: src/web (app.js, http, realtime)"]
      mw["Middleware pipeline 1-6<br/>route() passes ApplicationError<br/>6 error mapper: one table, DomainError<br/>+ ApplicationError codes (bodies unchanged);<br/>sets saveConflict"]
      routes["Route handlers: input-format checks,<br/>one call (use case or AuthService),<br/>return the output; no repository"]
      rth["Real-time handlers<br/>handshake, join (U14), sync (U16), update (U17)<br/>(edit right stored at join, size caps)<br/>persist loop (collab-loop.js): staggered 1 s tick<br/>per open document, 60 s idle release, dirty-bytes cap,<br/>flush on SIGTERM; sweep: sessions, then U15"]
    end
    subgraph APL["Application layer: src/application (imports application, domain, node:crypto only)"]
      uc["Use cases U1-U15 (index.js: createApplication)<br/>+ U16 Sync, U17 ApplyUpdate, U18 Persist, U19 Release<br/>(collab.js: open, flush, replace, compaction)<br/>U4 PUT and U13 restore: flush, then replace<br/>in one write<br/>plain input; load, ask the domain, save,<br/>pull events after the write resolved"]
      map["mappers.js<br/>6 response DTOs"]
      disp["dispatcher.js<br/>event to effect: saved broadcast,<br/>disconnectFromDoc; a failed effect<br/>logged, counted kind unhandled"]
      aerr["errors.js<br/>ApplicationError: not_found,<br/>revision_not_found, conflict"]
    end
    subgraph DOM["Domain layer: src/domain (no imports outside, no globals)"]
      dagg["Document aggregate (root)<br/>title, content, version, owner,<br/>grants (max 50), revision summary<br/>can(), save, share, unshare, leave,<br/>restore, delete, toRecord<br/>+ persistLive (PL-3), MAX_CONTENT_BYTES 102,400"]
      ragg["Revision aggregate<br/>append-only, (document, number)"]
      dvo["Title, AccessLevel (value objects)<br/>7 domain events (pulled by use cases<br/>after the write resolved)<br/>DomainError (13 codes)"]
    end
    subgraph PORTS["Abstraction layer: src/infrastructure/ports (plain data)"]
      repo["Document / Revision / Session / User<br/>repositories: load, saveContent (+ ydoc, generation),<br/>loadCollab, compact, changeAccess, listForUser, ..."]
      gw["RealtimeGateway<br/>+ disconnectFromDoc<br/>+ clusterMemberCount, broadcastLocalToDoc,<br/>broadcastUpdateToDoc (binary)"]
      collab["CollabEngine (collab.js)<br/>seed, open, close, sync, apply, snapshot,<br/>mergeStored, replaceText, openCount, openBytes"]
      idp["IdentityProvider"]
    end
    authsvc["src/infrastructure/auth-service.js<br/>AuthService: login state, callback<br/>(creates our session row), logout, me"]
    subgraph ADP["Adapters: src/infrastructure/adapters (the only library imports)"]
      pga["postgres.js<br/>pg Pool, max 20 per replica<br/>one-statement save (CTE), + ydoc,<br/>compare-and-set on version<br/>grant changes: FOR UPDATE"]
      sio["socketio.js<br/>rooms per document, document + user,<br/>and session; lower-case document ids"]
      rfo["redis-fanout.js<br/>soft dependency<br/>+ carries binary updates (spike S1)"]
      yja["yjs.js (new)<br/>merged Yjs doc per open document,<br/>update cap 262,144 B, text pre-check 102,400 B,<br/>merge, deterministic seed (by generation)<br/>the only file importing yjs"]
      wos["workos.js"]
      pma["prometheus.js<br/>+ doc_save_conflicts_total{shared}<br/>+ db_pool_waiting<br/>+ collab metrics (updates, persists, CAS retries,<br/>frozen, compaction, resync, rejected, bytes)"]
    end
  end

  subgraph DATA["Data layer"]
    pg[("PostgreSQL 16<br/>documents + title CHECK, summary columns<br/>+ ydoc bytea (merged Yjs state), generation<br/>+ document_access, + revisions<br/>users, sessions")]
    redis[("Redis 7<br/>pub/sub only")]
  end

  subgraph OPS["Operations"]
    schema["schema (one-shot)<br/>migrations 001-006<br/>005: title pre-check, backfill<br/>006: documents.ydoc, generation"]
    backup["backup<br/>hourly pg_dump, 24 hourly + 7 daily"]
    wipe["wipe-data.sh<br/>+ document_access, revisions"]
    dumps[/"BACKUP_DIR"/]
    prom["Prometheus + alerts<br/>(4 rules, + CollabPersistFailing)"]
    am["Alertmanager"]
    graf["Grafana"]
  end

  user --> login
  user --> idx
  user --> doc
  user --> share
  user --> hist
  user -- "HTTPS: hosted sign-in" --> workos
  workos -- "OAuth 2.0" --> google
  login -- "HTTP: /api/auth/*" --> nginx
  idx -- "HTTP + cookie: /api/docs" --> nginx
  doc -- "HTTP + cookie: GET /api/docs/:id, auth/me, access/me<br/>WebSocket: join, sync, update (binary), saved (+ restored), reset" --> nginx
  doc -- "loads once" --> bundle
  doc -- "unsynced updates (local copy)" --> idb
  share -- "HTTP + cookie: /api/docs/:id/access" --> nginx
  hist -- "HTTP + cookie: /revisions, /restore" --> nginx
  nginx -- "HTTP, load-balanced" --> mw
  nginx -- "WebSocket, load-balanced" --> sio
  root -- "createApp(deps)" --> mw
  root -- "timer: sweep" --> rth
  mw --> routes
  mw -- "maps DomainError codes" --> dvo
  mw -- "maps ApplicationError codes" --> aerr
  routes -- "one call, plain input" --> uc
  routes -- "auth routes" --> authsvc
  rth -- "join: U14; sync: U16; update: U17;<br/>persist: U18; release: U19; sweep: U15" --> uc
  uc -- "load, ask, pull events" --> dagg
  uc -- "plain data" --> repo
  uc -- "open, sync, apply, snapshot, mergeStored,<br/>replaceText, seed (bytes only)" --> collab
  uc --> map
  uc -- "events + write result" --> disp
  disp -- "saved, disconnectFromDoc" --> gw
  uc -- "U15: disconnectLocal" --> gw
  authsvc --> idp
  authsvc -- "users, sessions, ping" --> repo
  authsvc -- "logout: disconnectSession" --> gw
  dagg -- "creates" --> ragg
  dagg --> dvo
  sio -- "events" --> rth
  rth -- "session sweep: disconnectLocal" --> gw
  rth -- "sessions: handshake, session sweep" --> repo
  repo -. "implemented by" .-> pga
  gw -. "implemented by" .-> sio
  collab -. "implemented by" .-> yja
  idp -. "implemented by" .-> wos
  sio -- "Socket.IO adapter: rooms, disconnects" --> rfo
  mw -- "metrics" --> pma
  pga -- "SQL" --> pg
  rfo -- "pub/sub" --> redis
  wos -- "HTTPS API" --> workos
  schema -- "SQL DDL at start" --> pg
  backup -- "pg_dump" --> pg
  backup --> dumps
  wipe -- "pg_dump, then TRUNCATE" --> pg
  wipe --> dumps
  operator -- "runs once" --> wipe
  prom -- "scrape /metrics/prometheus" --> mw
  prom --> am
  graf -- "PromQL" --> prom
  operator -- "127.0.0.1 only" --> graf

  classDef p0 fill:#e8f0fe,stroke:#4a6fa5,color:#000
  classDef p1 fill:#e6f4ea,stroke:#3b7d4f,color:#000
  classDef p2 fill:#fde8d7,stroke:#c0612b,color:#000
  classDef p2e fill:#efe4fb,stroke:#6b3fa0,color:#000
  classDef p3 fill:#d9f2ef,stroke:#00796b,stroke-width:2px,color:#000
  classDef p4 fill:#fde2e2,stroke:#b3261e,stroke-width:3px,color:#000
  classDef p0c fill:#e8f0fe,stroke:#b3261e,stroke-width:3px,stroke-dasharray:6 4,color:#000
  classDef p1c fill:#e6f4ea,stroke:#b3261e,stroke-width:3px,stroke-dasharray:6 4,color:#000
  classDef p2ec fill:#efe4fb,stroke:#b3261e,stroke-width:3px,stroke-dasharray:6 4,color:#000
  classDef p3c fill:#d9f2ef,stroke:#b3261e,stroke-width:3px,stroke-dasharray:6 4,color:#000
  classDef p5 fill:#ffffff,stroke:#000000,stroke-width:4px,color:#000
  classDef p3c5 fill:#d9f2ef,stroke:#000000,stroke-width:4px,stroke-dasharray:3 3,color:#000
  classDef p4c5 fill:#fde2e2,stroke:#000000,stroke-width:4px,stroke-dasharray:3 3,color:#000
  classDef ui fill:#fff5d6,stroke:#a36a00,stroke-width:3px,color:#000
  classDef p2f fill:#fce4f3,stroke:#a0136b,stroke-width:4px,color:#000
  classDef p0f fill:#e8f0fe,stroke:#a0136b,stroke-width:4px,stroke-dasharray:2 2,color:#000
  classDef p1f fill:#e6f4ea,stroke:#a0136b,stroke-width:4px,stroke-dasharray:2 2,color:#000
  classDef p3f fill:#d9f2ef,stroke:#a0136b,stroke-width:4px,stroke-dasharray:2 2,color:#000
  classDef p4f fill:#fde2e2,stroke:#a0136b,stroke-width:4px,stroke-dasharray:2 2,color:#000
  classDef p5f fill:#ffffff,stroke:#a0136b,stroke-width:4px,stroke-dasharray:2 2,color:#000
  class idx p0
  class login,redis,prom,am,graf,operator p2
  class workos,google p2e
  class backup,dumps p1
  class css ui
  class wipe p2ec
  class dvo p4c5
  class share,hist,ragg p4
  class wos,idp p3
  class map,disp,aerr,authsvc p5
  class mw,routes p3c5
  class nginx p1c
  class bundle,idb,collab,yja p2f
  class doc p0f
  class pg,schema p1f
  class repo,gw,pga,sio,pma,rfo,rth,root p3f
  class dagg p4f
  class uc p5f
```

**Legend:**
- Fill = the phase that built the component (2f: see below): blue Phase 0, green Phase 1, orange Phase 2 (2a-2d), purple 2e, teal Phase 3, red Phase 4. Red dashed border on an earlier fill = changed in Phase 4 (the "+" line in the node).
- **Phase 5: white fill with a thick black border = new in Phase 5** (the application layer and AuthService). **Thick black dashed border on an earlier fill = changed in Phase 5** (`server.js`, the middleware pipeline and error mapper, the route handlers, the real-time handlers, the domain events now pulled).
- Yellow = the UI look side task (2026-11-22): `public/app.css` (UI-D1, UI-D2). No arrows: every page links it.
- Dotted arrows "implemented by" = an interface (`src/infrastructure/ports/`) and its production adapter (P3-D2). Solid arrows = calls or protocols.
- **Layer rules, all checked by `tests/unit/layers.test.js` (P5-D5):** the domain imports nothing outside `src/domain/`; the application imports only `src/application/`, `src/domain/` and `node:crypto` (ports are injected); the web layer imports the application, `src/infrastructure/errors.js` and `log.js`, and from the domain only `errors.js`; infrastructure imports nothing from web, domain or application; only `server.js` imports adapters. Since Phase 5 no handler calls the domain or a document repository, and the effects of domain events come from the dispatcher (P5-D4); the session sweep, U15 and logout disconnect directly (no event behind them, P5-D4's list of effects without an event).
- **Differences from the approved Phase 5 target (`phase5-plan.md` section 10), all approved during the sub-phases:**
  - The sweep timer calls the real-time handlers, which run the session sweep and then U15 only after a successful session lookup (P5-D5 amendment D1a, P5-D1 amendment D2a): the edge "timer: U15" from `server.js` became "timer: sweep" to the real-time handlers, and "join: U14; sweep: U15" from them to the use cases. U15 returns how many sockets it disconnected; the handlers write the log lines.
  - `createApplication` lives in `src/application/index.js` (P5-D5 amendment A1), an eighth file; `realtime.js` makes nine counting `index.js`, which the node names.
  - AuthService also creates our session row (P5-D5 amendment C1) and does the logout `disconnectSession`; two edges the target did not draw (to the session repository with `ping`, and to the gateway).
  - `route()` lets `ApplicationError` through (P5-D3 amendment B1); a failed effect is counted as kind `unhandled` (P5-D4 amendment).
  - The real-time handlers keep the session repository for the handshake and the session sweep (D1a), drawn with its label.
- **Sub-phase 2f (2026-12-01 to 2026-12-03): pink fill with a thick magenta border = new in 2f** (the vendored editor bundle, the IndexedDB local copy, the `CollabEngine` port and the `yjs.js` adapter). **Thick magenta dashed border on an earlier fill = changed in 2f** (`doc.html`, `server.js`, the real-time handlers with the persist loop, the use cases, the Document aggregate, the repository and gateway ports, `postgres.js`, `socketio.js`, `redis-fanout.js`, `prometheus.js`, PostgreSQL, the schema job, Prometheus alerts).
- **Differences from the approved 2f target (`phase2f-plan.md` section 9), all approved during the sub-phases:**
  - **U19 ReleaseDocument** (idle release and compaction, P2-F3) and the **persist loop** (`src/web/realtime/collab-loop.js`, in the web layer, PL-1) are drawn inside the use-case and real-time-handler nodes; the loop calls U18 and U19, never the engine (the layering holds).
  - The engine port has two more methods than the plan's list: `seed` (the deterministic seed by generation, needed for the rebuild and the compaction) and `openBytes` (the open-document memory budget); eviction rules live in the use cases and the loop, not in the adapter.
  - The storage port gained `loadCollab` (no grants, no `ydoc` bytes when unchanged) and `compact` (a compare-and-set on version and generation); `documents.generation` is the lineage counter of P2-F3. The gateway gained `clusterMemberCount` (compaction runs only when nobody is connected anywhere), `broadcastLocalToDoc` and `broadcastUpdateToDoc`.
  - The `edit` socket event no longer exists; the page sends `sync` and `update` and receives `update`, `saved` and `reset`.
  - The bundle is built by `tools/editor-bundle` (its own package and lockfile), a one-off step outside the app and `npm test`.
  - Limits as built: update cap 262,144 B, text 102,400 B, `mem_limit: 2560m` with a 2048 MB heap, 48 MiB open-document budget, 500 open documents, 64 MiB dirty-bytes cap, compaction over 256 KB at idle, freeze at 1 MiB (all in P2-F1 and P2-F3).
- Not shown (as before): in-memory implementations, contract tests, test helpers and guards (`tests/`, never shipped); cross-cutting `src/infrastructure/errors.js`, `src/infrastructure/log.js`, `src/web/ids.js`; `scripts/init-schema.js`; the `/_replica` test paths; `tests/compose.test.yml`.

---

# Phase 0: Prototype (single process, file storage)

Source: `phase0.md` section 7. Phase 0 goal: prove the product idea in a browser with the simplest possible implementation. Later phases solve what Phase 0 deliberately left open.

> Status note: Choice and Why are quoted from `phase0.md`. **Considered and Tradeoff below are DRAFT**, written by the agent from those Why lines; they become final only when the Software Architect confirms they can explain them.

## P0-1. Runtime and frontend stack

- **Choice:** Node + Express backend, vanilla frontend (no framework, no build step).
- **Why:** One runtime and one dependency, no build step, `npm run dev` as the only start command.
- **Real context (architect, 2026-11-24):** familiarity. The architect chose a stack they already knew, and the Phase 0 spec recorded it (`phase0-spec.md` section 1).
- **Considered:**
  - Node + Express with vanilla JS (chosen): minimal moving parts; no tooling to learn. Disadvantage: no component structure, hand-written DOM code.
  - A frontend framework with a build step: structure and ecosystem, but adds a toolchain that Phase 0 did not need.
  - A heavier backend framework: more conventions, but more dependencies for four routes.
- **Tradeoff:** Gives up frontend structure and framework tooling; the vanilla pages will be harder to grow.
- **Revisit when:** The UI needs shared components or state across pages (for example live editing with presence), or a second developer joins and needs enforced structure.
- **Confirmed (2026-11-24, Phase 6):** Considered, Tradeoff and Revisit when explained back by the architect (ADR 0001).

## P0-2. Storage: one JSON file per document

- **Choice:** One JSON file per document under `data/`.
- **Why:** Documents cannot corrupt each other, the data is easy to inspect, and no database is needed (a database is Phase 1).
- **Considered:**
  - One file per document (chosen): isolation, inspectability, zero infrastructure. Disadvantage: no safe concurrent access, no queries, partial-write risk.
  - A single JSON file for everything: simpler, but one corrupt write damages all documents.
  - A database: durable and queryable, but out of scope for the Phase 0 goal.
- **Tradeoff:** Gives up atomic writes, concurrent access and querying; accepted because Phase 0 is single-process.
- **Revisit when:** **Already triggered and superseded by Phase 1 D2** (PostgreSQL), because two replicas need shared atomic writes.
- **Confirmed (2026-11-24, Phase 6):** Considered, Tradeoff and Revisit when explained back by the architect (ADR 0003); the Revisit when trigger already fired (D2).

## P0-3. Document ids: UUID file names plus a regex check

- **Choice:** UUID file names, with a regex check on the `:id` parameter.
- **Why:** The id goes into a file path, so the check blocks path traversal such as `../`. It is the only input validation beyond the title and content type checks.
- **Considered (DRAFT):**
  - UUID plus regex (chosen): unguessable-ish ids and a cheap traversal block. Disadvantage: the regex is the only guard.
  - Sequential integer ids: simpler, but guessable and enumerable.
  - No id validation: shortest code, but path traversal is possible.
- **Tradeoff (DRAFT):** Gives up richer input validation (a Phase 5 concern); one regex is the only protection.
- **Revisit when (DRAFT):** Ids stop being used as file paths (already true after Phase 1: they are database keys, and the regex is kept as a format check), or when a validation layer is introduced (Phase 5).
- **Phase 6 (2026-11-24):** not in an ADR; kept as recorded, unconfirmed (the DRAFT markers stay).

## P0-4. Two static pages with plain links

- **Choice:** Two static pages (list, editor); the editor opens as `doc.html?id=<uuid>`.
- **Why:** Reopening a document is a normal URL, so refresh and bookmarks work without a router.
- **Considered:**
  - Two static pages (chosen): no routing code; bookmarkable. Disadvantage: full page loads, no shared client state.
  - A single-page app with a client router: smoother navigation, but needs a router and usually a framework.
- **Tradeoff:** Gives up a single-page experience and shared client state between list and editor.
- **Revisit when:** Real-time features or presence need state to persist across navigation, or page loads become a visible performance problem.
- **Confirmed (2026-11-24, Phase 6):** Considered, Tradeoff and Revisit when explained back by the architect (ADR 0001).

## P0-5. Autosave with a debounce of about 1 s

- **Choice:** Autosave about 1 second after the last keystroke; the timer resets on every keystroke.
- **Why:** Chosen over a Save button so users do not lose edits.
- **Considered:**
  - Debounced autosave at about 1 s (chosen): few requests, little data loss. Disadvantage: up to 1 s of unsaved edits.
  - Explicit Save button: fewest requests, but users can lose edits.
  - Save on every keystroke: least loss, but the most requests.
- **Tradeoff:** Gives up up to about 1 s of edits that exist only in the browser; accepts one request per second per typing user (this is the write-rate assumption in the Phase 1 sizing math).
- **Revisit when:** Real-time sync (Phase 2) changes the save cadence, or measured write load breaks the sizing math.
  - *Phase 2 status:* triggered and reviewed. The 1 s persistence debounce is kept; live propagation goes over the socket instead (P2-D3b).
- **Confirmed (2026-11-24, Phase 6):** Considered, Tradeoff and Revisit when explained back by the architect (ADR 0006).

## P0-6. Flush on `beforeunload` with `fetch` and `keepalive`

- **Choice:** On `beforeunload`, send a pending autosave with `fetch(..., { method: "PUT", keepalive: true })`.
- **Why:** A pending autosave is sent when the tab closes or navigates. `sendBeacon` was not used because it can only send `POST`, and the API uses `PUT`.
- **Considered:**
  - `fetch` with `keepalive` (chosen): works with `PUT`. Disadvantage: browsers limit keepalive bodies (about 64 KB).
  - `sendBeacon`: designed for this case, but `POST` only.
  - No flush: simplest, but loses the last edits on close.
- **Tradeoff:** Gives up delivery guarantees for large documents (keepalive size limit) and any chance to show an error to the user (the page is closing).
- **Revisit when:** Documents routinely exceed the keepalive limit, or the API stops using `PUT`.
- **Confirmed (2026-11-24, Phase 6):** Considered, Tradeoff and Revisit when explained back by the architect (ADR 0006).

## P0-7. Title fixed after creation

- **Choice:** The title cannot be changed after the document is created.
- **Why:** The requirements do not ask for renaming.
- **Considered (DRAFT):**
  - Fixed title (chosen): no rename route, no rename conflicts. Disadvantage: users cannot fix a typo.
  - Editable title: more useful, but adds a route and concurrency questions not in the requirements.
- **Tradeoff (DRAFT):** Gives up renaming.
- **Revisit when (DRAFT):** A requirement for renaming appears.
- **Phase 6 (2026-11-24):** not in an ADR; kept as recorded, unconfirmed (the DRAFT markers stay).

## P0-8. Plain text only

- **Choice:** Content is the value of a `<textarea>`.
- **Why:** Rich text would require an editor library.
- **Considered:**
  - Plain text in a textarea (chosen): trivial storage and sync. Disadvantage: no formatting.
  - Rich-text editor library: formatting, but a dependency, a document model and more complex conflict handling.
- **Tradeoff:** Gives up formatting.
- **Revisit when:** A requirement for formatted text appears (this also changes the conflict-resolution options in Phase 2).
- **Confirmed (2026-11-24, Phase 6):** Considered, Tradeoff and Revisit when explained back by the architect (ADR 0001).

## P0-9. Inline script and CSS, single backend file

- **Choice:** Scripts and CSS are inline in the HTML pages; the whole backend is one file (`server.js`).
- **Why:** The spec forbids abstractions in Phase 0.
- **Considered:**
  - Inline and single file (chosen): nothing to wire together. Disadvantage: nothing is reusable or separately testable.
  - Separate files and modules: cleaner, but contradicts the Phase 0 spec.
- **Tradeoff:** Gives up modularity; route handlers, storage and UI logic are mixed.
- **Revisit when:** Phase 3 (abstractions) and Phase 4 (business-rule extraction) begin, or the file grows past what one person can hold in their head.
- **Confirmed (2026-11-24, Phase 6):** Considered, Tradeoff and Revisit when explained back by the architect (ADR 0001); this trigger already fired (P3-D6, SRC-D1).

---

# Phase 1: Platform (compute, storage, deployment, observability)

## Context

### Target environment
A single machine (local or one host) running Docker Compose. No cloud VM and no cloud provisioning in Phase 1.

### Requirements referenced
NFR numbering follows the worksheet's own citations, counting from 0.

| Id | Requirement |
|---|---|
| FR1 | Deployable to a clean machine via a documented, reproducible procedure |
| FR2 | State survives recreation of the runtime (process, container, VM) |
| FR3 | Concurrent writes to the same document do not silently lose content |
| FR4 | An operator can determine system health without reading raw logs |
| NFR0 | Sized to MVP scale (about 1% of the year-1 goal of 100,000 concurrent users) |
| NFR1 | Read latency: p95 < 200 ms at MVP scale |
| NFR2 | Write throughput: sustained MVP-level writes complete without queuing or request loss |
| NFR3 | Recovery time: < 60 seconds after instance loss |
| NFR4 | Scale headroom: 10x MVP without re-architecture (re-tuning is fine; replacing the storage tier is not) |
| NFR5 | Deployment time: < 10 minutes from a fresh git clone to a working instance |

Quality-attribute ranking: **Performance > Resilience > Scalability > Consistency > Maintainability.**

### Sizing math (shared by D1 and D2)
Assumptions (all explicit and open to challenge):
- **MVP = 1% of 100,000 = 1,000 concurrent users.** The year-1 figure is a growth target, so the MVP is the first launch cohort.
- **Write rate = 0.2 writes/s per concurrent user.** This is a conservative auto-save cadence of 1 PUT/s per typing user, with 20% of users typing at any moment.
- **Peak factor = 2x** the average.
- **Average document size = 20 KB** of plain text.
- **Users per concurrent user = 10** registered users per concurrent user (year 1).
- **Documents per user = 5.**

| Quantity | MVP | 10x MVP |
|---|---|---|
| Average writes/s (1,000 x 0.2; 10,000 x 0.2) | 200 | 2,000 |
| **Peak writes/s (x2)** | **400** | **4,000** |
| Peak write ingress (peak writes/s x 20 KB) | about 8 MB/s | about 80 MB/s |

Storage growth (no history is stored, so growth tracks document count, not write count):
- **MVP:** 1,000 concurrent x 10 = 10,000 users x 5 docs x 20 KB = 1,000,000 KB, about **1 GB**.
- **Year 1:** 100,000 concurrent x 10 = 1,000,000 users x 5 docs x 20 KB = 100,000,000 KB, about **100 GB** (fits one disk).

Reference points:
- The worksheet's own load test is 100 virtual users x 1 write/s = 100 writes/s. The design target (400 peak) is four times stricter.
- A single PostgreSQL node handles several thousand small-row writes per second. 4,000 peak writes/s at 10x is within one node, so tuning, not replacing the storage tier, covers NFR4.
- Each PUT sends the whole content, so at 10x the ingress (about 80 MB/s) is a larger concern than the write rate. That is a tuning concern, not an architecture change.

### Contract changes this phase makes (the only ones)
Phase 0's API paths and document shape stay stable except for the change in D2b:
- The document gains a `version` integer.
- `PUT /api/docs/:id` requires `version` in the body.
- `PUT` can return `409`.
- New operational endpoints `GET /healthz` and `GET /metrics` (D5).

---

## D1. Compute model and horizontal scaling

**Affects:** FR1, NFR3, NFR4, Resilience. **Status:** approved.

- **Choice:**
  - **Compute shape:** Docker containers, run by Docker Compose on a single host.
  - **Instance count at MVP:** 2 stateless app replicas.
  - **Load balancer:** a self-run nginx reverse proxy in front of the two replicas.
- **Why:**
  - Resilience ranks above Maintainability. Two stateless replicas keep serving if one app process dies, which is the NFR3 (recovery under 60 seconds) case that is most likely in practice.
  - Failure of one replica: nginx stops routing to it. If the replica's process crashes, Docker's restart policy brings it back (measured: about 1 s to serve again, with no client-visible errors). A replica that is stopped or killed manually (`docker stop`, `docker kill`, `docker compose stop`) is **not** restarted, because Docker treats that as intentional; an operator has to start it. Either way the other replica keeps serving, well under the 60 s bound.
  - Performance does not need two replicas. 400 peak writes/s fits one Node process, so the second replica is justified by Resilience and by Scalability (NFR4), not by load.
  - It demonstrates the stateless-compute property that scale-out relies on: for 10x, add replicas and re-tune, with no architecture change.
  - Compose gives a single declarative file for the whole stack, which serves FR1.
- **Considered:**
  - **Docker Compose, 2 replicas, nginx (chosen).**
    - Advantages: survives a single app-process or container failure with no operator action; proves the app tier is stateless, so NFR4 is credible; nginx is a well-known, inspectable component; no cloud dependency, which matches the target environment.
    - Disadvantages: one more moving part (nginx) to configure, log and monitor; two replicas mean per-replica in-process state, so there must be none beyond counters (see D5, D2).
  - Single container with a restart policy: simplest, but one instance and no demonstration of scale-out. Rejected.
  - VM plus systemd: not reproducible without more tooling (hurts FR1). Rejected.
  - Cloud ECS/Kubernetes with a managed LB: real HA, but over-sized and excluded by the target environment. Rejected.
- **Tradeoff:**
  - Accepted: the host, nginx and Postgres remain single points of failure. A replica that is stopped or killed manually stays down until an operator starts it.
  - Given up: (1) **Host-level high availability.** If the machine, the nginx container or the Postgres container is lost, service stops. This is also the NFR3 gap recorded in D3. (2) **Simplicity of a single process.** One container would be easier to run and debug. Two replicas plus a proxy add operational surface for protection against only one failure class.
- **Revisit when:** Host-level availability becomes a requirement (a target above what one host gives, see the Phase 2 SLA decision), or measured load exceeds what two replicas on one host serve, or a replica must be restarted automatically after a manual stop.
  - *Deferred, carried over from the original log:* a second host and a managed or cloud load balancer (not planned in Phase 1; infrastructure as code, see D4); autoscaling; sticky sessions (not needed while there is no real-time channel; real-time is Phase 2).
- **Confirmed (2026-11-24, Phase 6):** Revisit when explained back by the architect (ADR 0002).

---

## D2. Storage type, engine and read-side caching

**Affects:** FR3, NFR1, NFR2, NFR4. **Status:** approved.

- **Choice:**
  - **Primary storage:** PostgreSQL (relational).
  - **Read-side caching:** none. Invalidation policy: not applicable, since there is no cache.
  - Document table: one row per document with `id`, `title`, `content`, `created_at`, `updated_at` and `version` (D2b). An index on `updated_at` supports the newest-first list.
  - Phase 0 JSON files in `data/` are **not** migrated: there is no real Phase 0 data worth keeping. The new system starts with an empty database, and the old files stay on disk, unused.
- **Why:**
  - With two replicas, only a shared database provides atomic writes visible to both (FR3). File-per-document on a volume cannot give two processes safe concurrent access.
  - Postgres gives atomic, durable row writes, which removes the Phase 0 corrupt-file and partial-write failures.
  - NFR2: 400 peak writes/s at MVP and 4,000 at 10x are within one Postgres node's range.
  - NFR1: reads are indexed lookups, and the list is one query. A p95 under 200 ms has large margin at 1,000 concurrent users.
  - NFR4: the storage tier does not need replacing at 10x. 100 GB in year 1 fits one disk.
  - No cache, for three reasons: no measured need at this scale; an in-process cache would go stale across two replicas; a shared cache adds invalidation logic and a Consistency risk, and Consistency outranks Maintainability.
- **Considered:**
  - **PostgreSQL, no cache (chosen).**
    - Advantages: ACID writes and one source of truth shared by all replicas; handles the sized load with headroom; query support for the document list; strong tooling for backup (D3) and health checks (D5).
    - Disadvantages: a database server to run, configure, back up and secure; the Phase 0 "just files" simplicity is lost; every read hits the database.
  - MongoDB: matches the document shape, but the entity is flat and the engine gives no gain. Rejected.
  - JSON on a mounted volume: not safe with two replicas and does not fix FR3. Rejected.
  - Redis with persistence: weaker durability and awkward listing. Rejected.
- **Tradeoff:**
  - Accepted: extra server to run; no cache headroom; documents created with Phase 0 (local JSON files) are not carried over.
  - Given up: (1) **Cache-driven read headroom.** There is no fast path if reads grow past what the database serves directly; adding a cache later is a new decision. (2) **Zero-infrastructure simplicity** of local JSON files (also a Maintainability cost).
- **Revisit when:** Measured read latency approaches the NFR1 limit (p95 near 200 ms) or database CPU saturates on reads, or the data outgrows one node (about the 100 GB year-1 figure and beyond), or a requirement for version history appears.
  - *Deferred, carried over from the original log:* read cache (Redis/CDN) and its invalidation policy, only if measurements justify it (a later phase); storage abstraction, repository and service layers (Phase 3; Phase 1 uses the driver directly in route handlers, as the worksheet requires); version history and its storage growth (not requested in any phase); pagination of the list (not requested; revisit if the list grows); connection pool tuning and indexing beyond `updated_at` (re-tuning work at 10x).
- **Confirmed (2026-11-24, Phase 6):** Revisit when explained back by the architect (ADR 0003).

---

## D2b. Concurrency control

**Affects:** FR3 (also Consistency in the ranking). **Status:** approved.

- **Choice:** Optimistic concurrency, detection only:
  - A `version` integer column. It starts at 1 on create and increases by 1 on every successful write.
  - `version` is **required** on `PUT /api/docs/:id`. A request without it is rejected with 400.
  - The update is a single atomic conditional write: it applies only if the stored version equals the client's version.
  - On a version mismatch the server returns **409**, and the body carries **only the current version**.
  - Detection only. There is no merge, and no content is returned in the 409.
- **Why:**
  - FR3 says concurrent writes do not silently lose content. Last-write-wins loses content silently, which fails Acceptance Criterion 3. Optimistic versioning makes the loss explicit: the losing writer is told.
  - Requiring the version closes the loophole where a client omits it and silently overwrites. A rule with a bypass would not satisfy FR3.
  - A conditional write in Postgres is atomic across both replicas, which is why D2 selected a database.
  - Consistency ranks fourth and Performance first. A version check is one extra predicate on an indexed row, so there is negligible read or write cost.
- **Considered:**
  - **Optimistic `version`, required, detection only (chosen).**
    - Advantages: no silent loss, every lost write is signaled; no locks held between requests, so no impact on write throughput (NFR2); small contract change, easy to test with two concurrent requests (Acceptance Criterion 3).
    - Disadvantages: the Phase 0 contract changes, so the frontend must send the version it last read and handle 409 (a change to a stable contract and a Phase 0 client, approved here); returning only the version means the client cannot show the winning text from the 409 alone; a user whose save is rejected has no automatic path to recover their text unless the client keeps it; the `beforeunload` keepalive flush can now hit a 409 with no one to see it.
  - Atomic update with last-write-wins: no contract change, but silent loss; fails FR3. Rejected.
  - Row locks: serializes writers but still last-write-wins. Rejected.
  - Optional version: leaves a silent-loss bypass. Rejected.
- **Tradeoff:**
  - Accepted: detection only. Resolving a conflict is not attempted in this phase.
  - Given up: (1) **Automatic conflict resolution.** There is no merge, so the loser has to act manually. (2) **Backward compatibility** with Phase 0 clients, since a missing version is rejected.
- **Revisit when:** Phase 2 introduces real-time sync (this is the explicit trigger: conflicts become frequent and a merge or a different conflict-resolution model is needed), or users report lost work after 409s.
  - *Phase 2 status:* triggered and reviewed. The version/409 is kept as the persistence guard under the conflict model in P2-D3b (no merge).
  - *Deferred, carried over from the original log:* conflict handling and merging, real-time sync and cross-tab updates (Phase 2); a good user experience for 409 (showing the current text, retry; Phase 2). In Phase 1 the editor needs only a minimal, explicit response so the failure is not silent.
- **Confirmed (2026-11-24, Phase 6):** Revisit when explained back by the architect (ADR 0006); the trigger already fired (P2-D3b).

---

## D3. State vs compute placement

**Affects:** FR2, NFR3. **Status:** approved.

- **Choice:**
  - **Where state lives:** the Postgres container, on a Docker **named volume**.
  - **Where compute runs:** stateless app containers (two replicas) and nginx, on the same host.
  - **What makes state outlast compute:** the named volume mount. Destroying and recreating any container, or the whole Compose stack, leaves the volume and its data in place.
  - **Recovery when compute is lost:**
    - *App process crashes:* automatic. nginx stops sending to the failed replica and Docker's restart policy brings the container back (measured about 1 s to serve again, with no client-visible errors). Within NFR3's 60 s.
    - *App container stopped or killed manually* (`docker stop`, `docker kill`, `docker compose stop`): **not restarted**. Docker treats it as intentional, so an operator has to start it. The other replica keeps serving in the meantime.
    - *App process hung:* also not restarted. nginx routes around it after the proxy timeout (the first request waits up to 5 s, then succeeds on the other replica), and an operator restarts it. This is the confirmed meaning of NFR3: service recovery, not capacity recovery.
    - *Host lost:* **manual** restore from a scheduled `pg_dump` onto a new host. This **does not meet 60 s** and is documented as an accepted gap. **This path exists only if the operator keeps copies of the dumps off the machine.** Dumps are written to a configurable backup directory on the host (`BACKUP_DIR`). If the host or its disk is lost, dumps that exist only there are lost with it. Copying them off the host is a manual, documented operator step in Phase 1.
- **Why:**
  - FR2 (state survives recreation of the runtime) is met directly by the volume boundary, and is testable by destroying and rebuilding the runtime (Acceptance Criterion 2).
  - NFR3 is met for the likely failures (a crashing or hung replica: the other one keeps serving) and explicitly not met for host loss. The gap is recorded, not hidden.
  - A named volume is portable, avoids host permission problems, and is managed by Docker.
  - Dumps are the only protection against disk or host loss, and they protect only if they live somewhere that survives the host. Phase 1 does not automate off-host copying, so the host-loss recovery claim depends on an operator step (see Tradeoff).
- **Considered:**
  - **Named volume plus scheduled `pg_dump` (chosen).**
    - Advantages: state and compute are separated by one clear boundary; recovery for the common failure is automatic; backups with `pg_dump` are simple and restorable on any host.
    - Disadvantages: the volume lives on the host's disk, so disk or host loss loses the data since the last backup; restore is a manual procedure; the data loss window equals the backup interval (RPO is the schedule); off-host protection depends on the operator copying dumps away, and if they do not, host or disk loss loses both the volume and the dumps.
  - Managed database: cost and provider dependency, excluded by the target environment. Rejected.
  - Bind mount: fragile host paths and permissions. Rejected.
  - Streaming replica with automatic failover: would close the gap, but is beyond Phase 1. Rejected.
- **Tradeoff:**
  - Accepted: host-loss recovery is manual, does not meet 60 s, is documented, and is possible only if the operator keeps dump copies off the machine.
  - Given up: (1) **Host-loss recovery time.** NFR3 is not met for loss of the whole host. (2) **Zero data loss.** Anything written after the last scheduled dump is lost if the disk is lost, and everything is lost if the dumps were never copied off the host.
- **Revisit when:** A real deployment holds data whose loss since the last hourly dump is unacceptable, or an availability target above what manual host recovery can meet is chosen (Phase 2 SLA decision), or a managed database is adopted.
- **Confirmed (2026-11-24, Phase 6):** Revisit when explained back by the architect (ADR 0002).
  - *Deferred, carried over from the original log:* replication, standby and automatic failover (closes the host-loss gap; a later phase if required); point-in-time recovery and continuous archiving; automated off-host backup copying (for example rclone or object storage; in Phase 1 the operator copies dumps off the host manually); backup interval and retention values (set in the spec, see item 4).

---

## D4. Reproducibility mechanism

**Affects:** FR1, NFR5. **Status:** approved.

- **Choice:** **Docker Compose + Dockerfile + README.**
  - A Dockerfile builds the app image.
  - One Compose file defines app (2 replicas), nginx and Postgres with its volume.
  - A README documents the procedure from a fresh `git clone` to a working instance.
- **Why:**
  - FR1: one Compose file and one documented command make deployment reproducible and removes the undocumented manual steps (Problem 2).
  - NFR5: from a fresh clone to a running stack in under 10 minutes. Image pulls and the build dominate the time, and no cloud provisioning is involved.
  - It matches the target environment: one machine, no cloud.
  - Maintainability ranks last, but a single declarative file keeps the cost low anyway.
- **Considered:**
  - **Compose + Dockerfile + README (chosen).**
    - Advantages: one command brings up the whole stack, including the database; the environment is identical on any Docker host, which helps onboarding and disk-loss recovery; few concepts for a single developer to keep in mind.
    - Disadvantages: single host only; the first build and image pull need network access and time; the procedure itself must be tested (see Acceptance Criterion 1).
  - Terraform/Pulumi/CDK: provisions cloud machines, which are excluded. Rejected.
  - Ansible/Chef/Puppet: heavier than needed for one host. Rejected.
  - Shell scripts plus README: cheap, but drift-prone. Rejected.
- **Tradeoff:** Given up: (1) **Machine provisioning.** The host and Docker must already exist; the procedure begins from a machine with Docker. (2) **Multi-environment management.** There is no staging or production separation in Phase 1.
- **Revisit when:** More than one person deploys, or a second environment (staging/production) or a second host is needed. The original log lists what changes at 15 developers vs 1 (carried over): CI builds and tests images on every change; a container registry holds versioned images, instead of each person building locally; per-environment configuration and secrets handling; infrastructure as code (Terraform or similar) for shared environments; ownership of the deployment procedure moves from one person to a team.
- **Confirmed (2026-11-24, Phase 6):** Revisit when explained back by the architect (ADR 0002).
  - *Deferred, carried over from the original log:* infrastructure as code and cloud provisioning, a registry, CI/CD pipelines (not in Phase 1; cloud provisioning is explicitly out, CI at the 15-developer point); secrets management and per-environment config; multi-host deployment.

---

## D5. Observability baseline

**Affects:** FR4, NFR3. **Status:** approved.

- **Choice:**
  - **Logging:** structured JSON to stdout, one line per request (for example method, path, status, duration).
  - **Health:** `GET /healthz` runs a `SELECT 1` against Postgres with a timeout of about 1 second. It returns **200** when it succeeds and **503** when storage is unreachable or the timeout is exceeded.
  - **Metrics:** in-process counters and a `GET /metrics` endpoint, exposing **request count, error count and overall p95 latency**.
- **Why:**
  - FR4: an operator needs the system state without reading raw logs. `/healthz` and `/metrics` provide that, and Acceptance Criterion 4 requires the health signal to detect storage unavailability. A process-alive-only check would fail it.
  - NFR3: `/healthz` does not restart anything. Docker's restart policy ignores health status; it reacts only to a container whose process exits (see D1, D3). nginx's passive checks (see D1) react to failed real requests, not to `/healthz`. What `/healthz` gives NFR3 is detection: an operator, and Docker's own health status (`docker compose ps`, startup ordering, `--wait`), can see which replica is unhealthy without reading logs.
  - The health check ties to D2, so a replica that cannot reach Postgres reports unhealthy (503) instead of looking fine.
  - The 1 second timeout keeps the check fast and bounded.
  - JSON logs are machine-parseable, which is a minimum basis for later tooling at almost no cost.
  - Counters are minimal and add negligible overhead, which suits Performance first.
- **Considered:**
  - **JSON logs + `/healthz` + `/metrics` (chosen).**
    - Advantages: cheap, with no external services; health reflects the real dependency (storage); enough numbers to see the load, error rate and tail latency.
    - Disadvantages: metrics are **per replica**, so a request to `/metrics` shows one replica's counters and the numbers are not aggregated across the stack unless each replica is queried separately; counters reset on restart; one overall p95 hides slow individual routes; no history and no alerting, so a person has to look.
  - Third-party monitoring (Sentry, Datadog), a metrics collection server, tracing: excluded by the worksheet constraint for Phase 1 and deferred to Phase 2 (see Revisit when).
- **Tradeoff:** Given up: (1) **Per-route and per-status breakdowns, and p50.** Only overall p95, count and error count are exposed. (2) **Aggregated, historical, alerting observability.** Nothing watches or stores the numbers.
- **Revisit when:** **Phase 2, per the original log.** This is the baseline that the Phase 2 monitoring decision builds on.
  - *Phase 2 status:* triggered. P2-D4 adds Prometheus, Alertmanager and Grafana; JSON logs, `/healthz` and the JSON `/metrics` are kept unchanged.
  - *Explicitly deferred to Phase 2, carried over from the original log:* third-party monitoring services (Sentry, Datadog), per the worksheet constraint; a metrics collection server, dashboards, alerting rules; distributed tracing and log aggregation; per-route metrics and finer latency percentiles; aggregated metrics across replicas (also depends on how replicas are scraped).
- **Confirmed (2026-11-24, Phase 6):** Revisit when explained back by the architect (ADR 0007); the trigger already fired (P2-D4).

---

## Spec-step choices (Phase 1)

These implementation-level choices were made while turning D1-D5 into `phase1-spec.md`. Each choice was approved by the Software Architect. The original table had one cell per item, so the Choice text and any reason it stated are carried over as written. Where the original gave no reason, no alternatives or no tradeoff for an item, the **Why** or **Tradeoff** line below was written by the agent and is marked **(DRAFT)**; Considered says only what was recorded.

### Item 1. Editor behavior on 409 (D2b): **1B**
- **Choice:** On 409 autosave stops, the user's text stays in the textarea, and a banner offers "Copy my text" and "Reload (discard mine)". Before each PUT (including the unload flush) the unsent text is kept in `localStorage` and cleared only after a 200. On the next page load a differing draft is offered for restore.
- **Why:** Nothing is retried or overwritten automatically, because that would break FR3.
- **Considered:** Only option 1B is recorded in the original log; the alternatives weighed are not recorded. (Not reconstructed here.)
- **Tradeoff:** The user must act manually after a conflict (see D2b: no automatic conflict resolution). The draft lives only in that browser's `localStorage`.
- **Revisit when:** Phase 2 real-time sync replaces the 409 banner flow, or users lose drafts because `localStorage` is unavailable or cleared.
  - *Phase 2 status:* the banner flow is kept. The draft is now written on every input event (P2-D3b rule R4), and a 503 shows a quiet retry status instead of an alert (P2-S3).
  - *Later detail (from `phase1-handoff.md`, 1d):* draft keys are per tab (`collabdocs:draft:<id>:<tabId>`); Restore starts an ordinary autosave about 1 s later using the current version; only the newest leftover draft is offered (Restore removes the document's other drafts, Discard removes all of them).
  - *Intentionally changed in Phase 2b (P2-S7 B8):* drafts of tabs that are still open are never offered or removed by another tab; "Restore removes the other drafts" and "Discard removes all of them" now apply only to drafts of closed tabs.
- **Confirmed (2026-11-24, Phase 6):** Tradeoff and Revisit when explained back by the architect (ADR 0006).

### Item 2. nginx failure detection (D1): **2B**
- **Choice:** Passive checks only (open-source nginx has no active checks), plus a Docker healthcheck per replica for visibility and startup ordering.
- **Why:** NFR3 means service recovery: a crashed or hung replica is covered by the other replica within 60 s; restoring a hung replica needs an operator.
- **Considered:** Only 2B is recorded in the original log. The reason passive-only was chosen is that open-source nginx has no active checks.
- **Tradeoff:** A hung replica is routed around, not restarted; an operator is needed to restore it.
- **Revisit when:** Automatic restart of hung or manually stopped replicas becomes a requirement, or the proxy is replaced by one with active health checks.
- **Confirmed (2026-11-24, Phase 6):** Tradeoff and Revisit when explained back by the architect (ADR 0002).

### Item 3. Per-replica metrics (D5): **3C**
- **Choice:** Two explicitly named services, `app1` and `app2`; nginx exposes `/_replica/app1/...` and `/_replica/app2/...`. The operator sums the two replicas by hand.
- **Why:** No new component is needed.
- **Considered:** Only 3C is recorded in the original log.
- **Tradeoff:** Metrics are not aggregated; the operator sums by hand (see D5).
- **Revisit when:** The replica count grows beyond what hand-summing supports, or a metrics collection system is adopted in Phase 2.
  - *Phase 2 status:* triggered. Prometheus scrapes the replicas directly (P2-D4); the `/_replica` paths stay, and gain `/socket.io/` for tests (P2-D3).
- **Confirmed (2026-11-24, Phase 6):** Tradeoff and Revisit when explained back by the architect (ADR 0007); the trigger already fired (P2-D4).

### Item 4. Backups (D3): **4C**
- **Choice:** Hourly `pg_dump`, keeping the 24 newest hourly and 7 newest daily dumps, run by a `backup` Compose service into a bind-mounted `BACKUP_DIR`. Copying dumps off the host is a manual operator step.
- **Why:** Implements D3's backup mechanism (the interval and retention values were deferred by D3 to the spec).
- **Considered:** Only 4C is recorded in the original log.
- **Tradeoff:** The data loss window is up to one hour (the interval); off-host copying is manual (see D3).
- **Revisit when:** An RPO below one hour is required, or off-host copying is automated.
- **Confirmed (2026-11-24, Phase 6):** Why, Tradeoff and Revisit when explained back by the architect (ADR 0002).

### Item 5. 409 body (D2b): **5A**
- **Choice:** `{ "error": "Version conflict", "currentVersion": n }`, with no content. A missing or invalid `version` is a 400.
- **Why:** Matches D2b (409 returns only the current version, detection only).
- **Considered:** Only 5A is recorded in the original log.
- **Tradeoff:** The client cannot show the winning text from the 409 alone (see D2b).
- **Revisit when:** Phase 2 conflict handling needs the winning content in the response.
- **Confirmed (2026-11-24, Phase 6):** Why, Tradeoff and Revisit when explained back by the architect (ADR 0006).

### Item 6. Migration of Phase 0 data (D2): **Removed (was 6A)**
- **Choice:** No migration. Approved as 6A (a one-off import script), then removed by the Software Architect before it was built. The system starts with an empty database.
- **Why:** There is no real Phase 0 data worth migrating.
- **Considered:** 6A, a one-off import script (weighed, approved, then removed).
- **Tradeoff (superseded, not carried into an ADR; closed 2026-11-24, Phase 6):** Phase 0 documents are not carried over (see D2 Tradeoff).
- **Revisit when (superseded, not carried into an ADR; closed 2026-11-24, Phase 6):** Real Phase 0 data that must be kept turns up.

### Item 7. Tests (all acceptance criteria): **7A**
- **Choice:** Node's built-in `node:test`, no test dependencies. API tests against the running stack, destructive stack tests run last on an isolated Compose project.
- **Why:** No test dependencies to maintain; every acceptance criterion needs an automated test.
- **Considered:** Only 7A is recorded in the original log.
- **Tradeoff:** Only what `node:test` provides; no external test framework features.
- **Revisit when:** The suite needs features `node:test` lacks, or CI is introduced (see D4).
  - *Phase 2 status:* revised by P2-S2: `socket.io-client` is added as a devDependency; `node:test` stays the runner.
- **Confirmed (2026-11-24, Phase 6):** Why, Tradeoff and Revisit when explained back by the architect (ADR 0013).

### Item 8. Schema bootstrap (D2): **8C**
- **Choice:** A one-shot `schema` Compose service applies numbered SQL migrations under an advisory lock before the apps start.
- **Why:** Schema is applied exactly once, before either replica starts, even when replicas start concurrently.
- **Considered:** Only 8C is recorded in the original log.
- **Tradeoff:** One more Compose service; the apps depend on it completing.
- **Revisit when:** A migration tool is adopted, or schema changes need to run without a stack restart.
- **Confirmed (2026-11-24, Phase 6):** Why, Tradeoff and Revisit when explained back by the architect (ADR 0003).

### Item 9. Backup healthcheck (D3, 4C; added in 1e): **`backup.sh --check` as a script mode**
- **Choice:** The `backup` service healthcheck runs `scripts/backup.sh --check` instead of an inline command in `docker-compose.yml`. Healthy means the newest hourly dump is younger than 2 x `BACKUP_INTERVAL_SECONDS`; Docker only reports this and restarts nothing.
- **Why:** Testability of the stale-dump case outweighs the extra mode and the file-naming coupling. An inline YAML one-liner could not be run directly by a test, while the script mode is tested for no dump, a fresh dump, a stale dump and a different interval.
- **Considered:** An inline YAML one-liner in `docker-compose.yml` (rejected: not directly testable).
- **Tradeoff:** The dump file naming (`collabdocs-*.dump`, sortable timestamps) is relied on in two places, the dump and prune code and `--check`, so a rename must update both. One more mode to document.
- **Revisit when (DRAFT):** The dump file naming changes, or alerting beyond Docker health status is added.
- **Phase 6 (2026-11-24):** not in an ADR; kept as recorded, unconfirmed (the DRAFT markers stay).

### 1e operations choices: **A1, B1, C1**
- **Choice:**
  - A1: the `backup` container runs as `BACKUP_UID:BACKUP_GID` so dumps on the host belong to the operator (1000 is only a default; the README tells the operator to set both from `id -u` and `id -g`).
  - B1: a failed dump is logged and retried at the next interval, and the healthcheck reports staleness (detection only, no restart).
  - C1: restore with `pg_restore --clean --if-exists --no-owner` into the database the `schema` service already prepared.
- **Why (DRAFT):** A1: dumps on the host belong to the operator instead of root. B1: consistent with the detection-only stance of D5 and item 9. C1: restores into the database the `schema` service already prepared.
- **Considered:** Only A1, B1 and C1 are recorded in the original log; the other options of each letter are not.
- **Tradeoff (DRAFT):** The operator must set `BACKUP_UID` and `BACKUP_GID`; a failed dump is only visible in `docker compose ps` and the logs (no alerting).
- **Revisit when (DRAFT):** Alerting is added (Phase 2 monitoring), or the deployment is not Linux (the `id -u` / `id -g` and bind-mount ownership assumptions).
- **Phase 6 (2026-11-24):** not in an ADR; kept as recorded, unconfirmed (the DRAFT markers stay).

---

## Phase 1 summary table

| # | Decision | Chosen | Main driver | Accepted gap |
|---|---|---|---|---|
| D1 | Compute | Docker Compose, 2 app replicas, nginx | Resilience > Maintainability; NFR3 | Host, nginx and Postgres are single points of failure |
| D2 | Storage | PostgreSQL, no cache | FR3 atomic writes shared by 2 replicas; NFR1, NFR2, NFR4 | Extra server; no cache headroom |
| D2b | Concurrency | Optimistic `version`, required on PUT, 409 returns current version, no merge | FR3 | No merge; Phase 0 clients break |
| D3 | State placement | Postgres on a named volume; manual `pg_dump` restore after host loss | FR2, NFR3 | Host-loss recovery over 60 s, and only if dumps were copied off the host |
| D4 | Reproducibility | Compose + Dockerfile + README | FR1, NFR5 | No provisioning; single host |
| D5 | Observability | JSON logs, `/healthz` with `SELECT 1`, `/metrics` (count, errors, overall p95) | FR4, NFR3 | Per-replica metrics; no history or alerting |

---

# Phase 2: Off-the-shelf capabilities (identity, real-time, monitoring)

**Status: Phase 2 complete, including sub-phase 2e (WorkOS identity, reopened 2026-11-16, done 2026-11-16).** Sub-phases 2a-2d: decisions P2-S5, P2-S7, P2-S8, P2-S9. Sub-phase 2e: P2-E1 to P2-E13 and P2-S10 to P2-S13. The as-built diagram at the top of the file includes 2e (P2-S13 F2). Handoff in `phase2-handoff.md`, summary (input for Phase 3) in `phase2-summary.md`, both updated for 2e. 2e plan and option analysis: `phase2e-plan.md`.
- The **Choice** of every decision below was explicitly approved by the Software Architect on 2026-11-12, from the option analysis in `phase2-plan.md`. This includes the `diverged` reset rule and the full SHA-256 hash (checklist items 14 and 15).
- The Phase 2 plan was approved on the same day: the target diagram (below), sub-phases 2a-2d, and the test plan in `phase2-plan.md` section 6.
- **Why** is written from the plan's analysis.
- **Considered, Tradeoff and Revisit when are DRAFT** until the architect confirms they can explain them.
- The cumulative diagram at the top of this file was replaced by the as-built Phase 2 state in 2d and approved on 2026-11-14 (P2-S9 V0). The approved Phase 0 + Phase 1 diagram it replaces is in git history (commit `13c19c0` and earlier).

## Context

### Requirements referenced
Phase 1 and Phase 2 reuse the same ids for different requirements. **In this section FRn/NFRn mean Phase 2**, and Phase 1 ids carry the prefix **P1-** (for example P1-FR3, no silent loss on concurrent writes).

| Id | Requirement |
|---|---|
| FR1 | Users can register, log in and log out. All document operations require valid credentials. |
| FR2 | Each user can access only their own documents (cross-user sharing is Phase 4). |
| FR3 | Edits in one session propagate to other sessions viewing the same document in near real-time, without page refresh. |
| FR4 | Application errors and operational signals are observable without reading raw container logs. |
| NFR1 | Login latency: p95 < 200 ms at MVP scale. **Redefined in 2e (P2-E2):** our server's handling of the login callback, excluding the WorkOS call. |
| NFR2 | Edit-to-peer-visible latency: p95 < 500 ms. |
| NFR3 | 5xx spike detection: an error rate of ≥ 1% over 1 minute is detectable within 5 minutes. |
| NFR4 | Scale headroom: 10x MVP load without re-architecture (re-tuning is fine). |
| NFR5 | Combined SLA: end-to-end availability meets the target for the chosen market (P2-D5). |

Quality-attribute ranking: **Performance > Resilience > Scalability > Consistency > Maintainability.**

Constraints (do not yet):
- no abstraction around auth, real-time or monitoring libraries (Phase 3);
- no business-rule extraction from route handlers (Phase 4);
- no use cases, DTOs or input validators (Phase 5);
- no multi-user sharing; one owner per document (Phase 4).

Decision-file note: the worksheet asks for `phase2-decisions.md` (and AC9 names it). Per the working agreement, the single decision log is this file, so the AC9 SLA computation lives in P2-D5 below.

### Sizing assumptions (approved)

| Quantity | MVP | 10x (NFR4) | Year-1 target |
|---|---|---|---|
| Concurrent users (P1 sizing) | 1,000 | 10,000 | 100,000 |
| Registered users (10 per concurrent) | 10,000 | 100,000 | 1,000,000 |
| Open real-time sockets (about 1.5 sessions per concurrent user) | about 1,500 | about 15,000 | n/a |
| Typing users at peak (20% of concurrent, ×2) | 400 | 4,000 | n/a |
| Peak document writes/s (1 write/s per typist, unchanged from Phase 1) | 400 | 4,000 | n/a |

MAU assumption: MAU = registered users (an upper bound). Two scenarios:
- **S-A, plateau at 10,000 MAU.** This sizes the system (NFR1, NFR4).
- **S-B, linear ramp from 10,000 to 1,000,000 MAU over year 1.** Month *m* has 10,000 + 90,000·(m−1) MAU, so the year sums to 6,060,000 MAU-months. This prices the vendors.

### Contract changes this phase makes (approved, C1-C10)
Stable: the document shape `{ id, title, content, version, createdAt, updatedAt }` (`ownerId` is not exposed) and the paths `GET/POST /api/docs` and `GET/PUT /api/docs/:id`.

| # | Change |
|---|---|
| C1 | Every `/api/docs*` endpoint requires a session cookie. 401 `{ "error": "Authentication required" }`, checked before any validation; 503 `{ "error": "Storage unavailable" }` when the session lookup itself fails (order in P2-D2b). |
| C2 | `GET /api/docs` returns only the caller's documents. |
| C3 | Another user's document returns 404 `{ "error": "Document not found" }`, the same as a nonexistent one. |
| C4 | New `DELETE /api/docs/:id`: owner only, 204; 404 for another user's or a missing document. |
| C5 | New `POST /api/auth/register { email, password }`: 201 `{ id, email }` and sets the cookie; 409 when the email already exists; 400 on invalid input. |
| C6 | New `POST /api/auth/login`: 200 `{ id, email }` and sets the cookie; generic 401 on failure. |
| C7 | New `POST /api/auth/logout`: 204; deletes the session; clears the cookie; disconnects that session's sockets. |
| C8 | New `GET /api/auth/me`: 200 `{ id, email }` or 401. |
| C9 | Real-time channel at `/socket.io/` (websocket transport). Handshake: cookie + Origin; `connect_error` with `data.code` `"unauthorized"` or `"unavailable"`. Client → server: `join { docId }` (ack ok / `not_found` / `unavailable`) and `edit { docId, base, from, to, text }`. Server → client: `edit` (to room members except the sender) and `saved { docId, version, hash }`. Client rules R1-R6 (P2-D3b). |
| C10 | New `GET /metrics/prometheus` (Prometheus text format), reachable on the internal network only. The JSON `GET /metrics` is unchanged. |

**Changed in 2e (P2-E9, C11-C14):** C5 and C6 are removed (C11); sign-in is `GET /api/auth/login` (C12) and `GET /api/auth/callback` (C13); C7 logout answers `200 { logoutUrl }` after a WorkOS sign-in (C14). Details and the return path, error reasons and status order: P2-E9, P2-S11.

---

### Approved plan: target diagram (planned, not as-built)

Orange = new in Phase 2. Orange dashed border = an existing component changed in Phase 2. At the end of the phase this target is checked against the code and the cumulative diagram at the top of the file is replaced with the as-built state.

```mermaid
flowchart TB
  user([User])
  operator([Operator])

  subgraph PRES["Presentation layer: browser"]
    login["login.html<br/>register + login<br/>vanilla JS"]
    idx["index.html<br/>own documents list + create<br/>redirect to login on 401"]
    doc["doc.html<br/>textarea editor, 1 s autosave<br/>409 banner, localStorage draft<br/>Socket.IO client: send and apply deltas"]
  end

  subgraph EDGE["Edge layer: Docker Compose, one host"]
    nginx["nginx 1.27<br/>reverse proxy, host HTTP_PORT to :80<br/>passive failover<br/>/socket.io/ WebSocket upgrade, long timeout<br/>/_replica/app1|app2 paths"]
  end

  subgraph APP["Application layer: 2 stateless replicas, Node 22"]
    app1["app1<br/>Express 4: REST API + static files<br/>auth: register, login, logout, sessions<br/>owner check on every document route<br/>Socket.IO server, one room per document<br/>/healthz, /metrics, /metrics/prometheus"]
    app2["app2<br/>same image as app1"]
  end

  subgraph DATA["Data layer"]
    pg[("PostgreSQL 16<br/>documents + owner_id, version<br/>users, sessions<br/>named volume pgdata")]
    redis[("Redis 7<br/>pub/sub only, no persistence<br/>Socket.IO adapter")]
  end

  subgraph OPS["Operations"]
    schema["schema (one-shot)<br/>numbered SQL migrations<br/>advisory lock"]
    backup["backup<br/>hourly pg_dump<br/>24 hourly + 7 daily"]
    dumps[/"BACKUP_DIR<br/>host bind mount"/]
    prom["Prometheus<br/>scrapes both replicas every 15 s<br/>5xx rate rule, replica down rule"]
    am["Alertmanager<br/>alert notification"]
    graf["Grafana<br/>requests, errors, latency dashboards"]
  end

  user --> login
  user --> idx
  user --> doc
  login -- "HTTP: /api/auth/*, sets session cookie" --> nginx
  idx -- "HTTP + cookie: GET/POST /api/docs" --> nginx
  doc -- "HTTP + cookie: GET/PUT /api/docs/:id<br/>PUT requires version, 409 on conflict" --> nginx
  doc -- "WebSocket + cookie: Socket.IO<br/>join, edit deltas, saved" --> nginx
  nginx -- "HTTP and WebSocket, load-balanced" --> app1
  nginx -- "HTTP and WebSocket, load-balanced" --> app2
  app1 -- "SQL via pg pool" --> pg
  app2 -- "SQL via pg pool" --> pg
  app1 -- "publish / subscribe per document room" --> redis
  app2 -- "publish / subscribe per document room" --> redis
  schema -- "SQL DDL at start" --> pg
  backup -- "pg_dump" --> pg
  backup -- "writes dump files" --> dumps
  prom -- "HTTP scrape /metrics/prometheus" --> app1
  prom -- "HTTP scrape /metrics/prometheus" --> app2
  prom -- "firing alerts" --> am
  graf -- "PromQL queries" --> prom
  operator --> graf
  operator --> am

  classDef p0 fill:#e8f0fe,stroke:#4a6fa5,color:#000
  classDef p1 fill:#e6f4ea,stroke:#3b7d4f,color:#000
  classDef p2 fill:#fde8d7,stroke:#c0612b,color:#000
  classDef p2chg fill:#e6f4ea,stroke:#c0612b,stroke-width:3px,stroke-dasharray:6 3,color:#000
  classDef p0chg fill:#e8f0fe,stroke:#c0612b,stroke-width:3px,stroke-dasharray:6 3,color:#000
  class login,redis,prom,am,graf,operator p2
  class nginx,app1,app2,pg p2chg
  class idx,doc p0chg
  class schema,backup,dumps p1
```

Legend:
- **New:** `login.html`, Redis, Prometheus, Alertmanager, Grafana, Operator.
- **Changed:** nginx (WebSocket location, limits, optional login rate limit), app1/app2 (auth, ownership, Socket.IO, Prometheus metrics), Postgres (users, sessions, `owner_id`), `index.html`/`doc.html` (401 redirect, socket client).
- The `schema` service also gains migration `002` (content change only, not marked).

### Approved plan: sub-phases
1. **2a Identity and ownership:** migration 002, auth endpoints, cookie session, ownership on all document routes, `login.html`, Phase 1 test updates. AC1, AC2, AC4, AC8 (api).
2. **2b Real-time:** Socket.IO, Redis, nginx WebSocket location, deltas and `saved`, `doc.html` socket client (R1-R6, including R4), the P2-S3 "retrying" UX for 503. AC3, AC5, AC6, failover/reconnect, degraded Redis.
3. **2c Monitoring:** `/metrics/prometheus`, Prometheus, Alertmanager, Grafana, rules and their tests. AC7.
4. **2d Verification and documentation:** full suite from a clean checkout, load test with logins (NFR1), SLA test (AC9), `sessions` data excluded from backups (P2-S6), as-built diagram, summary and handoff.

Sub-phase 2a was completed and approved on 2026-11-12 (P2-S5, P2-S6).

Sub-phase 2b was completed on 2026-11-13; its implementation decisions B1-B13 were approved the same day (P2-S7). The architect's manual two-tab browser check passed and it was committed.

Sub-phase 2c was completed on 2026-11-13; its implementation decisions M1-M14 were approved the same day (P2-S8). The full suite passes. The architect checked the Grafana dashboard and a firing alert by hand.

Sub-phase 2d was completed on 2026-11-14; its decisions V0-V5 (as-built diagram, NFR1 test, deploy measurement, SLA test, sessions excluded from backups, clean-checkout runs the SLA test) were approved the same day (P2-S9).

5. **2e WorkOS identity (added 2026-11-16, in PLAN):** reopens P2-D2. WorkOS proves identity (email/password and Google sign-in); our own sessions stay. Approved: P2-E1 to P2-E9, and the 2e plan (target diagram, sub-phases 2e-1 to 2e-4, test plan in `phase2e-plan.md`; P2-E10). Runs before the Phase 3 worksheet. **2e-1 in progress (2026-11-16):** the architect set up the WorkOS staging environment (keys in the git-ignored `.env` only); the localhost check (P2-E4) and the hash-import check (P2-E7 a) passed; the Google linking check (P2-E7 b) passed (linked in both import modes). Decisions P2-E11 (import as not verified) and P2-E12 (legacy 8-character rule) approved. **Open check (c) in P2-E11 must run before 2e-3**; it does not block 2e-2. **2e-2 implemented and approved (2026-11-16; manual check passed; findings in P2-S11):** migration 003, WorkOS mode behind `AUTH_PROVIDER` (default `custom`), C11-C14, L1-L4 (P2-S10), the fake WorkOS in the test stacks. Last full run (`DEPLOY_SOURCE=worktree npm test`): docs 2/2, api 91/91, load 3/3 (NFR1 callback p95 21.2 ms at 6 logins/s, all 360 logins made a session), stack 31/33. The two failures: clean-checkout (the new files are not committed yet, expected) and the `/metrics/prometheus` test (the host's DNS now adds `search .`, with which the `wget` inside the Prometheus image cannot resolve any name; reproduced outside the test with a fresh container and fixed by overriding the search domain; not caused by 2e-2). Mutation checks: attaching by an unverified email is caught by `stack/auth-legacy.test.js`; skipping the state check and not storing the WorkOS session id are caught by `api/auth.test.js`. After the DNS fix (P2-S11) the Prometheus test passes. **2e-3 revised (P2-E13): no import; back up, wipe the data, WorkOS only.** Plan and W1-W4 approved (P2-S12). **2e-3 implemented (2026-11-16):** `scripts/wipe-data.sh`, migration 004, the legacy path, the rollback flag, `login-legacy.html`, scrypt and the legacy tests removed; WorkOS values required by Compose; README deploy needs WorkOS first. Last full run (`DEPLOY_SOURCE=worktree npm test`): docs 2/2, api 89/89, load 3/3 (NFR1 callback p95 20.2 ms, 360/360 logins made a session), stack 27/28; the one failure is clean-checkout (new files not committed yet, expected). Mutation checks: keeping `password_hash` fails AC1 check (3) (`stack/auth.test.js`); wiping before the dump fails `stack/wipe.test.js` (the dump restores 0 users). Migration 004's guard checked by hand on a scratch database at the 003 state with a user without a WorkOS id: it stops with its message and changes nothing (not part of `npm test`). **Dev stack wiped and upgraded (2026-11-16, on the architect's yes):** the first run stopped before deleting anything because `./backups` belonged to root (created by Docker on Nov 10; the same cause made the `backup` service unhealthy, so the dev stack had no hourly backups since then); after the architect changed the owner, `wipe-data.sh` wrote `backups/manual/collabdocs-pre-wipe-20261116T144500Z.dump` (7,876 bytes; `pg_restore --list` shows the `users`, `documents` and `schema_migrations` data; a restore into a scratch database gave 3 users, 0 sessions, 4 documents, the counts before the wipe minus the session rows that are never dumped), then emptied the tables (users 0, sessions 0, documents 0). The restart applied `004_workos_only.sql`; `users` now has `created_at, email, id, workos_user_id`, all `NOT NULL`. All services are healthy, including `backup` (first hourly dump written right after the restart). Smoke check: `/login.html` shows the WorkOS sign-in, `GET /api/auth/login` redirects to WorkOS, `POST /api/auth/register` answers 404. **2e-4 done (2026-11-16, F1-F4 approved in P2-S13):** the as-built diagram at the top of this file, P2-D5's table with WorkOS (AC9 self-test updated to the new chosen rows), P2-D2 superseded, README runbook "Removing a user" (its SQL checked once on the dev stack with an unknown email: 0 rows), `phase2-summary.md` and `phase2-handoff.md` updated. Final run (`DEPLOY_SOURCE=worktree npm test`): docs 2/2, api 89/89, load 3/3 (NFR1 callback p95 20.8 ms, 360/360 sessions), stack 27/28 (clean-checkout, expected before the commit; the README deploy passed in 14 s). Opt-in `npm run test:workos`: 2/2 with the rotated staging key. **The architect's manual check on the dev stack passed** (Google sign-in and document persistence, logout re-prompts, a new email account sees an empty list; the optional linking check was skipped). Commit "Phase 2e: WorkOS identity" authorized by the architect on 2026-11-16; the clone-mode deploy and clean-checkout results after it are reported to the architect (not written into the committed file).

Test plan: `phase2-plan.md` section 6 (Phase 1 test updates for AC8 and one or more automated tests per acceptance criterion).

---

## P2-D1. Market hypothesis

**Affects:** P2-D2, P2-D4, P2-D5 (NFR5). **Status:** Choice approved.

- **Choice:** **B2C** (individuals, freemium). **Not optimized for:** SSO and compliance audits.
- **Why:**
  - CollabDocs targets individuals (students, writers, freelancers) with a free tier and a low-priced paid tier. Deals are per-user and tiny, and there is no sales cycle.
  - One multi-tenant cloud deployment and self-serve email/password signup match that shape. The compliance posture is privacy basics only, with no SOC 2 or FedRAMP.
  - The ~99.5% B2C availability target is the only one the approved single-host architecture (P1-D1, P1-D3) meets: 99.85%, or 99.75% strict, see P2-D5. So Phase 2 needs no re-architecture.
  - The approved sizing (bursty, high-MAU, low revenue per user) is a B2C shape.
- **Considered:**
  - **B2C (chosen).**
    - Advantages: no sales cycle; custom email/password auth is sufficient; the SLA target is met on one host; consistent with the Phase 1 sizing.
    - Disadvantages: low ARPU ($0-5/user/month), so per-MAU vendor costs dominate; direct competition with free incumbents.
  - **B2B SMB teams** (self-serve, $8-15/seat/month, sales cycle of days to weeks).
    - Advantages: real revenue per seat; fits Phase 4 sharing.
    - Disadvantages: the ~99.9% target is missed by the current architecture (99.85%), and closing it needs a second host plus HA Postgres (re-architecture); SSO and SOC 2 are requested early.
    - One of the three planning perspectives preferred this market.
  - **B2G.**
    - Advantages: large contracts.
    - Disadvantages: 6-18 month sales cycles; FedRAMP or equivalent audits; on-prem or data-residency deployment; a ~99.95%+ target. Not credible for one developer.
- **Tradeoff:** Given up:
  1. **Enterprise identity and compliance** (SSO/SAML/SCIM, audit trails, SOC 2).
  2. **Revenue per user.** The product must be cheap to run per MAU, which pushes every other Phase 2 choice toward $0-license components.
- **Revisit when:** paying teams, not individuals, become the main revenue, or a customer asks for SSO, a compliance audit, or an SLA above 99.5%. That reopens P2-D2 (toward WorkOS), P2-D4 and P2-D5 (the two architectural changes listed there).
- **Confirmed (2026-11-24, Phase 6):** Considered, Tradeoff and Revisit when explained back by the architect (ADR 0002).

---

## P2-D2. Authentication: provider, credential form, password hashing

**Affects:** FR1, FR2, NFR1, P2-D1. **Status:** Choice approved (2026-11-12). **REOPENED on 2026-11-16 by the Software Architect; SUPERSEDED on 2026-11-16 as built in 2e:** provider and password hashing by P2-E1 and P2-E13 (WorkOS is the only login, no passwords are stored); the credential form (opaque server session) is kept.
- **Reason for reopening:** the architect wants **Google sign-in** and wants **password security handled by a managed provider** instead of by us. These are items 1 and 2 of this decision's Tradeoff ("managed security" and "MFA, social login and SSO"). The switch is made now, while only a few components depend on auth (`requireUser`, the Socket.IO handshake, `join`, logout, the session sweep), instead of after Phase 3 and Phase 4 add more dependents. The market stays B2C (P2-D1 is not reopened).
- **What changes:** the **provider** (custom → WorkOS) and the **password hashing** (scrypt is removed after the cutover) are superseded by **P2-E1** once sub-phase 2e is built. The **credential form** (opaque server session in our `sessions` table) is **kept**.
- The text below is the historical record of the 2a-2d system; it no longer describes the running system for provider and hashing.

- **Choice:**
  - **Provider:** custom (own `users` and `sessions` tables in Postgres, own endpoints C5-C8).
  - **Credential form:** an opaque server session.
    - A random 32-byte token goes in an `HttpOnly; SameSite=Lax` cookie.
    - Only its SHA-256 hash is stored, in `sessions`, with a fixed expiry.
    - Logout deletes the row.
  - **Password hashing:** `scrypt` from `node:crypto`, async API only (no new dependency).
- **Why:**
  - **NFR1 math.** One scrypt hash ≈ 50 ms plus one indexed DB read ≈ 1-2 ms gives a login of ≈ 50-85 ms of server time. That is about 2x margin to 200 ms, and measurable locally.
    - Login rate at MVP: 1,000 users with 30-minute sessions ≈ 0.6 logins/s; a ×10 burst ≈ 6/s; at 10x scale ≈ 60/s.
    - 60/s × ~70 ms ≈ 4.2 core-seconds per second, against 2 replicas × 4 libuv threads = 8. About 52% utilization, so re-tuning, not re-architecture (NFR4).
  - A hosted login (Auth0 or WorkOS) needs 2-3 WAN round trips (≈ 300-600 ms), so NFR1 is hard to meet and impossible to test offline.
  - **1-year cost** (worksheet price model):
    - Auth0: S-A ≈ $600-900; S-B ≈ $119,400-179,100 (5,970,000 billable MAU-months × $0.02-0.03).
    - WorkOS: $0 in both scenarios.
    - Custom: ≈ $2,400 in both (8 h build + 2 h/month upkeep = 32 h × an assumed $75/h; $0 license, no new infrastructure).
    - Under B2C ARPU (P2-D1), the Auth0 ramp is unaffordable.
  - **P2-D5:** in-app auth adds no availability factor. A vendor adds ×0.999.
  - **Testability:** every acceptance criterion needs an automated test that runs from a clean checkout. A hosted provider needs a tenant and secrets that a clean checkout does not have.
  - **Opaque session vs JWT:** logout really revokes (FR1), and both replicas share sessions through Postgres, so the app tier stays stateless (P1-D1). The cost is one indexed PK read per request, about 1 ms, which is ≈ 400 reads/s at MVP and ≈ 4,000/s at 10x, inside P1-D2's sized range.
  - **scrypt vs bcrypt:** built into Node, async, memory-hard, and keeps the no-new-dependency posture of P1 item 7A.
- **Considered:**
  - **Provider:**
    - **Custom (chosen).** Advantages: NFR1 met with margin; no SLA factor; offline-testable; fits the course goal. Disadvantages: every security flaw is ours; no MFA or social login; about 32 h/year of labor.
    - **Auth0.** Advantages: mature; MFA, social login and breach detection included; the vendor carries the liability. Disadvantages: cost explodes on the ramp; WAN dependency on login (NFR1); ×0.999 in P2-D5; not offline-testable.
    - **WorkOS.** Advantages: $0 at our MAU; SSO-ready for a B2B move. Disadvantages: the same NFR1, SLA and offline-test problems as Auth0; lock-in of user records.
  - **Credential form:**
    - **Opaque server session (chosen).** See Why.
    - **JWT in an HttpOnly cookie.** Advantages: no DB hit per request (<0.1 ms verify). Disadvantages: logout cannot revoke before expiry without a denylist (which is a DB lookup again); a signing key to manage and rotate.
    - **Bearer token in `localStorage`.** Readable by any XSS. Rejected.
  - **Hashing:**
    - **scrypt (chosen).**
    - **bcrypt.** Advantages: the worksheet's named option, equally valid. Disadvantages: a native addon in the Alpine build.
- **Tradeoff:** Given up:
  1. **Managed security:** patching, breach response and breached-password detection are ours.
  2. **MFA, social login and SSO** for free.
  3. About 1 ms per request for the session lookup.
- **Revisit when:** P2-D1 moves to B2B (SSO requested, so WorkOS), MFA becomes a requirement, a security incident occurs, or session lookups show in database CPU at 10x (then a cache, or a short-lived JWT plus a refresh token).
- **Confirmed (2026-11-24, Phase 6):** Considered, Tradeoff and Revisit when explained back by the architect (ADR 0004).

---

## P2-D2b. Authentication: security rules and status order

**Affects:** FR1, FR2, AC2, AC4, AC7. **Status:** Choice approved.

- **Choice:**
  - **Responses:**
    - **401** `{ "error": "Authentication required" }` for a missing, invalid or expired session on every document endpoint and on the real-time handshake.
    - **404** (not 403) for another user's document.
    - A **generic 401** "Invalid email or password" on a failed login.
    - **409** on a duplicate email at registration (C5).
  - **CSRF:** `SameSite=Lax` cookie, and write endpoints accept only `application/json`.
  - **Brute force:** nginx `limit_req` on `/api/auth/login` and `/api/auth/register`.
  - **TLS: recorded as a known gap.** The stack serves plain HTTP, so in a real deployment cookies travel unencrypted. TLS termination is not built in Phase 2.
  - **Status order on every document request** (the socket handshake uses the same order, with `connect_error` codes `"unauthorized"` / `"unavailable"`):
    1. No cookie, or a token of the wrong format → **401**, without touching the database.
    2. The session lookup throws (database unreachable or timed out) → **503** `{ "error": "Storage unavailable" }`.
    3. The lookup succeeds but finds no valid session → **401**.
    4. Then validation (400), the ownership-filtered query (404), the version check (409), and storage errors inside the handler (503).
- **Why:**
  - AC2 asks for a "clear, distinguishable failure". 401 is distinct from 400, 404, 409 and 503, and it comes before validation, so it reveals nothing about ids or bodies.
  - 404 for another user's document does not confirm that the id exists (AC4).
  - The status order prevents a database outage from looking like a logout. A 503 keeps the user's text and session in the browser, while a 401 sends them to login. It also keeps AC7 meaningful: authenticated traffic during a database outage produces 5xx, not 4xx.
  - The duplicate-email 409 accepts an enumeration risk for B2C signup UX, mitigated by the rate limit.
- **Considered:**
  - 403 for another user's document. Rejected: it confirms existence.
  - 401 on any session failure, including the database being down. Rejected: an outage would look like a logout and AC7 would see 4xx instead of 5xx.
  - A generic 202 "check your email" on registration (no enumeration). Rejected: there is no email delivery in the stack, and the UX is worse.
  - Building TLS now. Rejected: not in the worksheet; recorded as a gap instead.
- **Tradeoff:** Given up:
  1. **Registration privacy:** the 409 reveals that an email is registered.
  2. **Transport security** until TLS is added.
  3. The rate limit can slow a legitimate user behind a shared IP.
- **Revisit when:** any deployment outside a trusted local machine (TLS becomes mandatory), email delivery is added (then switch registration to the non-enumerating 202), or rate-limit rejections show up for legitimate users.
- **Confirmed (2026-11-24, Phase 6):** Considered, Tradeoff and Revisit when explained back by the architect (ADR 0004).

---

## P2-D3. Real-time mechanism and cross-replica fan-out

**Affects:** FR3, NFR2, NFR4, AC3, AC5, AC6. **Status:** Choice approved.

- **Choice:**
  - **Mechanism:** Socket.IO with `transports: ['websocket']` (no long-polling, so no sticky sessions), one room per document.
  - **Fan-out:** Redis 7 pub/sub through the Socket.IO Redis adapter, with no persistence. A **soft dependency**, with these client settings:
    - offline queue disabled on the publisher (the subscriber keeps it, see P2-S7 B5);
    - an `error` listener on both pub and sub clients, and a PING watchdog for a hung Redis (P2-S7 B6);
    - startup does not wait for Redis (the apps do not depend on Redis being healthy in Compose);
    - the local room emit never waits for the publish;
    - a metric `realtime_pubsub_errors_total` and an alert `RealtimeFanoutDegraded` (built in 2c, P2-S8 M8 and M13; the errors are also logged, P2-S7 B11).
  - **Late replay after a hung Redis is accepted (P2-S7 B1).** A *stopped* Redis drops the publishes made during the outage. A *paused* (hung) Redis still accepts them on TCP and runs them when it resumes, so the other replica can receive outage edits late. This is harmless: a client applies a delta only if its base hash equals its own text (R1), so a stale delta is never applied on a mismatched base.
  - **nginx:** a `location /socket.io/` with HTTP/1.1 Upgrade headers and `proxy_read_timeout` ≥ 60 s; raised `worker_connections` and `worker_rlimit_nofile`; per-replica paths `/_replica/app1|app2/socket.io/` for tests.
  - **Client:** reconnect with jittered backoff.
- **Why:**
  - Socket.IO gives rooms (AC6 isolation), handshake middleware (AC3), heartbeats and reconnect. At $0 and inside the app process, it adds no P2-D5 factor.
  - The websocket-only transport keeps P1-D1's round-robin and passive failover unchanged.
  - **Fan-out math:** 400 typists at MVP peak × ≤ 10 deltas/s = 4,000 msgs/s; at 10x, 40,000 msgs/s. With 100-200 B deltas that is 0.4-0.8 MB/s and 4-8 MB/s. One Redis node handles about 100,000 msgs/s.
  - Postgres LISTEN/NOTIFY would put that load on the database that holds the writes; NOTIFY serializes at commit.
  - The soft-dependency settings mean a Redis outage degrades only cross-replica live updates. Persistence and same-replica peers keep working (Resilience, ranked second). `stack/realtime-redis-degraded.test.js` proves this for a stopped and for a paused Redis: same-replica delivery stays at baseline latency, both replicas stay up, REST and new handshakes work, memory stays flat.
  - **NFR4 sketch:** at 10x (about 15,000 sockets, 40,000 delta msgs/s, 4,000 writes/s) we add stateless app replicas behind nginx. Each holds a few thousand sockets at about 50 KB each, and no stickiness is needed. nginx descriptor limits are raised (two per socket). Fan-out moves to the sharded Redis adapter, so each replica receives only the rooms it hosts. Persistence stays at Phase 1's 4,000 writes/s on one Postgres. All of this is re-tuning, not re-architecture.
- **Considered:**
  - **Mechanism:**
    - **Socket.IO, websocket transport only (chosen).** Disadvantages: its own protocol on top of WebSocket (library lock-in); tests need `socket.io-client`.
    - **Pusher / Ably.** Advantages: managed SLA, global edge. Disadvantages: ≈ $588+/year; ×0.999 in P2-D5; lock-in; a WAN hop on every edit; not offline-testable.
    - **Raw WebSocket (`ws`).** Advantages: plain protocol; Node's built-in client can test it with no test dependency. Disadvantages: rooms, heartbeats, reconnect, handshake auth and fan-out are ours to build (worksheet: ~40 h).
  - **Fan-out:**
    - **Redis pub/sub (chosen).** Disadvantages: one more container and a new single point of failure for cross-replica delivery.
    - **Postgres LISTEN/NOTIFY.** Advantages: no new container. Disadvantages: real-time load on the critical database; commit serialization at 10x.
    - **nginx consistent hash on the document id** (no fan-out). Advantages: no new component. Disadvantages: after a failover or recovery, two sessions on one document can land on different replicas and silently stop seeing each other.
- **Tradeoff:** Given up:
  1. **Protocol neutrality:** only Socket.IO clients can join.
  2. **A single-container data tier:** Redis is a new component to run.
  3. **Cross-replica live updates during a Redis outage** (accepted degradation, detected by the alert).
  4. **Timely-or-never delivery after a hung Redis:** outage edits can arrive late (P2-S7 B1); they are made harmless by R1, not prevented.
- **Revisit when:** one Redis node passes about 50% CPU (move to the sharded adapter or Redis Cluster); the availability target needs a replicated or managed Redis; non-browser clients need the channel; or `stack/realtime-redis-degraded.test.js` cannot be made to pass (then Redis counts as a hard dependency in P2-D5).
- **Confirmed (2026-11-24, Phase 6):** Considered, Tradeoff and Revisit when explained back by the architect (ADR 0005).

---

## P2-D3b. Conflict model, save cadence and payload

**Affects:** FR3, NFR2, NFR4, P1-FR3, AC5. **Status:** Choice approved. Revisits P1-D2b; the version/409 is kept. **SUPERSEDED on 2026-12-01 by P2-F1** (sub-phase 2f): sharing (Phase 4) created multiple editors per document, which is this decision's own "Revisit when" trigger, and the architect chose a CRDT (Yjs). What stays valid from this decision, and what is replaced, is listed at the end of this section.

- **Choice:**
  - **NFR2 clock:** from the input event in session A to the textarea update in session B.
  - **Conflict model: "live apply on matching base; divergence detected; first save wins, second save gets 409".** There is no merge, and the P1-D2b conditional write remains the persistence guard.
  - **Cadence: decoupled.** Local edits are broadcast as deltas throttled to 100 ms over the socket. Persistence stays the REST PUT on the existing 1 s debounce (P0-5, unchanged).
  - **Payload:** `edit { docId, base, from, to, text }`, where `base` is the hash of the sender's whole text before the delta. After each successful PUT the server emits `saved { docId, version, hash }`, where `hash` is the hash of the stored content.
  - **Client rules R1-R6.** Per-session state: `text`, `version`, `localDirty` (set only by local input), `diverged`, `lineage` (text hashes held since the session's last own input or save, grown only through R1).
    - **R1:** apply a remote delta only if `base == hash(text)` and the session is neither dirty nor diverged.
    - **R2:** a GET may replace the text only when the session is not dirty.
    - **R3:** a base mismatch while dirty sets `diverged`. The session stops applying remote deltas, shows a non-blocking notice, and keeps its autosave. A base mismatch while clean triggers an R2 resync.
    - **R4:** the `localStorage` draft is written on every local input event. It is removed only after a 200 whose content equals the current text.
    - **R5:** the conditional PUT is the only arbiter. The second writer gets 409 and the P1 banner, and its text stays in the textarea and the draft.
    - **R6:** adopt `saved { v, h }` only if the session is not dirty, not diverged, and `h ∈ lineage`. Otherwise ignore it and keep `version`.
  - **`diverged` resets only** when the session knows the stored base of its text exactly:
    1. its own PUT returns 200 (`version` from the response, `lineage = {hash(sent text)}`; `localDirty` stays set if input arrived after the PUT was sent);
    2. a GET replaces its text ("Reload" after a 409, a page load, or a clean-session resync, including after a socket reconnect).
    R6 is not a reset trigger (it requires `diverged == false`). While the 409 banner shows, the session stays diverged until Reload.
  - **Hash:** full SHA-256 of the UTF-8 text (64 hex characters) for both `base` and `saved.hash`, on client and server. `lineage` is capped at the 256 most recent hashes. No collision handling is built: "SHA-256 collisions do not occur" is an accepted assumption.
- **Why:**
  - **NFR2 math:** throttle ≤ 100 ms + client → nginx → app ≈ 5-50 ms + Redis ≈ 1 ms + app → peer ≈ 5-50 ms ≈ 110-200 ms. About 2.5x margin to 500 ms.
    - The 1 s debounce alone would take 2x the budget, and while someone types continuously it never fires at all.
  - **Write-load math** (400 typists at MVP peak, 4,000 at 10x):
    - persisting every keystroke would be 2,000 / 20,000 writes/s;
    - a 250 ms save throttle would be 1,600 / 16,000;
    - decoupling keeps the validated Phase 1 figures of 400 / 4,000 (NFR4).
  - **Payload math:** full-content broadcasts would be 4,000 msgs/s × 20 KB = 80 MB/s at MVP and 800 MB/s at 10x. Deltas are 0.4-0.8 MB/s and 4-8 MB/s.
  - **Conflict model:** one owner per document (FR2) means peers are the same user's other tabs or devices, so real collisions are rare. Consistency ranks fourth, so a merge engine is not justified.
  - **P1-FR3 (no silent loss) still holds end to end:**
    - R1-R3 never replace a session's unsent input.
    - R4 keeps that input in a draft.
    - R5 makes the loser explicit.
    - R6 closes the remaining hole: a session can hold the stored version only through its own 200, a GET, or R6, and each of these guarantees its text equals, or descends from, the stored text at that version. So a successful PUT can never drop stored text the session has not seen.
  - **Hash length:** a collision in R6 would be a silent overwrite, so the hash is chosen to make collisions impractical instead of handled. Even 64 bits would give about one false match per 57,000 years at 10x (40,000 checks/s against at most 256 lineage entries); 256 bits costs only +48 B per message (≈ 0.2 MB/s at MVP, ≈ 2 MB/s at 10x) and well under 1 ms per 20 KB hash.
  - **Invariant:** every text a tab shows is stored, or its own unsent input (in its draft, and after a 409 in its banner), or a clean mirror of another session's unsent input (in that session's draft).
- **Considered:**
  - **The chosen model.** Advantages: P1-FR3 holds; Phase 1 conflict tests keep their meaning; smallest change.
  - **Pure LWW (drop the required version).** Advantages: simplest. Disadvantages: silent loss; breaks P1-FR3. Rejected.
  - **CRDT (e.g. Yjs).** Advantages: true merge; distributable. Disadvantages: the stored content becomes a binary CRDT state, which changes the document shape and the version mechanism; 20-40 h of work.
  - **OT.** Disadvantages: needs a single sequencer per document across replicas; the most complex option.
  - **Cadence alternatives:** persist every keystroke, or persist with a 250 ms throttle and broadcast after the commit (a single write path, simpler, one perspective's preference). Both break the Phase 1 write sizing (see Why). Keeping the 1 s debounce as the only path breaks NFR2.
  - **A 2 s persistence debounce** (the worksheet's example). It halves writes, but changes the Phase 1 UI timing and its tests, and with decoupling it does not affect NFR2.
  - The earlier label "LWW live view" was dropped as inaccurate. Nothing in this model lets the last writer win silently.
- **Tradeoff:** Given up:
  1. **Automatic merge:** the losing session merges by hand ("Copy my text", "Reload", paste).
  2. **A consistent live view during a collision:** the two sessions show different text until the user resolves it.
  3. **Spurious 409s:** if both sessions edit within the same ~1 s save window, even one after the other, one can get a 409 although its text already contains the other's edit.
  4. **A single write path:** live text runs up to about 1 s ahead of stored text. If every session crashes, the last second exists only in the drafts.
- **Revisit when:** Phase 4 sharing brings multiple editors per document (collisions become normal, so CRDT); measured NFR2 p95 approaches 500 ms; the divergence or 409 rate shows users hitting collisions often; or the hash is ever truncated for bandwidth (then PUT must also carry the base hash and the server must check it).
- **Confirmed (2026-11-24, Phase 6):** Considered, Tradeoff and Revisit when explained back by the architect (ADR 0006).
- **Superseded (2026-12-01, by P2-F1):**
  - **Reason:** the "Revisit when" trigger above fired. Phase 4 sharing gives a document several editors, so two people typing at the same moment is now a normal case, and "no merge, first save wins, second gets 409" makes the second typist merge by hand.
  - **Replaced:** the conflict model (live apply on matching base, divergence, first save wins), the `edit { docId, base, from, to, text }` payload, and client rules R1-R6 (and with them the R1-R9 behaviours that are built on a text base; which of R7-R9 carry over is decided in the 2f plan).
  - **Kept:** the NFR2 clock definition and its 500 ms budget; persistence decoupled from broadcast, with the 1 s debounce; the `saved { docId, version, hash }` event with `hash` the SHA-256 of the stored content; `PUT /api/docs/:id` with its version/409 (P2-F1 a, sub-choice (i)).
  - **Status of the details:** the text above is kept unchanged as the record of what Phases 2-5 built. P2-F1 replaces it only when sub-phase 2f is built.

---

## P2-F1. Concurrent editing with a CRDT (Yjs): sub-phase 2f

**Affects:** FR3, NFR2, NFR4, P1-FR3, AC3, AC5, P1-D2b, P2-D3b, P2-D3c (channel authentication), P4-D4, P4-D5, P5-D5, P5-D6, P6-D6. **Status:** Choice approved by the architect (2026-12-01) for parts a, b, c (option C1) and d. **Explain-back status (2026-12-01):** parts a, b and b3 are confirmed. Parts b2, c and d, and P2-F2, are approved with Tradeoff and Revisit when still DRAFT; the architect paused the explain-back and will do them together at the 2f-6 summary, if there is time. **Approved 2026-12-01 as well:** the id P2-F1, the numeric limits of part c, the port interface (part a), and offline persistence in IndexedDB (part b2). **DRAFT items:** Considered, Tradeoff and Revisit when of every part, final only when the architect confirms he can explain them. Decision "e" (the test-freeze exception) is recorded as P2-F2. **Amended 2026-12-01 after a three-reviewer vote** (storage and consistency, client and UX, testing and operations; independent read-only reviews of the plan and of P2-F1 and P2-F2): decisions D1-D5 in part a, the PL-4 numbers in part a, the save-status rule (PL-6) in part b, and the smaller amendments listed in parts a, b, b2 and c. The 2f plan is drafted in `phase2f-plan.md` and is not approved yet; the container memory limits (provisional until spike S3) and the persist-failure alert rule `CollabPersistFailing` were approved on 2026-12-01 and are applied in 2f-4.

**Scope.** Sub-phase 2f is added to Phase 2 the way 2e was: its own plan, tests and summary. Phase 6 numbering is unchanged. The architect overrode the HowToWork rule "do not re-plan or re-implement earlier phases" for 2f only.

**Id note.** The architect first asked for the id P2-D3c. That id already names "Real-time channel authentication" (referenced from code comments and the summary table below), so this decision uses the 2e naming pattern for a sub-phase: P2-F1. The architect approved P2-F1 on 2026-12-01.

**Explained back by the architect (2026-12-01), recorded as the reason OT was not considered further:** in OT an edit is a position ("insert X at index 5"), so two concurrent edits must be transformed against each other, which works only if one place decides their order. With two stateless replicas this needs sticky routing or a lock so one replica owns each document, failover when it dies, and transform functions we must write and maintain. In a CRDT every character has a unique id and an insert says "after character abc", so merging gives the same result in any order, and applying an update twice changes nothing: updates may arrive through either replica, in any order, more than once. *Added by the assistant, accepted by the architect when recorded:* the replicas do not only relay; they apply updates to an in-memory Yjs document to derive the text projection, and stay stateless because that document can be rebuilt from the database. Yjs also repairs a missed update (Redis pub/sub is at-most-once) when a client reconnects and exchanges its state with the server, so Redis stays a soft dependency (P2-D3).

### a. Storage model

- **Choice:**
  - **A1, snapshot of the merged Yjs state.** `documents` gets a column `ydoc bytea` (migration 006) holding the merged Yjs state. `documents.content` stays as the **text projection** derived from that state on every save, so the document shape `{ id, title, content, version, createdAt, updatedAt }`, the list, revisions, hashes and the `saved` event keep working.
  - **Saved debounced**, about 1 s per document, as today (P2-D3b cadence). A replica applies incoming updates to its in-memory Yjs document and relays them at once. Persisting is "load the stored state, merge the in-memory state, write with a compare-and-set on the stored state, retry on a lost race". Merging is commutative, so the retry converges and two replicas persisting the same document cannot lose each other's updates.
  - **`version` becomes a persist counter** (it grows by one per persist). It no longer guards editor writes.
  - **Sub-choice (i), `PUT /api/docs/:id` is kept** with its contract, version check and 409. It is a "replace the whole text" snapshot API: the server applies it as one replace transaction on the merged state, and a stale version still gets 409. The editor page stops using it. (Option (ii), removing it, was not chosen.)
  - **Layering (P5-D5):** the `yjs` library is imported only in a new adapter under `src/infrastructure/adapters/`, behind a new port in `src/infrastructure/ports/`. **The port interface is shown to the architect before implementation.** The storage port change (`saveContent` and its repository implementations) follows the same rule: contract file and both implementations, with approval.
  - **The accepted window:** updates applied on a replica but not yet persisted (about 1 s) live in that replica and in the clients that sent them. If the replica dies, each client resends what the server lacks when it reconnects (Yjs sync). The architect accepted this window.
- **Why:**
  - **NFR4 write load.** Persisting per document per second keeps the validated 400 writes/s at MVP peak and 4,000 at 10x. An update log (A2) writes every update: with the P2-D3b arithmetic (400 typists, about 5 keystrokes/s) that is 2,000 / 20,000 writes/s, five times the validated figure; batching it brings the loss window back.
  - **P1-FR3 (no silent loss) and FR3.** A CRDT merge never drops a concurrent edit, which "first save wins" did by construction. NFR2 keeps its budget: the relay path is the P2-D3b path (throttle at most 100 ms, plus the same hops, about 110-200 ms); the Yjs encode and apply per update is expected to be small, but that is an assumption to be measured in 2f.
  - **Compaction is built in.** A merged state is already garbage-collected, so A1 needs no separate compaction job.
  - **Contract stability.** Keeping `content` as a projection and `PUT` with its 409 keeps the document shape, the list shape, `saved`, and the Phase 1 API tests meaningful.
- **Considered:**
  - **A1: merged-state snapshot, debounced (chosen).** Advantages: NFR4 unchanged, built-in compaction, smallest change. Disadvantages: the 1 s window; a compare-and-set merge on persist.
  - **A2: append-only update log plus snapshots and compaction.** Advantages: every update durable on arrival; a history source. Disadvantages: about 5x writes unless batched (and batching brings the window back); a compaction job; reopens P6-D6.
  - **A3: Yjs state only in memory, rebuilt from the text on load.** Advantage: trivial storage. Disadvantages: after a restart the CRDT identities are lost, so a stale or offline client can no longer merge. Rejected.
  - **(ii) Remove `PUT`.** Advantage: one write path. Disadvantage: Phase 1 API tests (`concurrency`, `crud`, `persistence`) lose their meaning. Not chosen.
- **Tradeoff** (DRAFT, extended 2026-12-01 for D1-D3 and PL-4): the 1 s window of updates that exist only on one replica and on clients (a SIGTERM flushes it); a late joiner's state on its replica can be about 1 s behind, because replicas learn each other's updates only at the persist tick (D1); two write paths (Yjs persist and `PUT`) that must both keep `content`, `ydoc` and `version` consistent; `version` loses its meaning as a write guard for the editor, so a stale `PUT` gets 409 much more often; a PUT or restore flushes only its own replica, so text unpersisted on the other replica survives as fragments (D2); a document with unpersisted state is never evicted, so memory is bounded only by the cap of 500 open documents and the dirty-bytes cap, and a replica at the cap refuses new opens (PL-4).
- **Revisit when** (DRAFT, extended 2026-12-01): a requirement asks for per-update durability, or sync repairs after a replica loss are seen in production; measured persist writes approach the NFR4 sizing, or the size of a rewritten `ydoc` per persist makes the persist too costly (spike S3 and the load test); S3 shows that a late joiner's 1 s staleness or a stale pre-check byte count matters (then add the server-side Redis subscription); documents above about 4 MiB in memory (then the architect chooses among options); or P6-D6 is reopened for an operation log.
- **Confirmed (2026-12-01):** Considered, Tradeoff and Revisit when of part a explained back by the architect. His explanation covered the 1 s window and the browser resend, the 1 s lag on the other replica, the more frequent 409s, the flush that covers only its own replica, the refusal to open documents when a replica is full of unsaved ones, and the reopen triggers (never lose an update, production repair or write-load problems, the lag mattering, documents too large for memory). Two items stay in the record that his explanation did not name: the two write paths that must keep `content`, `ydoc` and `version` consistent (guarded by the open-time check, D3), and the P6-D6 trigger (reopened only if an operation log is adopted).
- **Contracts and tests this part changes:** table `documents` (migration 006); the storage port `saveContent` and both implementations; `Document.save` and the "stale version" slot of the status order (P4-D2); the meaning of `version`. Frozen tests whose meaning is affected: `tests/unit/domain-document.test.js`, `application-documents.test.js`, `tests/api/concurrency.test.js`, `tests/api/crud.test.js`, `tests/stack/persistence.test.js`, `tests/stack/co-edit-two-users.test.js` (AC4: "one 200 and one 409 from live typing"). The list is made exact in decision e.

- **Port interface (approved by the architect, 2026-12-01, as drafted):** a new port file `src/infrastructure/ports/collab.js` (documentation only, like the other ports); the only adapter is `src/infrastructure/adapters/yjs.js`, the only file that imports `yjs`. The interface uses only `Uint8Array`, so the application layer never sees a library type.
  ```js
  /**
   * @typedef {Uint8Array} Bytes
   * @typedef {Object} CollabEngine
   * @property {(docId: string, stored: { ydoc: Bytes|null, content: string }) => void} open
   *   Builds the in-memory merged doc on this replica if it is not open. ydoc null (every document before
   *   migration 006): built from `content` as one insert. Idempotent.
   * @property {(docId: string) => void} close   Evicts an idle document.
   * @property {(docId: string, clientStateVector: Bytes) => { update: Bytes, stateVector: Bytes }} sync
   *   What this replica has and the client lacks, plus this replica's state vector (the client then sends what the server lacks).
   * @property {(docId: string, update: Bytes) => { ok: true, relay: Bytes } | { ok: false, reason: 'too_large'|'malformed' }} apply
   *   The cap (262,144 B), the pre-check (currentBytes + insertedBytes <= 102,400), then apply. Never throws on bad bytes.
   * @property {(docId: string) => { ydoc: Bytes, content: string, textBytes: number }} snapshot   For a persist.
   * @property {(docId: string, stored: Bytes) => { ydoc: Bytes, content: string }} mergeStored
   *   Merges the stored state into the in-memory one. Commutative, so a lost compare-and-set is retried by merging again.
   * @property {(docId: string, text: string) => Bytes} replaceText
   *   One transaction (delete all, insert): used by PUT and by restore; returns the update to relay.
   * @property {() => number} openCount   For a gauge.
   */
  ```
  - **Storage port, additive:** `DocumentState` gains `ydoc: Bytes|null`; `saveContent` gains an optional `ydoc: Bytes`; the compare-and-set stays on `version` (the persist counter), so the only new column is `documents.ydoc`. PUT and the persist both write `ydoc` and `content` together. The DTO mappers never expose `ydoc`, so the document shape and the two sha256-pinned characterization files are unchanged.
  - **Not in this port:** the persist timer, the new use cases and the new `Document` method. They change the application API (`createApplication`) and are drafted in `phase2f-plan.md` for approval.
  - **Redis binary payloads:** the realtime port changes `onEdit` into sync and update handlers, and the Redis fan-out must carry binary. This is not verified yet. The architect asked that it is verified **early in the 2f plan** (sub-phase 2f-1, spike S1), not at the end.

- **Amendments approved by the architect, 2026-12-01 (three-reviewer vote):**
  - **D1, how the replicas stay in step.** The live relay is unchanged: the Socket.IO adapter delivers an update to the other replica's *sockets*, and that replica's server code never sees it (`socketio.js` relays with `socket.to(room).emit`), so its in-memory Yjs document does not learn a peer's update from the relay. The repair is the **persist tick**: every persist merges the stored state into the in-memory state (`mergeStored`), writes with the compare-and-set, and, when the merge brought in anything new, **broadcasts the diff to the room's local sockets**. It is also the only repair that works when Redis loses a message. A **server-side Redis subscription** that applies peers' updates at once is **not built unless the S3 measurements show a need** (stale join state, or a stale byte count in the pre-check). A late joiner's sync can therefore be up to about 1 s behind on its replica; live updates reach it as before.
  - **D2, PUT and restore flush first.** A PUT or a restore first folds the replica's unpersisted state into the stored state (the flush), then applies `replaceText`; the revision (`before_restore` or checkpoint) is taken from the flushed text, so text typed in the last second reaches history. Implementation note: the flush is folded into the single write of PUT and restore, so a PUT stays "one read, then one write", which `handlers-docs.test.js` asserts. Unpersisted updates held by the *other* replica are not in this flush and survive as fragments (as in part d).
  - **D3, a deterministic seed and a consistency check on open.** A document with no `ydoc` is opened from its `content` with a **fixed client id and clock for the seed**, so two replicas that open it independently create the same item and the merge does not duplicate the text. On every `open`, if the projection of `ydoc` differs from `content` (an old replica or a rollback wrote `content` only), the state is rebuilt from `content` with the same seed. `saveContent` called without a `ydoc` clears it (NULL), so a stale `ydoc` can never outlive a newer `content`.
  - **D5, the application API.** `collab` is a required dependency of `createApplication` (PL-2 option a). `tests/helpers/application.js` supplies a fake `collab` in its `deps`, so the frozen application test files do not change. Which files change, and the two conditions, are in P2-F2. **Startup check (architect, 2026-12-01):** because `createApplication` does not check `collab` (so `route-shape.test.js` stays unchanged), `server.js`, the composition root, builds the engine and calls `assertCollabEngine`, which checks that every method of the port is present and makes the process exit with a clear message otherwise; the first PUT cannot be the first to find a missing engine. The function is unit-tested with `undefined`, a partial engine and the real one.
  - **PL-4, eviction (approved, with the numbers).** An open document is evicted **60 s after the last member left this replica and its last persist succeeded**, and never while it is dirty. **Cap: 500 open documents per replica**: at the cap the least recently used clean document is evicted first, and when none can be evicted a new open is refused as unavailable. A document is also evicted on delete. There is a cap on dirty bytes. The memory arithmetic is in `phase2f-plan.md` section 5c. **Container limits (approved by the architect on 2026-12-01 as provisional):** `mem_limit: 1536m` per replica, `--max-old-space-size=1152`, and a cap of 64 MiB of unpersisted update bytes per replica; the final numbers are set after spike S3, and if S3 shows documents above about 4 MiB in memory, the options are presented to the architect (not decided here).
  - **PL-3, the saver of a persist (approved by the architect, 2026-12-01).** The saver (`savedBy`, the revision's author) is the member whose update this replica accepted most recently since the last persist. If that editor loses the edit right or disconnects before the persist, nothing changes: the right is checked when the update arrives, not when the persist runs, so the accepted text is still written and the revision is still attributed to them. Stated limits: text typed by two people in one window is attributed to one of them; the revision rows are recomputed on every compare-and-set retry; the 10-minute and 1-minute revision rules read the previous persist's saver.
  - **Persist loop rules.** A dirty flag per document; a persist with no change writes nothing and does not bump `version`; the compare-and-set retry is bounded (5) and counted; `ydoc` is rewritten whole at each persist, so its size per persist is measured in spike S3 and reported by the load test (the NFR4 arithmetic depends on it).
  - **Shutdown.** SIGTERM flushes every dirty document before storage closes (today `server.js` closes the real-time server and storage without a flush, so every deploy would open the loss window).
  - **Delete while open.** `collab.close` on both replicas; a persist whose write finds no row treats the document as gone (the timer is dropped, no retry).
  - **Frozen document.** If the merged text of the two replicas exceeds `MAX_TEXT`, the document is **frozen for editors** (updates are answered `too_large`), a metric raises an alert, and the last persistable state is kept. This replaces "the live state stays in memory", which would lose the text at a restart.
  - **Idempotence.** A replayed update is not counted twice by the pre-check; an update with missing dependencies stays pending; both are tested.

### b. Editor binding

- **Choice:** **B2, a prebuilt, vendored CodeMirror 6 + `y-codemirror.next` bundle**, one committed file under `public/vendor/`, built by a one-off script (not part of the app's runtime or of `npm test`), with a **checksum test** that fails if the committed file changes. The `<textarea id="content">` is replaced by a CodeMirror editor element. **The real bundle size is measured at build time and reported to the architect** (an estimate of several hundred KB was given in the options; it is not measured).
- **Exception to `design-standards.md` rule 3 ("No build step, no CDN, no web font, no runtime external resource"):** approved by the architect (2026-12-01). What stays: no build step in the app or in `npm test`, no CDN, no runtime external resource; the page loads one same-origin file. What is allowed: one committed, pre-built file under `public/vendor/`, produced by a documented one-off script, guarded by a checksum test. The exception is recorded here and in `design-standards.md`.
- **Why:**
  - A custom binding on a `<textarea>` (B1) is the fragile part of a CRDT editor: cursor jumps, IME composition, and native undo breaking when the value is set from code. HowToWork says to avoid spending effort on low-level code detail, and B1 is that kind of code.
  - CodeMirror handles cursor, selection, IME and undo, and remote cursors and presence become possible later without another rewrite.
  - Both options need a vendored Yjs file, so the standards exception is needed either way; B2 adds footprint, not a new kind of exception.
- **Considered:**
  - **B1: `<textarea>` with our own Yjs binding.** Advantages: keeps the textarea (accessibility, mobile behaviour) and the `#content` id the tests read. Disadvantages: about 150 lines of subtle code (diff on input, relative positions for the cursor, Yjs `UndoManager` for undo).
  - **B2: vendored CodeMirror 6 + `y-codemirror.next` (chosen).** Advantages: the library handles the hard parts; remote cursors later. Disadvantages: a larger committed file; the textarea is replaced, so the UI tests that read `#content` change; a standards exception.
- **Tradeoff** (DRAFT, extended 2026-12-01): a larger committed binary-like artifact and a vendored dependency to update by hand, under an exception to "no build step" that needs a checksum, pinned versions and a size budget; CodeMirror's accessibility is good but is not a native `<textarea>`, so it needs its own criterion (AC-F14); every UI test that reads `#content` is rewritten; the vm tests cover only the page glue, and CodeMirror's own behaviour (R7-R9 in the real editor, IME, undo, the focus ring) rests on a real-browser smoke test run once per phase and a manual checklist.
- **Revisit when** (DRAFT, extended 2026-12-01): the measured bundle size passes the 600 KB budget or hurts first load on a slow phone connection; a security advisory or a needed upgrade makes the manual vendoring a burden; accessibility testing or the browser smoke test finds the editor worse than the textarea; or the smoke test cannot be run reliably as a release gate.
- **Confirmed (2026-12-01):** Considered, Tradeoff and Revisit when of part b explained back by the architect, covering all four tradeoff items (the vendored file under an exception with checksum, pinned versions and budget; accessibility tested separately; the `#content` tests rewritten; the vm tests covering only the glue) and all four reopen triggers.
- **Contracts and tests this part changes:** `public/doc.html` (its last bare script and its ids; R1-R9 are replaced by Yjs sync); the client side of the C9 events (`edit`, `saved`); `design-standards.md` rule 3 (exception) and the Delete/save-status notes that name the textarea. Frozen tests whose meaning is affected: `tests/api/ui-contract.test.js`, `ui-realtime.test.js` (the "diverged", R6 and 409-banner cases have no meaning under a CRDT), `ui-phase4.test.js`, `tests/unit/ui-save-status.test.js`, `ui-delete.test.js`, `ui-message.test.js`, and the `#content` parts of `ui-standards.test.js`. New: the checksum test.

- **Amendments approved by the architect, 2026-12-01 (three-reviewer vote):**
  - **Accessibility (new AC-F14).** The editor has an accessible name ("Document text"), no Tab binding (no keyboard trap, WCAG 2.1.2), a focus ring from the tokens, no colour literals in the injected CodeMirror styles (rule 1 of `design-standards.md`), line wrapping (no sideways scroll at 360 px), and a read-only mode for a Viewer (not editable and read-only state, with the "View only" badge).
  - **Bundle.** A size budget of **600 KB raw** (a reviewer's proposal; confirmed or changed after spike S2 measures the real size; gzip is reported), exact versions pinned with the lockfile committed, the build command and versions in a header comment of the bundle, licence notices included, and a test that the bundled Yjs version equals the locked one. A failed bundle load shows a banner with a reload action; "Loading..." with `aria-busy` shows until the editor mounts.
  - **Testing the page (PL-5).** The vm harness tests the glue (status, banners, sockets, IndexedDB through `fake-indexeddb`, a devDependency). CodeMirror's own behaviour (R7/R8/R9 in the real editor, IME, undo, the focus ring) is covered only by a real-browser smoke test, which is a **recorded release gate** run once per phase with a manual checklist, not an optional extra.
  - **b3. Save status (changed by the architect, PL-6).** "Saved" shows only when the existing `saved` event arrives after the persist, and only when its hash equals the SHA-256 of the text the page holds; "Saving..." until then. If no covering event arrives while connected, the page shows "Not saved" after a timeout (10 s proposed; the architect decides in 2f-5). A lost connection with unsynced updates shows "Offline: kept in this browser". The `saved` contract is unchanged.

### b2. Offline persistence in the browser (added 2026-12-01)

- **Choice:** the editor keeps its own copy of the document in **IndexedDB** (the `y-indexeddb` persistence), inside the same vendored bundle as part b. Updates the client has not yet sent, or that the server has not acknowledged, survive a tab close, a crash and a "Leave" click, and are sent when the page opens again (Yjs sync merges them with the server state). This replaces the localStorage drafts of the old page (R4). If IndexedDB is unavailable, the page still edits and syncs; it simply has no local copy.
- **Why:**
  - **P1-FR3 (no silent loss).** Under Yjs, text typed while disconnected exists only in the client's memory. A `beforeunload` prompt does not protect against a crash or a "Leave" click (architect, 2026-12-01).
  - The bundle is built anyway (part b), so the persistence adds a small module to the same committed file and one more checksum, not a new kind of exception.
- **Considered:**
  - **IndexedDB persistence in the bundle (chosen).** Advantages: survives close and crash; Yjs merges it on return. Disadvantages: one more library inside the vendored bundle; the local copy has no server-side owner, so it lives on the device until cleared.
  - **No persistence, a `beforeunload` prompt while unsynced.** Advantages: nothing to add. Disadvantages: does not cover a crash or "Leave"; weakens P1-FR3. Not chosen.
  - **Keep localStorage drafts (R4).** Advantages: no new library. Disadvantages: the draft would hold a whole text, not Yjs updates, so it cannot merge with the server state; it is the old conflict flow in new clothes. Not chosen.
- **Tradeoff** (DRAFT, extended 2026-12-01): a copy of the document text stays in the browser's IndexedDB on that device until logout, delete or "gone" clears it, so a user who only closes the browser on a shared computer leaves it behind, and so does a session that expires; at a 401 the copy is kept until the same user returns; in a private window IndexedDB may be missing or tiny, and the page then shows "Not kept in this browser" and has no offline protection; if another user signs in on that browser before the first user returns, the first user's unsent text is deleted (the architect's rule: a copy is never shown or synced under another account); one more library to vendor and upgrade by hand.
- **Revisit when** (DRAFT, extended 2026-12-01): a privacy requirement asks that nothing stay on the device even without a logout (for example clear it when the session expires, or encrypt the copy); IndexedDB quota or eviction losses are reported; or the "Not kept in this browser" status shows up often enough that offline protection is not reliable.
- **Required test (architect, 2026-12-01):** unsynced text survives a tab close and is synced on return (an API-group test, T-A4 in `phase2f-plan.md`).
- **Status (2026-12-01):** approved by the architect, who also accepted the consequence of the different-user rule (if A's session expires and B signs in on that browser first, A's unsent text is deleted). The explain-back of part b2 is paused: Tradeoff and Revisit when stay DRAFT until the 2f-6 summary.
- **Contracts and tests this part changes:** the localStorage draft tests of `ui-contract.test.js` and `ui-realtime.test.js` (R4: "draft restore", "Discard draft", "two tabs", "leftover drafts", "localStorage unavailable") are replaced by IndexedDB equivalents; the list is in P2-F2.

- **Amendments approved by the architect, 2026-12-01 (three-reviewer vote):** the local copy is cleared on logout, on document delete and on R8 "gone"; at a 401 it is kept until the same user logs back in; an IndexedDB open or quota error shows a quiet "Not kept in this browser" status instead of silence; two tabs of one user share one copy. Test: clear on logout (AC-F21). **Rule added by the architect, 2026-12-01 (different user on the same browser):** each local copy is stored under the signed-in user's id and the document id (the id comes from `GET /api/auth/me`, which returns `{ id, email }`, so no contract changes). The page never opens, shows or syncs a copy that belongs to another user. When a page loads with a valid session and any local copy belongs to a different user id, all of those copies are deleted before any document is opened. At a 401 the copy is kept for the same user only. Test: a different user signing in on the same browser finds no copy of the previous user's text, and nothing of it is synced under the new account.

### b3. Save status in the page (PL-6, changed by the architect, 2026-12-01)

- **Choice:** "Saved" shows only when the existing `saved { docId, version, hash }` event arrives after the persist, and only when its `hash` equals the SHA-256 of the text the page holds at that moment. Until then the page shows "Saving...". If no covering event arrives while the page is connected, it shows "Not saved" after a timeout (10 s proposed; the architect decides the number in 2f-5). A lost connection with unsynced updates shows "Offline: kept in this browser". The `saved` contract is unchanged.
- **Why:**
  - **P1-FR3 (no silent loss) and honesty.** Between the server's acknowledgement and the persist, text exists only in one replica's memory and in browsers (part a). Showing "Saved" at the acknowledgement would be false if that replica died in that second.
  - **The hash gives the page a way to know the event covers its own text.** `saved` is broadcast to the whole room, and any editor's persist fires it; the old page matched on its own hash for the same reason (R6). The page already has the SHA-256 function.
  - **No contract change.** `saved` keeps its shape, so the pinned characterization files and the server code are unaffected.
- **Considered** (DRAFT):
  - **(a) "Saved" at the server's acknowledgement.** Advantages: immediate feedback; simple. Disadvantage: shows "Saved" for text that is lost if the replica dies in that second.
  - **(b) "Saved" when a covering `saved` event arrives (chosen).** Advantages: the word means durable. Disadvantages: it appears about a second after typing stops; it needs a SHA-256 of the page's text on each `saved` event; it needs the timeout rule, or a failing persist leaves "Saving..." on screen forever.
  - **(c) An acknowledgement that carries the persisted state vector.** Advantage: exact, with no hashing. Disadvantage: changes the `saved` contract or adds a new message. Not chosen.
- **Tradeoff** (DRAFT): "Saved" lags typing by about a second (the persist debounce); in a document where others keep typing, the page's text keeps changing, so the hash may not match and the status can stay "Saving..." until the typing pauses; the page hashes its whole text (up to 100 KB) on every `saved` event (the cost is an assumption to measure); the timeout can show "Not saved" for a persist that is only slow.
- **Revisit when** (DRAFT): users find the status slow or flickering in busy documents; hashing shows up in profiling at 100 KB; the `saved` contract is allowed to change (then option c); or the timeout produces false "Not saved".
- **Confirmed (2026-12-01):** Considered, Tradeoff and Revisit when of part b3 explained back by the architect, including why "Saved" at the server's acknowledgement would be wrong (the persist runs about once a second, so a crash in that second would lose text the page had called saved), the lag, the busy-document case, and the reopen triggers.
- **Contracts and tests this part changes:** the save-status unit tests (`ui-save-status`, replaced) and the page tests of AC-F15 (T-U5, T-A1, T-S9); `design-standards.md` save-status states (rewritten in 2f-5).

### c. Rights enforcement on incoming updates

- **Choice:** **C1, as today.** The edit right is stored on the connection at join and checked on every incoming update with no database access; a Viewer's updates are dropped and never applied or relayed. A level change, a removal, a leave and a delete disconnect the connections through the existing event and the access sweep (U15), so a removed member is cut off with the same window as today (about one sweep interval, 60 s by default, for a missed event). A Viewer still receives the document state (read) and live updates. The join ack stays exactly `{ ok: true }`.
- **Why:**
  - **P2-D3c (channel authentication):** relaying keeps working during a database outage, because the check needs no storage access.
  - **FR3 / NFR4:** no database read per update; at 400 typists and about 5 updates/s that would be about 2,000 reads/s added to the hot path.
  - **FR2 / Phase 4 rights:** a Viewer cannot change the text, and a removed user stops receiving and sending, enforced by the code that already exists.
- **Considered:**
  - **C1: stored right at join, disconnect on change (chosen).** Advantages: no DB read per update; works during a DB outage; same revocation window as today. Disadvantages: a downgraded or removed user can still send updates until the disconnect or the sweep.
  - **C2: check the right against the database (cached 1-5 s) on updates.** Advantage: a tighter window. Disadvantages: a database read in the hot path; breaks "relay survives a database outage".
- **Tradeoff** (DRAFT, extended 2026-12-01): the revocation window of C1 (not worse than today: a downgraded or removed member can keep sending updates until the disconnect or the sweep); the server applies updates from editors it cannot inspect semantically, so size limits are the only server-side check on content; the pre-check is conservative, so a replace-selection paste right at the limit can be rejected although it would end under it; a `too_large` costs the sender a banner, "Copy my text" and a resync, and a frozen document (a merge of two replicas over the limit) stops all editors until it is trimmed.
- **Revisit when** (DRAFT, extended 2026-12-01): a requirement asks for immediate revocation or database-verified writes; an incident shows a removed member's updates were applied; spike S3 shows the 262,144 B cap or the pre-check is wrong for real documents (for example fragmented ones), or users report false `too_large` rejections; or frozen documents occur in practice.
- **Limits (approved by the architect, 2026-12-01: `MAX_TEXT` 102,400 bytes, update cap 262,144 bytes, the pre-check rule, `too_large` plus resync).**
  - **Reused size:** the existing maximum content size is the `express.json()` default limit of 100 kb = **102,400 bytes**, which answers 413 in `src/web/app.js` / the error mapper (a `PUT` body also carries `{"content":...,"version":...}` and JSON escaping, so the largest `PUT` text is a few dozen bytes less). `MAX_TEXT` = 102,400 bytes of UTF-8 text, measured on the projection.
  - **Per-update size cap: 262,144 bytes (256 KiB) per incoming message** from a client. Math: the largest legitimate single transaction is a paste of `MAX_TEXT`, which is 102,400 bytes of text plus about 60 bytes of Yjs structure (one item with its origin) = about 102,460 bytes; a reconnecting client sends only what the server lacks, and consecutive characters typed by one client encode as one item, so it is not larger than its own text. 256 KiB is 2.56 times `MAX_TEXT`: room for deletes and some fragmentation, and below Socket.IO's default message limit `maxHttpBufferSize` of 1,000,000 bytes (our adapter does not set it). The cap applies to messages from clients only; the server's own full-state reply to a joining client is not limited by it. **Item to measure in 2f (kept open by the architect):** the worst-case size. The per-character worst case (each character its own item, about 12-15 bytes) would give 1.2-1.5 MB for a 100 KiB text; such a document only arises from heavy interleaved editing and is handled by the server's compacted state, not by the cap.
  - **Rule for an update that pushes the text over `MAX_TEXT`:** before applying an update from an editor, the server computes a conservative bound `currentBytes + insertedBytes(update)` (the inserted text found by decoding the update, deletes in the same update ignored); if it exceeds `MAX_TEXT`, the update is **rejected before it is applied**: the sender gets an error `too_large` and shows a banner ("This document reached its size limit; your last change was not accepted"), resyncs from the server state (its un-accepted local change is dropped from its copy), and nobody else is affected. A replace-selection paste right at the limit can be rejected although it would end under the limit; that is accepted as the conservative side. `currentBytes` is tracked per live document and recomputed exactly from the projection at each persist. **Safety net:** if a persist would write a projection over `MAX_TEXT`, it is refused, logged as `kind="invariant"`, and the previous snapshot stays; the live state stays in memory and in the clients.
  - **Cost, as an assumption to measure:** the size check is one comparison; the decode of an update is proportional to its size; the exact byte count of the projection runs only at persist (once per second per active document), not per update.
- **Contracts and tests this part changes:** the socket `edit` event is replaced by sync and update messages (C9; the join ack stays `{ ok: true }`); the realtime port (`RealtimeGateway`) and both implementations, and the Redis fan-out, carry binary updates. Frozen tests whose meaning is affected: `tests/unit/realtime-handlers.test.js`, `realtime-phase4.test.js` ("a Viewer's edits are dropped" keeps its meaning with updates), `socket-mapping.test.js`, `tests/api/realtime.test.js`, `realtime-auth.test.js`, `tests/stack/realtime-redis-degraded.test.js`, and the `key-pins.test.js` sha256 pin if the fan-out key format changes. The sweep and session tests (`realtime-session-sweep`) keep their meaning.

- **Amendment D4, `too_large` (approved by the architect, 2026-12-01).** This replaces "its un-accepted local change is dropped from its copy" above. When an update is answered `too_large`, the page **keeps the rejected text visible**, offers **"Copy my text"**, and then **discards its Yjs document and its IndexedDB copy and resyncs from the server state**. Without the discard, the local copy would resend the rejected update on every reconnect. Test (AC-F20): the text is retrievable by the user and does not come back after a reload. A reconnecting client whose offline difference is over 262,144 B gets the same banner and the same choice.

### d. Revisions and restore

- **Choice:** **D1.** Revisions stay **text snapshots**, taken from the projection when the state is persisted, with the existing checkpoint rules (P4-D4, P4-D5). A **restore is a transaction on the live Yjs document** (delete all, insert the chosen revision's text), recorded as the `before_restore` and `restore` revisions as today, then `saved { restored: true }` goes to the room and every client converges by itself. **The restore keeps its version check** (a stale restore is 409 with `currentVersion`). **A banner "Restored by <user>" is shown to the other editors** of the document when a restore reaches them.
- **Why:**
  - The revision routes, their shapes and the `DocumentRestored` event stay, so the Phase 4 contract is unchanged except for the new banner.
  - P1-FR3: connected editors are not silently overwritten: they converge on the restored text, and the banner tells them why their screen changed.
- **Considered:**
  - **D1: text snapshots, restore as a transaction (chosen).** Advantages: same API and shapes; others converge without a reload. Disadvantages: text typed concurrently during a restore can survive as stray fragments; the version check makes a restore answer 409 more often while people are typing.
  - **D2: store Yjs snapshots as revisions.** Advantage: exact restore of the document structure. Disadvantages: needs garbage collection turned off for the document, so storage grows; larger and heavier.
  - **D3: a restore resets the Yjs state and forces every client to reload.** Advantage: closest to today's behaviour. Disadvantage: concurrent unsent text is dropped silently, which weakens P1-FR3.
- **Tradeoff:** the stray-fragment case during a restore; more 409s on restore while others type; revisions cannot restore structure, only text.
- **Revisit when:** users report confusing leftovers after a restore; a requirement asks for exact point-in-time restore of structure; or revision storage becomes a cost problem (P6-D6 / the scaling roadmap).
- **Contracts and tests this part changes:** `Document.restore`, the `before_restore` rule and the `DocumentRestored` effect; the client's re-read on `restored: true` (R6b) is replaced by the convergence plus the banner. Frozen tests whose meaning is affected: `tests/api/revisions.test.js` (AC5: "a stale restore is 409; other tabs get `restored: true`; nothing is lost"), `tests/api/ui-phase4.test.js` (restore UI), `tests/unit/application-revisions.test.js`, `tests/unit/domain-document.test.js`.

- **Amendment D2 (approved by the architect, 2026-12-01):** a restore first flushes (part a, D2) and then applies the replace transaction; `before_restore` is taken from the flushed text, so text typed live in the last second is in history. The restore banner names who restored ("Restored by <user>"); how the name reaches the page is decided in 2f-5, because `saved` carries no user (its shape is stable).

### What is not recorded yet

- **The port interface** is approved (part a). Approved since: PL-1 (the persist timer in the web layer), PL-2 (a required `collab`), PL-4, PL-5, PL-6, PL-7 and D1-D5. Still open in `phase2f-plan.md` section 5: PL-3 (approval pending) and the save-status timeout, which the architect decides in 2f-5.
- **Decision e, the test-freeze exception:** recorded as P2-F2 (next section).
- **The 2f plan:** drafted in `phase2f-plan.md` (target diagram, sub-phases, test plan, open questions); not approved yet. The cumulative diagram at the top of this file is not changed until 2f is built.
- **Effect on P6-D6:** not reopened (architect, 2026-12-01). A1 stores a merged state, not an operation log; the dated note under P6-D6 records that its trigger was checked and why it does not apply.
- **Confirmed by the architect:** nothing yet. Considered, Tradeoff and Revisit when above are DRAFT until the architect confirms he can explain them.

---

- **Amendment 2f-2 (2026-12-01, approved by the architect): the storage port.** Row 1 of the draft said `DocumentState` (the result of `load`) gains `ydoc` and `generation`. **As built, `load` is unchanged and only `loadCollab` returns `ydoc` and `generation`**, because a frozen contract case compares the whole `load` result with a literal and changing it would change a frozen assertion beyond P2-F2; the domain, the mappers and the API shapes never see either field. The rest of the 2f-2 port: `saveContent` takes an optional `ydoc` with `expectedGeneration` (the write also requires the generation; a mismatch writes nothing; without `ydoc` the stored `ydoc` is cleared and `generation` is unchanged); `compact` is one compare-and-set on `(version, generation)` that adds 1 to both and leaves `content`, `updatedAt` and `lastSavedBy`; `loadCollab(id, known)` reads neither `content` nor the `ydoc` bytes when `known` equals the stored version and generation. **No `generation` bump on PUT or restore:** both go through the engine (open if needed, flush, `replaceText`) and persist with `ydoc` through the normal compare-and-set, so there is no lineage break; the only path that discards a Yjs state is the open-time check (D3: no `ydoc`, or a projection different from `content`), which rebuilds and bumps `generation` through `compact`. Migration 006 adds `ydoc bytea` and `generation integer NOT NULL DEFAULT 0`. Details and the 2f-2 record: `phase2f-plan.md`.

- **Amendment 2f-3 (2026-12-01, approved by the architect): the engine port and the D3 rebuild rule.** (1) **D3 said "no database write" on open; that changes.** A document whose stored `ydoc` is null (every legacy document), cannot be read, or whose text differs from `content` (an old replica or a rollback wrote `content` only) is **rebuilt**: `open` opens nothing and answers `{ status: 'rebuild', seed, generation: generation + 1 }`; the caller writes the seed with one compare-and-set (`storage.compact`) and then opens it, or, if another replica won, reloads and opens what is stored. So a legacy document costs **one compare-and-set write on its first open, and its generation goes from 0 to 1**. This is harmless because no IndexedDB copy exists before 2f-5, so there is no client lineage to break; one path handles the legacy and the drift cases. (2) **Engine port changes against the draft:** new pure `seed(text, generation)` (a fixed client id derived from the generation, so the same text and generation give identical bytes on every replica and one generation's seed never merges into another's); `open` takes `generation` and returns the status above; new `openBytes()` (sum of the encoded `ydoc` sizes of the open documents, for the 48 MiB budget and `collab_open_ydoc_bytes`). **Compaction stays orchestrated by the use case with no engine method beyond `seed`:** `snapshot` for the text, `seed(text, generation + 1)`, `storage.compact`, then `close`. (3) **Limits as built in `apply`:** an update over 262,144 bytes is `too_large`; the pre-check counts only the bytes of characters the document does not already have (a replayed update counts once, bytes not characters, a surrogate pair is 4 bytes); an update that carries anything but text (another shared type, an embed, a map entry, a parent other than the root text) is `malformed`; bad bytes never throw. `yjs` is a runtime dependency at exactly 13.6.33 (`package.json`), imported only in `src/infrastructure/adapters/yjs.js`.

- **Amendment 2f-4 (2026-12-02, approved by the architect, except the two items marked PENDING): the server path.** (1) **Gateway** (`RealtimeGateway`): `clusterMemberCount(docId)` (null = unknown, 1 s timeout, through the Redis adapter's `fetchSockets`; without a fan-out it counts this process), `broadcastLocalToDoc` (this replica's sockets only: the persist tick's diff and `reset`), and, an addition found while building, `broadcastUpdateToDoc` (the same reach as `broadcastToDoc` for the binary replace of a PUT or restore, a separate method so the frozen tests that pin the JSON broadcasts of Phase 2-5 keep their meaning). Handlers gain `onSync` and `onUpdate`; `edit` stays as an alias until 2f-5. (2) **Messages:** `sync { docId, sv }` acks `{ ok, update, stateVector, generation, frozen }` or `{ error }` (`busy` is a refusal on sync); `update { docId, update }` acks `{ ok: true }` or `{ error: forbidden | frozen | too_large | malformed | not_found | busy }` and is relayed to the room; `saved { docId, version, hash }` is unchanged (frozen tests pin it); `reset { docId, generation, reason }` is new and goes to the local room when the persist finds that the lineage changed elsewhere. (3) **Use cases** (`createApplication` takes a required `collab`; the check is the startup assertion): **U16 SyncDocument** `{ docId, stateVector }`, **U17 ApplyUpdate** `{ docId, update, canEdit }`, **U18 PersistDocument** `{ docId, savedBy }` and **U19 ReleaseDocument** `{ docId }` (an addition approved on 2026-12-01: it follows from P2-F3 plus the layering, because the web layer may not touch the engine). **As built, U16 and U17 return result objects, not thrown `ApplicationError`s** (`{ ok: false, reason }`): the codes are socket protocol answers, not HTTP statuses, and the application error table stays unchanged. U18 returns `{ wrote, saved?, ydocBytes?, diffs, frozen, newlyFrozen, reset, generation?, retries }`; `diffs` is a list (a retry can merge more than once) and the engine's `mergeStored` returns the `diff` it added (an additive field). U4 PUT and U13 restore keep their signatures and 409 behaviour: the domain is asked first on the stored state, then the live text is flushed in, the revision is taken from it, the text is replaced in the engine and written with the merged `ydoc` in ONE write, and the replace is relayed to every editor; a lost write closes the open document (its memory no longer matches storage) and the clients re-sync on their next update. (4) **`broadcastUpdateToDoc` is a further change to the real-time port, recorded here (approved 2026-12-02).** **`Document.persistLive(userId, content, now)`** (approved with two conditions): no rights check (the right was checked when the update arrived, PL-3; only U18 calls it) and no version argument; it keeps every other invariant: arguments, the version limit and a size limit. **The domain had no content size rule before** (the 100 KB limit is the body limit of the HTTP layer), so `MAX_CONTENT_BYTES = 102,400` is new and applies only to `persistLive`; `save` and `restore` are unchanged. **Tradeoff (DRAFT):** `save` (PUT) and `restore` still rely on the HTTP body limit, not on a domain rule, so the domain has a size rule for live persists only and the two write paths do not share one; the invariant is not enforced inside the aggregate for them. (5) **The persist loop** is in the web layer (`src/web/realtime/collab-loop.js`, PL-1): one staggered timer per open document, the 60 s idle release, the 64 MiB dirty-bytes cap (a refusal `busy` on update), the least-recently-used clean release when sync meets the cap, and the SIGTERM flush (a 5 s deadline). (6) **Amendment of P2-F3 item 3 (approved 2026-12-02): `compact` no longer adds 1 to `version`** (it still adds 1 to `generation`). P2-F3 item 3 said both. Found while building: the open-time rebuild of a legacy document ran inside the first PUT and moved `version` from v to v+1, so that PUT's compare-and-set failed and answered 409 to a client whose version was current (and the PUT and restore responses would carry a version the frozen tests do not expect). The generation alone already makes every in-flight persist and PUT fail its own compare-and-set (all of them carry `expectedGeneration`), so the version bump added no safety. (7) **One frozen expectation changes (approved 2026-12-02, PL-2(a) kept).** `tests/unit/route-shape.test.js` asserts the exact key list of `createApplication`, which gains `syncDocument`, `applyUpdate`, `persistDocument` and `releaseDocument`; the P2-F2 allow-list needs an entry for it (the plan's "pass unchanged" list for D5 named it by mistake, since PL-2 adds the use cases to `createApplication`). The one expectation in `route-shape.test.js` gains the four keys, and the P2-F2 allow-list has the entry "additive: U16-U19 per PL-2(a)". A second factory that would have dodged the test was rejected: it would change the architecture to avoid a test.
- **Amendment 2f-4b (2026-12-02, approved by the architect): PUT cost after 2f-4, read-once, and the NFR4 evidence.** (1) **Finding.** The write p95 of the PUT load test (`tests/load/load.test.js`) rose with 2f-4. Paired runs in one session (A = `a0cb8cf`, before 2f-4; B = `c15bb92`, 2f-4; 100 writes/s then 400 writes/s in one process, 20 KB documents): A 9.3-9.4 ms and 10.3-11.4 ms; B 12.9-13.5 ms and 198-1,054 ms. Cause, as far as measured (an instrumented run of 31,677 PUTs): a PUT went from 1 read + 1 write to 3 reads + 1 write, and each read moves about 20 KB of content plus about 21 KB of `ydoc`; the engine steps cost about 0.7 ms; no compare-and-set conflict and no lost write; the `ydoc` does not grow with PUTs (about 28 bytes each). The handler's own p95 was 31 ms while the client saw about 978 ms: the rest is queueing, so the load sits at a knee for two replicas on this machine. The 400 writes/s PUT test is also warm-up sensitive (alone on a cold stack, `a0cb8cf` measured 237 ms), so it is always read after the 100 writes/s test of the same file, which is the file's order. (2) **Read-once (approved, then reverted).** `flush` skipped its second read when the same call had just opened the document (3 round trips instead of 4). The approved goal "read the row once" (2 round trips) is not reachable without a storage-port change, because `load` carries the grants and `loadCollab` carries the `ydoc`. **Measured: no clear gain** (paired, A vs this change: 100/s 9.3 vs 15-19 ms, 400/s 10.5-11.4 vs 432-908 ms). **The architect reverted it (2026-12-02): no extra path for nothing**, so the code is as committed in `c15bb92`. (3) **Decision (architect, 2026-12-02): accept the PUT slowdown at 400 writes/s and record it** (option 3 of the 2f-4 follow-up; the bytes-versus-round-trips experiment and a `loadForSave` port method were considered and not done). PUT at 100 writes/s holds 13-19 ms against the 200 ms limit. **Tradeoff:** PUT at 400 writes/s regressed from about 10 ms to 200-1,000 ms (paired runs); the cause is not isolated (round trips versus bytes). **Revisit when:** a real API client depends on bulk PUTs; then do the bytes-versus-round-trips experiment and consider `loadForSave`. (4) **NFR4 evidence moves to the socket path (approved).** The 400 updates/s test in `tests/load/collab-persist.test.js` is asserted (p95 edit-to-peer under 500 ms, no refusal, no persist error): the socket path is the main write path (2f-4 measured p95 2.4 ms at 400 updates/s). The PUT 400 writes/s test stays report-only as a regression guard. **Tradeoff:** PUT-heavy API clients are not covered by an assertion. **Revisit when:** a real API client depends on bulk PUTs, or the PUT 400 writes/s p95 regresses beyond the paired baseline. (5) **Tests.** The two live-typing history tests send the PUT and the restore to `app1`, where the typist's document is open: with nginx's balancing they failed about half the time in isolation, with the old code too, because text typed in the last second exists only on the typist's replica (the D2 tradeoff, only the checkpoint and `before_restore` miss it). A new test sends the PUT to the other replica and asserts that the late typing survives in the converged document (measured final text: "bad edit LATE"), so nothing typed is lost (P1-FR3). The unit test for the U18 race (an update landing while a persist reads storage) is new. Floors: unit 292, api 113. `collab.js` is unchanged by this amendment.
- **Amendment 2f-5 (2026-12-03, built; its three open items were decided by the architect on 2026-12-03): the client.** (1) **The bundle.** `public/vendor/editor.bundle.js` (383,653 B, 374.7 KB, budget 600 KB) is built by `tools/editor-bundle/` (its own `package.json` and lockfile with exact versions: yjs 13.6.33, y-indexeddb 9.0.12, y-codemirror.next 0.3.6, `@codemirror/{view,state,commands}`, esbuild 0.28.2; `cd tools/editor-bundle && npm ci && npm run build`; two builds are byte-identical). The build dependencies are not in the app's `package.json`, so the app's install and `npm test` stay unchanged (the rule 3 exception). The bundle exposes only `window.CollabEditor = { Y, IndexeddbPersistence, mount }`; the page glue uses nothing else, so the vm tests replace it with a double. `tests/unit/editor-bundle.test.js` pins its sha256, its budget and the locked yjs version, and checks the glue's accessible name, no Tab binding and no colour literal. (2) **The page** (`public/doc.html`) is a Yjs client: no autosave PUT, no 409 flow, no localStorage drafts. It loads the document (title, 401 and 404 as before), reads `GET /api/auth/me` for the user id, deletes any local copy that belongs to another user, opens the local copy, mounts the editor read-only, asks `access/me` (R9) and connects. On `join` it sends `sync { docId, sv }`, applies the answer, sends what the server lacks, and from then on sends each local change as `update { docId, update }` and applies the relayed `update` events (origin `remote`, never sent back). The editor is read-only until the first sync (or at once when a local copy holds text), for a Viewer, and after editing ended. (3) **The local copy** is IndexedDB `collabdocs:<userId>:<docId>` (y-indexeddb) with two flags in its custom store: `unsynced` (changes the server has not acknowledged) and `generation` (the lineage of P2-F3). It is deleted on logout (`index.html`), on delete, on "gone" (R8) and when `too_large` ends editing; a 401 keeps it; another user signing in deletes it before any document opens. A generation that differs from the server's: nothing unsent means the copy is dropped and the page reloads, unsent text stops editing with the P2-F3 banner ("This document was compacted while you were offline. Your unsent text is kept here: copy it, then reload."). (4) **Save status (PL-6).** Empty before the first sync; "Saving..." from a local change until a `saved` event whose hash is the SHA-256 of the page's own text; then "Saved"; "Not saved" when no covering event arrives within **10 s** while connected; "Offline: kept in this browser" (or "Offline: not kept") with unsent changes and no connection. **The 10 s timeout was approved by the architect (2026-12-03).** (5) **The answers to `update`:** `forbidden` stops editing with the R7 banner, `too_large` stops editing, keeps the text on screen for "Copy my text" and deletes the local copy so the text does not return after a reload (AC-F20), `frozen` stops editing, `not_found` and `busy` retry the sync with jittered backoff and a quiet banner. **The client handling of `busy` (retry with jittered backoff and the quiet banner) was approved by the architect (2026-12-03); the alternative, stopping at the first `busy`, was not chosen.** (6) **The restore banner** says "This document was restored from an earlier version.": `saved` carries no user name, so **AC-F8's "Restored by <user>" is NOT met: this is an explicit deviation.** The architect accepted the generic text (2026-12-03) and AC-F8 is amended to it in `phase2f-plan.md`; adding a field to the `saved` event was not chosen (a contract change; the pinned tests would change). **Tradeoff:** users do not see who restored. **Revisit when:** the `saved` event contract is next reopened. (7) **The `edit` event is removed** from the handlers, the Socket.IO adapter, the port and the fake gateway; the tests that used it send Yjs updates. (8) **Tests.** Retired: `ui-contract` (16), `ui-realtime` (15), `ui-save-status` (3), four tests of `ui-phase4` (moved to `ui-access`), the two `edit` tests of `realtime-handlers`, replaced by their `update` versions; new: `ui-editor` (unit 17, api 16), `ui-convergence` (13), `ui-access` (5), `editor-bundle` (4); the five stack tests that used `edit` now use sync and update. The page tests cover the glue only; the real editor is covered by the real-browser smoke test (`tests/smoke/editor-smoke.js`, a release gate run once per phase, not part of `npm test`): 21 of 21 checks in Chrome 157. **Counts and time:** unit 310, docs 18, api 114, load 5, stack 47 (floors raised to these); the measured full run was 1,815 s (30.3 min: unit 3.1 s, docs 0.1 s, api 77.3 s, load 454.4 s, stack 1,255.5 s), **over the 30-minute P5-D7 trigger; the architect chose option 3 (the P5-D7 amendment of 2026-12-03).** **Found by the smoke test, fixed:** a Viewer's page sent the delete set at sync (a document with deletions is never "empty" for Yjs) and was told it could no longer edit; a Viewer now sends nothing. **Limits recorded:** a late joiner on the other replica can be about 1 s behind (D1, the unchanged tradeoff); the undo history is checked only in the real browser; two different users in one browser profile at the same time are not a real case (one session cookie) and the smoke test uses a second profile for the Viewer.
- **2f-6 fix note (2026-12-03, a bug fix of the approved design, not a new decision; the architect approved the approach).** **Bug:** concurrent `PUT` or restore of one document on one replica could answer 503 "Storage unavailable" instead of 409 (about 15% of the PUTs in a 20-writer stress loop; found when the clean-checkout test failed once in the full run, in the frozen `concurrency.test.js`). **Cause:** the PUT and restore path in `src/application/collab.js` is flush, then replace-and-save, then `releaseIfUnwatched`. Two of them interleaving let the first one's `drop` (a lost write, or the release after its save, when nobody is connected) close the open document under the second, whose `replaceText` then threw "collab: document is not open", which the error table maps to 503. No data was lost; the contract (a stale write is 409, D2b, AC-F4) was broken. **Fix:** one PUT or restore per document at a time on a replica: `exclusive(docId, fn)` in the collab steps queues the whole use case (U4 and U13, from the load of the stored state), so a queued call runs its full path again (load, version check, flush) and a stale one gets 409. **U19 (idle release and compaction) takes the same queue** (asked by the architect before the commit): the persist loop can release an idle open document at any moment, and the unconditional `drop` at the end of U19 closed it under a PUT that was inside its flush, the same 503; a release queued behind a PUT finds the document already gone. The queue tail never rejects, so a throw (storage error, too_large) frees the slot. Replicas still race through the compare-and-set, as before. **Tests:** `tests/unit/collab-serialize.test.js` (an interleaving fake for PUT and restore, the full path again, the slot freed after a throw, other documents not blocked, a U19 release that fires inside a PUT's flush, and a U18 tick that finds the lineage changed while a PUT is in flight; each mutation-checked) and `tests/api/collab-put-serialize.test.js` (20 writers, 40 rounds, zero 503; concurrent restores). **The logout test (`ui-convergence.test.js`, 2f-5) was flaky and is fixed as a test bug, the product was right:** the server closes the sockets before it deletes the session row, so the page's first check (`access/me`) can still be authorized; the page then leaves on its reconnect (handshake "unauthorized", `auth/me` 401), but the vm harness's timers are fake and the test never advanced them (3 of 3 failing runs: the page left to the right login URL as soon as time advanced; 25 of 25 green after the test advances the clock). **Known limit:** the queue is in memory per replica, so replicas still race through the compare-and-set. **U18 (the persist tick) takes the queue only where it drops a document (added after the architect's review):** the reset branch of `syncWithStore` (the lineage changed on another replica) now waits for the document's PUT or restore in flight, looks again once it has the slot, and then drops and reopens; the rest of the tick (merge, snapshot, write) stays outside the queue, so a tick is never queued behind a PUT for its writes. No deadlock: `syncWithStore` is called with the option only from `persistDocument`, which the loop calls outside any slot; PUT and restore call it from inside their own slot with the option off. The two "gone" drops (the document no longer exists) are left as they are, and so is the drop in U5 DeleteDocument (a delete racing a PUT in flight could still answer 503 instead of 404; the same class, never seen, left open for the architect).

## P2-F2. Test-freeze exception for sub-phase 2f (decision "e" of P2-F1)

**Affects:** P2-F1, P5-D6, P6-D1, P6-D2, the Phase 1-2 guard (AC4), the Phase 6 AC5 guard (`tests/docs/phase6-no-runtime-change.test.js`), NFR2, P1-FR3. **Status:** E2 approved by the architect (2026-12-01). The e-3 lists were approved with two conditions: the NFR2 replacement keeps its threshold, and the floors per group are shown with the confirmation that none drops (shown below; the architect's confirmation is pending). **Amended 2026-12-01 after the three-reviewer vote** (commit sequence, extra files, guard additions, floors: see the bullets marked "Amendment"). **DRAFT:** Considered, Tradeoff and Revisit when, final only when the architect confirms he can explain them. Nothing is implemented yet: the guard and the test changes are sub-phase 2f-0 of `phase2f-plan.md`, after the plan is approved.

- **Choice:**
  - **E2, one re-baseline.** **Amended at the 2f-0 stop, 2026-12-01 (approved by the architect the same day; C1 then C2): the baseline is the existing commit `2d8e5d7` (the last commit before any 2f change), not a new commit B, and the guard goes first.** Reason found when building it: a commit B that holds the test-path fixes cannot be green under the old guards (`tests/docs/sla.test.js` exists at both old baselines, so the old guards reject its path fix), so the new guard must exist before any frozen file changes. Two commits: **C1** holds the guard, the deletion of the two old guards, the recorded check script, the re-scope of `phase6-no-runtime-change.test.js` and the dated note in `adrs/0013-test-strategy-and-frozen-tests.md` (C1 deletes the guards that ADR cites, so without the note `phase6-adrs` fails at C1 alone; the old Phase 6 guard, which compares `ca42573` with HEAD, also fails on the deleted guards unless it is re-scoped in the same commit; each commit must be green on its own; as built, both landed in C1, commits `b60160b` and `568bf96`); **C2** holds the docs move, the path fixes, README, the frontend files, the log and the plan. With an earlier baseline the guard needs no own-hash trick; its sha256 is recorded below. The allow-list is complete for the whole of 2f. One new guard, `tests/unit/tests-frozen.test.js`, replaces `prior-tests-unchanged.test.js` (baseline `296990d`) and `phase4-tests-unchanged.test.js` (baseline `91fe0fd`). It compares every file under `tests/` with B and has an allow-list of: **deleted** (the file must be absent), **modified** (excluded from the byte check, each with its reason), **pinned** by sha256, **floors** that may only rise against B, and the no-skip/no-todo/no-only and unchanged-`package.json`-scripts rules the old guard had. At its creation a one-time check proves that every file not on the list is byte-equal to `296990d` (for the files that existed then), so nothing the old Phase 1-2 guard protected is lost.
  - **`phase6-no-runtime-change.test.js` is re-scoped** from "since `ca42573`" to the closed range `ca42573..2d8e5d7`, so "Phase 6 changed no runtime" stays checkable. The frontend side task (`public/app.css`, `public/index.html`) and sub-phase 2f are outside Phase 6.
  - **Docs move, path-only changes:** `tests/docs/sla.test.js`, `phase6-adrs.test.js`, `phase6-analysis.test.js` and `phase6-roadmap.test.js` read the moved files from `docs/`. `README.md` lines 85 and 193 name `docs/architecture-decisions.md`. `CLAUDE.md` is unchanged: it names only `HowToWork.md`, which stays at the project root, so `@HowToWork.md` keeps working. `HowToWork.md` (untracked, the architect's) names the moved documents by bare name and is not touched.
  - **Retired and replaced tests** (the claim each served is kept unless it is marked obsolete with its reason):
    - **`tests/helpers/editor.js`** (the vm harness for the old page) is replaced by a headless Yjs client over the real socket; **`tests/helpers/realtime.js`** records the new update events instead of `edit`.
    - **`tests/api/ui-contract.test.js` (16 tests), replaced by a new editor test file.** Kept in meaning, re-expressed: load and enable the editor; "Document not found". Replaced: "autosave sends {content, version}" becomes "an edit is persisted within the debounce and is visible to GET and the list". Obsolete (the conflict UI is gone): "at most one PUT in flight", the 409 banner, "Copy my text", "Reload (discard mine)", "a flush that conflicts", "leaving while a conflict is showing". Replaced by IndexedDB equivalents (P2-F1 b2): "draft restore" and "leaving the page" become **"unsynced text survives a tab close and is synced on return"**; "localStorage unavailable" becomes "IndexedDB unavailable: the page still edits and syncs"; "two tabs" becomes "two tabs of one user converge and share the local copy". Obsolete: "draft restore without a change", "Discard draft", "several leftover drafts" (there is no draft to offer or discard; Yjs merges).
    - **`tests/api/ui-realtime.test.js` (15 tests), replaced by a new convergence test file.** Obsolete: the page-hash test, (c) R6, (d) R6/R2 lineage, (e) R2 (they test the base-hash rules that Yjs replaces). Replaced: (a) becomes "a peer on the other replica converges"; (b) becomes **"two clients typing at the same moment converge on different replicas, with no 409 and nothing lost"**; (e2) becomes "a client catches up after a reconnect (Yjs sync)"; the emoji test becomes a surrogate-pair convergence test; "typing and undoing" becomes the undo history; the P2-S3 503 retry becomes "a failed persist does not stop live editing". Kept in meaning: logout closes the socket and goes to login; an Origin-refused handshake does not send the user to login.
    - **`tests/api/ui-phase4.test.js` (5 tests):** the `share.html` test is unchanged (the file is split). R9 (a Viewer's page is read-only and still receives live text) is kept in meaning. R7 and R8 are replaced (a save no longer answers 403 or 404): the server rejects or disconnects and the page shows the same banners with the text kept. R6b is replaced by "a restore is a transaction: other editors converge and see Restored by <user>".
    - **Unit UI tests:** `ui-save-status` (3 tests) is replaced once the plan defines when "Saved" shows; `ui-delete` (4 tests) keeps its meaning on the new harness; `ui-message` and `ui-standards` are unchanged.
    - **Real-time protocol:** `realtime-handlers` (the edit relay and the edit validation tests) and `realtime-phase4` (the edit relay) are replaced by update-handler tests; `api/realtime` replaces "100 edits at the 100 ms cadence" and "malformed edits are dropped"; **the p95 replacement keeps the same shape (100 updates at 100 ms, to the other replica and through nginx) and the same threshold, p95 < 500 ms (NFR2)**; `api/realtime-auth` replaces "edits are relayed only from a joined socket". The stack tests `realtime-redis-degraded`, `access-live-phase4`, `failover` and `co-edit-two-users` keep their meaning and change the event names (redis-degraded gains "after Redis returns, sync repairs the gap").
    - **Additive edits to frozen helpers and a guard test:** `tests/fakes/memory-storage.js`, `tests/fakes/memory-realtime.js` and `tests/contract/documents.contract.js` gain the `ydoc` and the update methods; `tests/unit/layers.test.js` learns the single `yjs` import site; `tests/api/revisions.test.js` keeps its REST part and changes the "other tabs get restored: true" part; every call of `createApplication` or `createApp` passes the new dependency.
  - **Unchanged and still frozen:** `domain-document`, `application-documents`, `application-revisions`, `handlers-docs`, `handlers-phase4` (under the additive design of P2-F1 a); `golden-shapes` and `key-pins` (pinned by sha256: `ydoc` is never exposed); `api/concurrency`, `crud`, `ownership`, `sharing-rights`; the stack tests `persistence`, `sharing-phase4`, `failover` (except the one real-time test), and the load test (it uses PUT).
  - **Floors per group** (counts of the run; the replacement tests land in the same commit as the removal, so no commit is below a floor): the arithmetic is in the table below and in `phase2f-plan.md` section 7.

  | Group | Floor now | Tests retired or replaced | Planned new or replacement tests | Planned count | Floor after 2f |
  |---|---|---|---|---|---|
  | unit | 227 | 17 (guards 7, handlers 3, UI 7) | 62 | 272 | at least 227 (planned 272) |
  | api | 99 | 38 (ui-contract 16, ui-realtime 15, ui-phase4 4, realtime 2, realtime-auth 1) | 46 | 107 | at least 99 (planned 107) |
  | docs | 18 | 0 | 1 | 19 | at least 18 (planned 19) |
  | load | 3 | 0 | 1 | 4 | at least 3 (planned 4) |
  | stack | 38 | 0 (modified tests keep their names) | 9 | 47 | at least 38 (planned 47) |

  With only the removal and no replacement the unit group would be 210 and the api group 61, below their floors; that state is never committed.
  - **Amendment (2026-12-01, three-reviewer vote): more files change meaning than first listed.** `tests/stack/auth.test.js` (it relays `edit` with the database down: the event name changes); `tests/api/ui-auth.test.js` (it imports the replaced `helpers/editor.js`); `tests/stack/co-edit-two-users.test.js` (a real rewrite: persists bump `version`, so the exact `saved` lists and `currentVersion: 2` from live typing no longer hold; the same-version PUT 409 half stays); `tests/stack/monitoring.test.js` and `monitoring/rules.test.yml` (the alert rule `CollabPersistFailing` was approved on 2026-12-01, so the "3 rules found" assertion becomes 4 and a promtool case is added); the `scripts` of `package.json` (additions only, a build script and `test:browser`, allowed explicitly in the guard); `tests/helpers/application.js` (additive, see D5 below). The new editor and convergence tests are new files.
  - **Amendment (D5, 2026-12-01): `collab` is required; the frozen application tests stay unchanged.** `tests/helpers/application.js` supplies a fake `collab` in its `deps` (the fake lives in the new file `tests/fakes/memory-collab.js`). That helper is not a frozen test file by itself, but it exists at the baseline, so E2 freezes it and it is on the modified list (additive). **Not changed under D5:** `application-documents`, `application-revisions`, `handlers-docs`, `handlers-phase4`, `route-shape`, `middleware`, `public-collision` (already allow-listed) and `application-realtime`. **Two conditions, to be proven in 2f-4 by running these files unchanged:** (1) `createApplication` does not check `collab` at run time, like its other dependencies, so `route-shape.test.js`, which builds an application without it, is unchanged; (2) U4 and U13 make no extra storage call (the flush is folded into the single write, P2-F1 a D2), so the read and write counts that `handlers-docs.test.js` asserts still hold. If a condition fails, the file that fails is listed here before it is changed. **Startup check (architect, 2026-12-01):** `server.js` calls `assertCollabEngine` and exits when the engine is not wired (P2-F1 a, D5); it is unit-tested, so no frozen test changes for it.
  - **Amendment: guard additions.** Self-mutation checks of the guard itself (a modified unlisted file, a restored "deleted" file, a lowered floor, a planted skip); a test that no source file is git-ignored (the parent `.gitignore` starts with `*`, so every new file under `src`, `public`, `db`, `scripts` and `tests` needs `git add -f`; a worktree run passes and a clone run fails otherwise); a per-file test-count check for modified files, because floors are group totals and a weaker replacement would still pass; the one-time check against `296990d` as a recorded, reproducible script that covers only the paths the old guard covered (`tests/api`, `stack`, `load`, `docs`, `helpers`, `workos` and `compose.test.yml`).
  - **Amendment: retirement happens late.** The server keeps `edit` as a temporary alias until sub-phase 2f-5, so the old UI tests stay green through 2f-4 and are retired in the same commit as the new client (2f-5). The per-sub-phase floor table is in `phase2f-plan.md` section 7.
  - **Amendment (P5-D7 trigger):** the plan adds about 9 stack tests, one load test and more api tests; a reviewer estimated the full run at about 31-34 minutes (an estimate, not a measurement). It is measured at 2f-6. If the measured full run passes 30 minutes, that is the P5-D7 "Revisit when" trigger: the options are then presented to the architect, and nothing is decided here.
  - **2f-0 record (2026-12-01).** `tests/unit/tests-frozen.test.js` has 9 tests (unit 227 - 7 old guard tests + 9 = 229). sha256 of the guard file: `8e91786fb0b806a8db1b08b2e244c40353ba8f96c8098a3f05751d86820476af`. Recorded one-time check, `node tests/helpers/verify-freeze-baseline.js` (sha256 `5b7ce53ddeaae84b18f16b640a0a64aed87068698820679e880ef4f1354aaa2d`): "1. 296990d -> 2d8e5d7 on the Phase 1-2 guard paths: no file differs. 2. 91fe0fd -> 2d8e5d7 on tests/, outside the old Phase 4 allow-list: no file differs. RESULT: the new baseline protects everything the old guards protected." Mutation checks of the guard, all caught by the intended test and restored: a modified unlisted file; a restored deleted file; a lowered floor; a planted skip; an untracked file under `src`; a modified file losing a test; a changed script; a changed pinned file. The Phase 6 ADR check (`phase6-adrs.test.js`) needed P2-F1 and P2-F2 in the "Left out" table of `adrs/README.md` (their ADR is written in 2f-6).
- **Why:**
  - **One baseline.** The docs move, the Phase 6 guard and the 2f test changes each need an exception. Three separate re-baselines would leave three allow-lists and three guards to keep in step; P5-D6 chose one guard with one list for the same reason.
  - **Nothing silently loses protection.** Files not on the list stay byte-frozen; the one-time check against `296990d` proves it; the two sha256 pins stay.
  - **NFR2 stays measured.** The p95 replacement keeps its threshold, so the budget of P2-D3b is still asserted after the editor changes.
  - **P1-FR3 stays tested.** The IndexedDB test is the replacement for the draft tests.
  - **Floors.** The arithmetic shows every group at or above its floor with the replacements counted. After the amendments the api group is planned at 46 new tests against 38 retired (net +8); the per-sub-phase table in `phase2f-plan.md` section 7 shows no commit below a floor. The planned counts are a target, and the real count decides.
- **Considered:**
  - **E1: keep three guards, each with its own allow-list.** Advantages: each old guard keeps its original baseline; smaller edits per guard. Disadvantages: three lists to keep in step; the Phase 1-2 guard "no exceptions" rule would get exceptions anyway.
  - **E2: one guard, one baseline B (chosen).** Advantages: one list, one baseline, the pattern of P5-D6. Disadvantages: the Phase 1-2 guard's baseline moves from `296990d` to B (proved byte-equal for the files that stay); three guard files are edited.
  - **E3: leave the frozen tests failing, or skip them.** Disadvantage: the old guard forbids skip and todo, and a red `npm test` hides real failures. Not chosen.
- **Tradeoff:** the modified and replaced files are protected by review and by their stated claims, not by bytes, for the duration of 2f; 17 unit and 38 api tests are retired (their claims are replaced or retired with a stated reason); the Phase 6 guard stops protecting "no runtime change" for anything after `2d8e5d7`.
- **Revisit when:** sub-phase 2f ends: the files modified in 2f are re-frozen at the 2f end commit (as P5-D6 re-froze the Phase 3 files), so nothing stays unguarded. Also if a test marked "obsolete" turns out to guard a claim that still matters.

---

- **Amendment (2026-12-02, approved by the architect): one more allow-list entry.** `tests/unit/route-shape.test.js`, reason "additive: U16-U19 per PL-2(a)": its one expectation (the key list of `createApplication`) gains `syncDocument`, `applyUpdate`, `persistDocument` and `releaseDocument`. The plan's D5 condition that named `route-shape` as "unchanged" was wrong, since PL-2 puts the new use cases in `createApplication`; a second factory was rejected because it would change the architecture to avoid a test.

## P2-F3. Persist-tick cost and `ydoc` compaction (sub-phase 2f; spike S3)

**Affects:** P2-F1 (D1 persist tick, PL-4 eviction, the frozen document), NFR2 (p95 < 500 ms), the memory limits of `phase2f-plan.md` section 5c, the storage and gateway ports. **Status:** approved by the architect (2026-12-01), items 1 to 5, the cluster condition O1 and the new floors; the three interface changes are approved in principle and each is shown to the architect when drafted, before it is implemented. **DRAFT:** Tradeoff and Revisit when, final only when the architect confirms he can explain them (2f-6 explain-back). Measurements and the options weighed are in `phase2f-plan.md` section 5d.

- **Choice:**
  1. **Persist-tick stagger.** Each open document's persist tick has its own offset (a hash of the document id modulo the interval), so ticks of different documents do not fire in one burst.
  2. **Compaction trigger.** A document whose `ydoc` is over 256 KB is compacted at idle, never live and never while anyone is connected. Backstop: a `ydoc` over 1 MiB that could not be compacted is frozen for editors with the existing frozen rule ("too fragmented, copy the text to a new document"), counted in `collab_frozen_total{reason}`.
  3. **Mechanism.** A new integer column `generation` (migration 006, default 0). Compaction rebuilds the `ydoc` from the text with the deterministic seed (a fixed client id derived from the new generation) and writes it with one compare-and-set on `(version, generation)`; if any replica persisted in between, zero rows match and compaction is abandoned.
  4. **Clients.** The sync message carries `generation`. A client keeps it with its IndexedDB copy; a different generation on sync, or a persist rejected for a generation mismatch, discards the Yjs and IndexedDB copy and resyncs from the text (the D4 path). A replica whose compare-and-set fails for a generation mismatch reopens the document from storage and tells its clients the same way.
  5. **Offline clients.** A client returning with an old generation resyncs silently if its local state holds no update the server has not acknowledged. Otherwise its text stays in the editor, editing stops, and the banner says "This document was compacted while you were offline. Your unsent text is kept here: copy it, then reload." with "Copy my text". The counter `collab_generation_resync_total{kind}` measures how often this happens.
  6. **The "nobody is connected" condition (O1).** At eviction (the last member left this replica 60 s ago and the last persist succeeded), a document over 256 KB is compacted only if a cluster-wide count of sockets in its room, taken through the Redis adapter, is 0. If Redis is down or the reply times out, the count is unknown and compaction is skipped.
  7. **Interfaces (approved in principle; each is drafted and shown before implementation):** `compact` on the storage port; a cluster-wide member count on the realtime gateway port (null when unknown); `generation` in the sync and persist messages. Each changes its contract file and both implementations.
  8. **Floors after 2f:** unit 286, api 109, docs 19, load 4, stack 49 (replacing 272, 107, 19, 4, 47).
- **Why:** S3 measured the cost of D1 with real yjs. A realistic busy document (text 100 KB, two users typing runs) has a `ydoc` of 239 KB, a snapshot encode of 3.7 ms and a merge of 12.6 ms per tick. Fragmentation grows the `ydoc` about 1.4 bytes per typed character without limit; at 1 MiB, encode is 27 ms and merge 104 ms (about 131 ms per tick, 13% of the event loop, per document per replica), and an adversarial churned document of 5.1 MB costs 235 ms plus 1,429 ms. With editors on both replicas the stored version changes every tick, so the merge cannot be skipped (D1). From 50 KB, 1 MiB is reached after about 710,000 typed characters: about 10 to 30 days for a document that takes all of one user's typing, so compaction is part of 2f. The stagger keeps the longest single block to one document's tick (NFR2). The compare-and-set protects the data whatever the condition says; the condition only decides how many users see a banner.
- **Considered:**
  - Merge only when the stored version changed: saves work only when all editors are on one replica; not adopted.
  - No compaction, only a size cap (Y): abuse burns the loop at a throttled rate and heavy documents freeze within weeks; not adopted.
  - Cluster condition O2 (a sweep over stored quiet time, no room check): no Redis, but banners for idle tabs left open on the other replica; O3 (both): strongest and most code; O4 (a presence lease table in Postgres): works without Redis but adds a write per open document per tick. O1 adopted: the cheapest condition that also avoids banners for connected users.
  - Compaction of a live document: rejected.
- **Tradeoff (DRAFT):** unsent offline edits of a compacted document are not merged automatically; the user copies and merges them by hand. A document that always has someone connected somewhere never compacts and reaches the 1 MiB freeze. Compaction is skipped while Redis is down. The staggered ticks mean a late joiner's view can be up to one interval behind. Three interface changes and a migration column are added to 2f (about 15% more work).
- **Revisit when (DRAFT):** the banner "compacted while you were offline" appears in use more than rarely (`collab_generation_resync_total`); any document hits the 1 MiB freeze; the tick p95 exceeds 50 ms; or a document that is always occupied needs compaction while connected (then a live compaction with a generation hand-over is reconsidered).

- **Amendment (2026-12-02, approved by the architect): item 3, `compact` does not add 1 to `version`.** It adds 1 to `generation` only. Reason, found in 2f-4: the open-time rebuild of a legacy document runs inside the first PUT, and a version bump there moved `version` from v to v+1, so that PUT's compare-and-set failed and a client with a current version got a spurious 409 (and the version in the PUT and restore answers would differ from what the frozen tests expect). The generation alone makes every in-flight persist and PUT fail its own compare-and-set, because each carries `expectedGeneration`; the version bump added no safety. The storage port, the fake, the Postgres adapter and the contract cases follow.

## P2-D3c. Real-time channel authentication

**Affects:** FR1, FR2, AC3, AC4, AC6. **Status:** Choice approved.

- **Choice:** the session cookie on the WebSocket handshake.
  - The server validates the session (the same lookup and status order as P2-D2b) and checks `Origin` against an allowlist.
  - On `join { docId }` it checks ownership before adding the socket to room `doc:<id>`.
  - On logout it disconnects that session's sockets on every replica (via Redis).
  - **Session sweep (P2-S7 B2):** every 60 s each replica checks the sessions of its own sockets with one query and disconnects sockets whose session is gone or expired. This covers a logout while Redis is down and a session that expires while connected. If the query fails, nobody is disconnected.
  - The client redirects to login on `"unauthorized"` and reconnects with jittered backoff on `"unavailable"`, because Socket.IO does not reconnect by itself after a middleware rejection.
- **Why:**
  - Same-origin, so the browser sends the cookie on the upgrade automatically, with no token handling in JavaScript.
  - The Origin check blocks cross-site WebSocket hijacking.
  - The ownership check on join enforces FR2 on the channel and gives AC6 its isolation.
  - Disconnect on logout stops a long-lived socket from outliving its credential; the sweep bounds the cases the logout broadcast misses to at most 60 s.
- **Considered:**
  - **Cookie on the handshake (chosen).** Disadvantages: same-origin only.
  - **A token in the handshake query or auth payload.** The query lands in nginx access logs, and the payload needs a token readable by JavaScript (XSS exposure). Rejected.
  - **A short-lived ticket** (REST issues it, the socket redeems it). Advantages: works cross-origin. Disadvantages: an extra endpoint and state, not needed while same-origin.
- **Tradeoff:** Given up: **cross-origin and non-browser clients** on the channel.
- **Revisit when:** a separate origin or a native client needs the channel.
- **As built (recorded 2026-11-24, Phase 6; a record of what was built, not a new decision):** the handshake checks same-origin, not an allowlist: `sameOrigin` in `src/web/realtime/handlers.js` accepts only when the `Origin` host equals the `Host` header, which nginx passes unchanged on the socket paths.
- **Confirmed (2026-11-24, Phase 6):** Considered, Tradeoff and Revisit when explained back by the architect (ADR 0005).

---

## P2-D4. Monitoring

**Affects:** FR4, NFR3, AC7, P2-D1. **Status:** Choice approved. Builds on P1-D5 and closes the revisit trigger of P1 item 3C.

- **Choice:**
  - **Self-hosted Prometheus + Alertmanager + Grafana** (three new containers, $0 license).
  - Prometheus scrapes `app1` and `app2` directly on the Compose network every 15 s.
  - Alert rules:
    - `HighErrorRate`: `sum(rate(http_requests_total{status=~"5.."}[1m])) / sum(rate(http_requests_total[1m])) >= 0.01` for 1 minute. **The threshold means "about 1%"** (P2-S8 M1): at exactly 1.000% the floating-point ratio can fall just below 0.01, so the rule tests check 1.1% (fires) and 0.9% (does not);
    - `ReplicaDown`: `up == 0`, no waiting period (P2-S8 M7);
    - `RealtimeFanoutDegraded` (P2-D3; rule in P2-S8 M8).
  - **Meaning of NFR3 (clarified in 2c, P2-S8 M2): "detectable" means visible, not delivered.** A firing alert is visible within 5 minutes in Prometheus, in the Alertmanager UI and API, and on the Grafana dashboard. Alertmanager has no notification channel, so nobody is paged.
  - Grafana dashboards: requests, errors and latency by route and status.
  - Metrics contract: the Phase 1 JSON `GET /metrics` is **kept unchanged**. A new `GET /metrics/prometheus` (via `prom-client`), reachable on the internal network only, exposes:
    - `http_requests_total{method,route,status}`;
    - a request-duration histogram;
    - `app_errors_total{kind}`;
    - `ws_connections`;
    - `auth_logins_total{result}`;
    - a login-duration histogram;
    - `realtime_pubsub_errors_total`.
- **Why:**
  - **NFR3 math:** scrape ≤ 15 s + 1 min window + 1 min `for` + ≤ 15 s evaluation ≈ 2.5 minutes, under 5 minutes. The rule computes a rate (a numerator and a denominator) over both replicas, which NFR3 needs.
    - `rate()` handles the counter resets on restart that P1-D5 listed as a weakness.
  - FR4 and AC7: errors are visible as Grafana panels and Alertmanager alerts, not in raw logs.
  - **Team size 1:** standard, declarative rules (unit-testable with `promtool`) beat custom alerting code.
  - **P2-D1 (B2C):** a $0 license fits low revenue per user. Fully offline-testable from a clean checkout.
  - Keeping the JSON `/metrics` leaves the Phase 1 observability tests unchanged in meaning (AC8).
- **Considered:**
  - **Build basic** (JSON logs + `/metrics`, manual reading; $0, no new containers). Disadvantages: lifetime per-replica counters and no watcher, so NFR3 is met only if someone happens to look.
  - **Build basic, extended** (sliding-window counters + a custom watcher container; detection ≈ 75 s). Advantages: one container, $0. Disadvantages: custom alerting code to own and test; no history or dashboards.
  - **Sentry** (free 5K events/month; $26/month for 50K; errors only). Disadvantages: no request denominator, so it cannot evaluate "≥ 1%"; 1% of 400 req/s = 4 errors/s uses up 5,000 events in about 21 minutes; our 503s are handled responses and would need explicit capture; not offline-testable. Advantages: the best stack traces and grouping.
  - **Datadog** (≈ $15-30/host/month, so $180-360/year for one host). Advantages: full metrics, monitors and APM. Disadvantages: account and API key; not offline-testable; lock-in; cost grows per host at 10x.
- **Tradeoff:** Given up:
  1. **Error grouping and stack traces** (Sentry's strength); error details stay in the JSON logs.
  2. **Monitoring that survives host loss:** the monitoring stack runs on the same host it watches.
  3. **Edge-level 5xx counting:** nginx-generated 502/504 are not in the app metrics. Partly covered by `ReplicaDown`; full counting from nginx logs is deferred.
  4. **Known gap: no notification channel** (P2-S8 M2). Alerts must be looked at; an alert at night is seen only when someone opens a UI.
  5. **Known gap: monitoring on the same host.** If the host goes down, Prometheus, Alertmanager and Grafana go down with it, and no alert about the outage is raised.
- **Revisit when:** there is more than one host (monitoring must move off the app host); a support case needs stack traces (add Sentry for errors only); the market moves to B2B (paging and on-call); or someone other than the developer operates the service (add a notification channel).
- **Confirmed (2026-11-24, Phase 6):** Considered, Tradeoff and Revisit when explained back by the architect (ADR 0007).

---

## P2-D5. Combined SLA

**Affects:** NFR5, AC9. **Status:** Choice (computation method and conclusion) approved. **Table and conclusion updated for 2e on 2026-11-16 (P2-E5 figures, P2-S13 F1):** WorkOS is outside the app process, so the chosen rows now carry its 0.999 factor; the 2a-2d rows are kept as "Before 2e".

- **Choice:**
  - Availability = App × DB × Auth × Real-time, with the worksheet baselines: app 99.9%, managed PostgreSQL 99.95%, Auth0/WorkOS 99.9%, Pusher/Ably 99.9%.
  - Components inside the app process count as 1.0: Socket.IO (P2-D3, bounded by the app); before 2e also the custom auth (P2-D2). Since 2e, WorkOS (P2-E1) is a vendor factor of 0.999.
  - Redis counts as 1.0 under the soft-dependency reading, and as 0.999 under the strict reading.
  - **Conclusion:** 99.75% (Redis soft) ≥ the B2C target of 99.5%, so **the target is met**. The soft figure may be quoted only while `stack/realtime-redis-degraded.test.js` passes. The strict 99.65% is always shown alongside, and also meets the target. The WorkOS factor is conservative: an outage blocks only new logins, existing sessions keep working (P2-E5).
  - **Condition for the soft reading (reworded in 2b, P2-S7 B1):** while Redis is down or hung, the service keeps working: persistence, REST, new handshakes and local (same-replica) live delivery continue at baseline latency, and no replica restarts. The degraded-Redis test proves exactly this, for a stopped and for a paused Redis. The condition does **not** include "no late delivery": after a paused Redis resumes, outage edits can reach the other replica late; this is accepted because R1 never applies a delta on a mismatched base.

| Combination | Product | Availability | Downtime/yr | B2C 99.5% (43.8 h) | B2B 99.9% (8.76 h) | B2G 99.95% (4.38 h) |
|---|---|---|---|---|---|---|
| **Chosen, Redis soft:** WorkOS + Socket.IO (2e) | 0.999 × 0.9995 × 0.999 | **99.75%** | 21.9 h | met | missed | missed |
| **Chosen, Redis strict:** WorkOS + Socket.IO (2e) | 0.999 × 0.9995 × 0.999 × 0.999 | **99.65%** | 30.6 h | met | missed | missed |
| Before 2e, Redis soft: custom auth + Socket.IO (not chosen any more) | 0.999 × 0.9995 | 99.85% | 13.1 h | met | missed | missed |
| Before 2e, Redis strict (not chosen any more) | 0.999 × 0.9995 × 0.999 | 99.75% | 21.9 h | met | missed | missed |
| Auth0 + Pusher (not chosen) | 0.999 × 0.9995 × 0.999 × 0.999 | 99.65% | 30.7 h | met | missed | missed |

- **Why:**
  - The worksheet's model with the components actually chosen. Downtime per year = (1 − A) × 8,760 h.
  - Showing both Redis readings keeps the conclusion honest until the degraded-Redis test proves the soft reading.
  - **Honesty notes:**
    1. The 99.95% DB baseline is for *managed* Postgres. Ours is a self-hosted container on the same host.
    2. The two app replicas share one host and one nginx, so they are not independent.
    The real ceiling is single-host availability. These figures are the worksheet's model, not a measurement.
  - **Gap analysis (informative for B2C, required if P2-D1 changes):** App × DB alone (99.85%) is below B2B's 99.9%. Two architectural changes would close it:
    1. **App tier on two hosts or zones behind a redundant or managed load balancer.** App availability becomes 1 − 0.001² ≈ 99.9999%.
    2. **Managed Postgres with an HA standby** (≈ 99.99%).
    Together: ≈ 99.99%, which meets B2B. With an external auth vendor at 0.999, the result drops to 99.89% and still misses B2B. That is a further argument for in-app auth.
- **Considered:**
  - Counting Socket.IO as its own 0.999 factor next to the app. Rejected: it runs in the same process, so its failures are the app's failures, and multiplying would count the same failure twice.
  - Quoting only the soft figure. Rejected: it is not proven until the degraded-Redis test passes.
- **Tradeoff:** Given up: a conclusion that holds for B2B or B2G. The architecture meets only the B2C target.
- **Revisit when:** P2-D1 changes market; any component moves outside the app process (vendor auth, managed real-time); the degraded-Redis test fails (then quote 99.75% only); or measured availability falls below the computed figure.
- **Confirmed (2026-11-24, Phase 6):** Considered, Tradeoff and Revisit when explained back by the architect (ADR 0002).

---

## Spec-step choices (Phase 2)

Each choice was approved by the Software Architect. Considered, Tradeoff and Revisit when are DRAFT.

### P2-S1. Ownerless documents at migration
- **Choice:** migration `002` adds `users`, `sessions` and `documents.owner_id` (NOT NULL, FK, index on `(owner_id, updated_at DESC)`). It **deletes** existing rows that have no owner.
- **Why:** there is no real data (consistent with P1 item 6), hourly backups exist, and a NOT NULL owner keeps FR2 free of an ownerless class of documents.
- **Considered (not carried into an ADR; closed 2026-11-24, Phase 6):** assign existing rows to a bootstrap user (keeps the rows, but creates an artificial account); a nullable `owner_id` (leaves ownerless documents that FR2 cannot cover).
- **Tradeoff (not carried into an ADR; closed 2026-11-24, Phase 6):** documents created before Phase 2 are lost unless restored from a pre-migration dump.
- **Revisit when (not carried into an ADR; closed 2026-11-24, Phase 6):** real pre-Phase-2 data that must be kept turns up.

### P2-S2. Test tooling
- **Choice:** `socket.io-client` as a devDependency (**revises P1 item 7A**, "no test dependencies"). `promtool` runs from the `prom/prometheus` image, with no host install.
- **Why:** AC3, AC5 and AC6 need a real Socket.IO client. Speaking the protocol by hand would test our own reimplementation instead of the library. `promtool` is the standard way to unit-test alert rules (AC7, NFR3).
- **Considered:** a hand-written Engine.IO client in the tests (no dependency, but fragile); `promtool` on the host (an extra install step for a clean checkout).
- **Tradeoff:** the zero-test-dependency rule from Phase 1; one image pull for `promtool`.
- **Revisit when:** the real-time mechanism changes, or CI provides the tools.
- **Confirmed (2026-11-24, Phase 6):** Considered, Tradeoff and Revisit when explained back by the architect (ADR 0013).

### P2-S3. `doc.html` presentation of a 503 (changes Phase 1 behavior)
- **Choice:** a quiet inline status "Storage unavailable, retrying" with jittered backoff retries of the same PUT and version, replacing the Phase 1 `alert('Save failed (503)')`. It clears on success. A 409 during a retry goes to the normal banner. A 503 is never treated as a logout.
- **Why:** with auth depending on the database (P2-D2b), a database outage now also affects session checks. A blocking alert per failed save would interrupt typing, while retries keep the user writing, with the text protected by the draft (R4).
- **Considered:** keep the Phase 1 alert with no retry (no change, but blocking and manual).
- **Tradeoff:** a less prominent failure signal; the user may not notice a long outage until the status is read. The Phase 1 UI-contract assertion about the alert changes (marked as an intentional regression).
- **Revisit when:** users miss long outages, or retries add measurable load during an outage.
- **Confirmed (2026-11-24, Phase 6):** Considered, Tradeoff and Revisit when explained back by the architect (ADR 0006).

### P2-S4. Base diagram label fix
- **Choice:** the nginx label in the cumulative diagram now reads "host HTTP_PORT to :80" (Compose maps host `HTTP_PORT` to container port 80).
- **Why:** the previous label ":80 to HTTP_PORT" read in the wrong direction.

### P2-S5. Sub-phase 2a implementation choices (A1-A8)
Approved by the Software Architect at the end of sub-phase 2a. They refine P2-D2 and P2-D2b; several came from the independent security review of 2a. The Tradeoff lines of A1, A3 and A4 were stated by the architect; the other Tradeoff, Considered and Revisit when lines are DRAFT.

- **A1. Login rate limit**
  - **Choice:** nginx `limit_req` keyed on the client address: 10 requests/s, burst 50, answer 429 `{ "error": "Too many requests" }`. It covers `/api/auth/login` and `/api/auth/register` on the main path and on `/_replica/app1|app2`, matched case-insensitively and with an optional trailing slash.
  - **Why:** P2-D2b brute-force rule; the variant matching closes the bypass found in the security review.
  - **Considered:** a per-account limit in the app (stops distributed guessing on one account, but needs state in Postgres and is business logic, Phase 4); no limit (rejected by P2-D2b).
  - **Tradeoff:** the limit is keyed on the client address, so users behind one shared address share one budget, and an attacker spread over many addresses is not slowed.
  - **Revisit when (DRAFT):** legitimate users get 429s, or distributed guessing on one account is observed.
  - **Confirmed (2026-11-24, Phase 6):** Considered explained back by the architect (ADR 0004); Revisit when stays DRAFT.
- **A2. JSON-only writes, including logout**
  - **Choice:** a POST or PUT without `application/json` gets 415, on document writes, register, login and logout. The UI logout sends `{}`.
  - **Why:** P2-D2b CSRF rule. A cross-site HTML form cannot send `application/json`, so it cannot log a user out (security review finding 4).
  - **Tradeoff (DRAFT):** simple clients must always send a JSON body, even an empty one.
  - **Revisit when (DRAFT):** CSRF tokens are introduced, or a non-browser client needs plain form posts.
- **A3. Password and email rules**
  - **Choice:** passwords of 8-200 characters; emails must be ASCII and are stored lower-case; a login with a password over 200 characters gets the generic 401 without hashing.
  - **Why:** JavaScript's and Postgres's lower-casing agree only for ASCII, so uniqueness cannot be split between two spellings; the length cap bounds the scrypt cost of one request.
  - **Tradeoff:** non-ASCII (internationalized) email addresses are not supported.
  - **Revisit when (DRAFT):** users with internationalized addresses need accounts (then normalize in one place, for example the database, with a defined Unicode rule).
- **A4. Session lifetime and cleanup**
  - **Choice:** sessions expire after **7 days** (cookie `Max-Age` and `expires_at`). Expired rows are deleted only when the same user logs in again; there is no cleanup job.
  - **Why:** 7 days matches the B2C "stay signed in" expectation (P2-D1); cleanup on login needs no extra process.
  - **Tradeoff:** expired sessions are not cleaned until the same user logs in again, so rows of users who never return stay in the table (they are never accepted, only stored).
  - **Revisit when (DRAFT):** the `sessions` table grows enough to show in index size or backup size, or a shorter or sliding expiry is required.
- **A5. Exact-path routing**
  - **Choice:** Express strict and case-sensitive routing: `/api/auth/login/` or `/API/DOCS` answer 404 instead of reaching a route.
  - **Why:** together with A1, no spelling of an auth path reaches the app without passing the rate limit (security review finding 1).
  - **Tradeoff (DRAFT):** clients that add a trailing slash get 404.
  - **Revisit when (DRAFT):** a client needs path variants (then normalize in nginx with redirects).
- **A6. Invalid input answers**
  - **Choice:** the body is parsed only after the session check. Malformed JSON gets 400 `{ "error": "Invalid JSON body" }`, an oversized body 413, an unexpected error 500, all as JSON. `NODE_ENV=production` is set in the image.
  - **Why:** keeps the P2-D2b order (401 before validation) and never returns an HTML stack trace (security review finding 3).
  - **Tradeoff (DRAFT):** less detail in error answers when debugging.
  - **Revisit when (DRAFT):** Phase 5 introduces DTOs and validators.
- **A7. Logout when the database is down**
  - **Choice:** the server clears the cookie first, then answers 503 if the session row cannot be deleted; `index.html` warns that the session may stay valid on the server until it expires.
  - **Why:** the browser is logged out in every case, and the user is told honestly that server-side revocation did not happen (security review finding 5).
  - **Tradeoff (DRAFT):** a copied token stays valid until expiry if logout happened during an outage.
  - **Revisit when (DRAFT):** revocation must be guaranteed (then a retry queue or a denylist).
- **A8. Duplicate session cookies**
  - **Choice:** a request carrying more than one `sid` cookie gets 401.
  - **Why:** a planted second cookie (for example from a sibling subdomain) cannot choose which session is used.
  - **Tradeoff (DRAFT):** a browser that somehow holds two `sid` cookies must log in again.
  - **Revisit when (DRAFT):** the cookie name or scope changes.
- **Phase 6 (2026-11-24):** not in an ADR; kept as recorded, unconfirmed (the DRAFT markers stay). Applies to the DRAFT fields of A1-A8.

### P2-S6. Items moved or deferred at the end of 2a (A9)
Approved by the Software Architect at the end of sub-phase 2a.
- **Sessions table excluded from backups, built in 2d** (`scripts/backup.sh`, checked by `stack/backup.test.js`). `pg_dump` will skip the data of `sessions` (`--exclude-table-data`). A restore then logs everyone out, and the dumps never hold valid session tokens (they store hashes only, but a stolen dump should not keep sessions alive). Tradeoff: every restore forces a new login (confirmed by the architect, 2026-11-24, Phase 6, ADR 0002).
- **R4 (draft written on every input) and the P2-S3 "retrying" UX move to 2b,** together with the other `doc.html` changes.
- **`COOKIE_SECURE` stays unset** in `docker-compose.yml`, because the stack serves plain HTTP (TLS is a known gap, P2-D2b) and a `Secure` cookie would never be sent back. Revisit when TLS is added: set it together with TLS.

### P2-S7. Sub-phase 2b implementation choices (B1-B13)
Approved by the Software Architect at the end of sub-phase 2b (2026-11-13). They refine P2-D3, P2-D3b, P2-D3c and P2-S3. Choice is approved; **Considered, Tradeoff and Revisit when are DRAFT**.

- **B1. Late replay after a hung (paused) Redis**
  - **Choice:** accepted. The degraded-Redis test checks that local delivery continues during the outage, and that any late outage edit on the other replica arrives unchanged and in send order (for a stopped Redis: none at all). P2-D3 and P2-D5 state the behavior explicitly.
  - **Why:** a paused Redis keeps its TCP connection open, so PUBLISH commands sit in its receive buffer and run on resume (measured: all 50 outage edits about 100 ms after recovery). They are harmless because of R1 (P2-D3b): a delta is applied only on its exact base text; a stale one makes the tab resync or diverge. No text is lost and nothing is persisted from a delta. Proven in the page by `ui-realtime` test (d) and mutation "R1 ignores the base".
  - **Considered (DRAFT):**
    - Drop stale messages with a send timestamp in `edit`. Advantages: no late arrivals. Disadvantages: changes contract C9, depends on clock agreement between clients, gain is cosmetic.
    - Reset the Redis connection when the watchdog fires. Does not help: the commands are already inside Redis.
  - **Tradeoff:** a peer on the other replica may see a burst of old edits (or a resync) a moment after Redis recovers.
  - **Confirmed (2026-11-24, Phase 6):** Tradeoff explained back by the architect (ADR 0005).
  - **Revisit when (DRAFT):** deltas stop being base-checked (for example a merge/CRDT model), or users report visible flicker after Redis incidents.
- **B2. Session sweep**
  - **Choice:** every `SESSION_SWEEP_MS` (60 s; 2 s on the test stack) each replica runs one query, `token_hash = ANY(<its sockets' hashes>) AND expires_at > now()`, and disconnects the sockets whose session is not returned. A failed query disconnects nobody.
  - **Why:** the handshake checks the session once, and the logout broadcast travels through Redis. Without a sweep, a socket outlives its session after a logout during a Redis outage or an expiry while connected, and keeps receiving edits (P2-D3c, FR2, review finding 4). Cost: one indexed query per replica per minute, for up to a few thousand hashes (NFR4: about 7,500 per replica at 10x).
  - **Considered (DRAFT):**
    - Accept the gap. No cost, but a logged-out user keeps reading live edits until the socket drops.
    - A database check on every `edit`. Immediate, but a database read per message (about 4,000/s at MVP peak) and edits would stop during a database outage, against P2-D3c. Rejected.
  - **Tradeoff:** up to 60 s (plus a socket's reconnect) during which a dead session still receives edits; no revocation during a database outage.
  - **Confirmed (2026-11-24, Phase 6):** Tradeoff explained back by the architect (ADR 0005).
  - **Revisit when (DRAFT):** revocation must be immediate (for example account suspension), or the sweep query shows in database load.
- **B3. Remote delta while the tab is dirty**
  - **Choice:** a remote delta that arrives while the tab has unsaved local text sets `diverged`, even when its base matches.
  - **Why:** applying it would mix a peer's edit into text that is about to be saved by this tab, which R1-R3 do not define; first save wins (P2-D3b) decides instead.
  - **Considered (DRAFT):** apply it when the base matches (more live, but the base can only match by coincidence once the tab is dirty).
  - **Tradeoff:** while two tabs type at the same time, neither sees the other's edits live; the "edited in another tab" notice shows.
  - **Confirmed (2026-11-24, Phase 6):** Tradeoff explained back by the architect (ADR 0006).
  - **Revisit when (DRAFT):** a merge model (OT/CRDT) is adopted.
- **B4. Resync rate limit**
  - **Choice:** at most one resync GET per second per tab; a stale GET result is discarded.
  - **Why:** bounds REST load from base mismatches (P1 write/read sizing).
  - **Considered (DRAFT):** no limit (a mismatch storm becomes a GET storm).
  - **Tradeoff:** a tab that joins while another tab types continuously shows the stored text (up to about 2 s old) until the typist pauses.
  - **Confirmed (2026-11-24, Phase 6):** Tradeoff explained back by the architect (ADR 0006).
  - **Revisit when (DRAFT):** late joiners must see live text immediately (then send a snapshot on join).
- **B5. Redis subscriber keeps its offline queue**
  - **Choice:** only the publisher has no offline queue; the subscriber queues its few SUBSCRIBE commands until Redis is reachable, and failed subscribes are retried.
  - **Why:** without the queue, subscriptions issued at boot while Redis is down are lost and cross-replica delivery never resumes; the queue holds a handful of commands, not messages.
  - **Considered (DRAFT):** no offline queue on both clients (as first planned): breaks recovery.
  - **Tradeoff (DRAFT):** none measurable; the subscriber's queue is bounded by the number of channels.
  - **Revisit when (DRAFT):** the sharded adapter (many channels) is adopted.
- **B6. Hung-Redis detection**
  - **Choice:** a PING every 2 s with a 2 s timeout; a timeout is treated as a Redis error. The publisher's command queue is capped at 1,000. Subscribe errors are caught and retried.
  - **Why:** a paused Redis raises no socket error; without the watchdog the degradation is never logged or counted (P2-D3 alert), and without the cap memory grows.
  - **Considered (DRAFT):** the client's socket timeout (reset by every write, so it never fires under load).
  - **Tradeoff:** up to about 4 s before a hang is detected; publishes beyond 1,000 queued are dropped.
  - **Confirmed (2026-11-24, Phase 6):** Tradeoff explained back by the architect (ADR 0005).
  - **Revisit when (DRAFT):** Redis becomes replicated or managed (then use its failover signal).
- **B7. 503 "retrying" status details (P2-S3)**
  - **Choice:** it also covers network errors; backoff 1, 2, 4 … 30 s with ±20% jitter; other statuses (400, 404, 413) keep the alert.
  - **Why:** a network error during an outage is the same situation for the user as a 503.
  - **Tradeoff:** a permanent network failure looks like a long outage, not an error.
  - **Confirmed (2026-11-24, Phase 6):** Tradeoff explained back by the architect (ADR 0006).
  - **Revisit when (DRAFT):** offline editing is designed explicitly.
- **B8. Draft liveness (intentional change to Phase 1 behavior 1d)**
  - **Choice:** each open tab refreshes an `aliveAt` field on its own draft every 5 s, and `pagehide` marks it dead. Another tab never offers or deletes a draft refreshed in the last 15 s.
  - **Why:** R4 writes the draft on every input, so a new tab offered a live tab's typing and its Discard deleted it (review finding 2).
  - **Considered (DRAFT):** keep 1d as is (data loss in the scenario above); a cross-tab lock via `BroadcastChannel` (more code, same effect).
  - **Tradeoff:** a draft of a tab that crashed is offered only after 15 s; a localStorage write every 5 s per open tab.
  - **Confirmed (2026-11-24, Phase 6):** Tradeoff explained back by the architect (ADR 0006).
  - **Revisit when (DRAFT):** drafts move to the server, or the editor becomes a single-page app.
- **B9. Socket "unauthorized" checks `/api/auth/me` first**
  - **Choice:** the page goes to login only if `/api/auth/me` answers 401.
  - **Why:** an Origin mismatch (for example a proxy rewriting Host) also says "unauthorized" and caused a login loop (review finding 7).
  - **Tradeoff (DRAFT):** one extra request on a real logout.
  - **Revisit when (DRAFT):** the handshake gets distinct error codes for Origin and session.
- **B10. nginx connection limits**
  - **Choice:** a main config with `worker_connections 8192` and `worker_rlimit_nofile 16384`.
  - **Why:** P2-D3 NFR4 sketch: about 15,000 sockets at 10x, two descriptors per proxied socket.
  - **Tradeoff:** nginx's main config is now ours to maintain.
  - **Confirmed (2026-11-24, Phase 6):** Tradeoff explained back by the architect (ADR 0005).
  - **Revisit when (DRAFT):** more replicas or more nginx workers are added.
- **B11. `realtime_pubsub_errors_total` moves to 2c**
  - **Choice:** in 2b, pub/sub errors are counted in memory and logged as "cross-replica real-time degraded" at most every 10 s; the test checks the log line. The metric and alert come with Prometheus in 2c.
  - **Why:** the Prometheus endpoint does not exist until 2c.
  - **Tradeoff:** until 2c, the degradation is visible only in logs.
  - **Confirmed (2026-11-24, Phase 6):** Tradeoff explained back by the architect (ADR 0005).
  - **Revisit when (DRAFT):** 2c (planned).
- **B12. Degraded-Redis test on the shared test stack**
  - **Choice:** it runs on the isolated test stack used by the other stack tests; Redis is restored in a `finally` and again in a file-level `after` hook. Stack test files run one at a time (`--test-concurrency=1`), after the api and load tests, so no other test sees the broken Redis. Its memory check is coarse (`docker stats`, under 30 MiB of growth).
  - **Why:** a separate stack per test adds about a minute of startup for no extra isolation.
  - **Tradeoff (DRAFT):** the memory check catches only gross leaks.
  - **Revisit when (DRAFT):** stack tests run in parallel.
- **B13. Synchronous SHA-256 in the page**
  - **Choice:** a small built-in SHA-256, checked against `node:crypto` by a test, instead of the async `crypto.subtle`.
  - **Why:** R1 and R6 compare hashes at the moment an event arrives; an async hash lets the text change in between.
  - **Tradeoff:** about 60 lines of crypto code to maintain; slower than native for very large documents.
  - **Confirmed (2026-11-24, Phase 6):** Tradeoff explained back by the architect (ADR 0006).
  - **Revisit when (DRAFT):** documents grow large enough for hashing to show in input latency.
- **Phase 6 (2026-11-24):** not in an ADR; kept as recorded, unconfirmed (the DRAFT markers stay). Applies to the DRAFT fields left in B1-B13 (B9, B12 and B5 entirely; the Considered and Revisit when fields of the others).

### P2-S8. Sub-phase 2c implementation choices (M1-M14)
Approved by the Software Architect at the end of sub-phase 2c (2026-11-13). They refine P2-D4 and contract C10. Choice is approved; **Considered, Tradeoff and Revisit when are DRAFT**.

- **M1. `HighErrorRate` threshold means "about 1%"**
  - **Choice:** the approved rule `ratio >= 0.01` is kept. The promtool tests check 1.1% (fires after the 1-minute `for`) and 0.9% (never fires), not exactly 1.000%.
  - **Why:** the ratio of two `rate()` values at exactly 1% came out just below 0.01 in floating point, so the exact boundary is not reliable. NFR3 asks for detection of an error spike of about 1%; a 0.1-point band around the threshold does not change that.
  - **Considered:** lower the threshold to `0.0099` (fires at exactly 1%, but changes the approved rule and fires at 0.99%); rewrite as `5xx >= 0.01 × total` (still floating point, same problem).
  - **Tradeoff:** an error rate of exactly 1.000% may not alert.
  - **Revisit when:** the threshold becomes a contractual number (an SLO with a precise boundary).
  - **Confirmed (2026-11-24, Phase 6):** Considered, Tradeoff and Revisit when explained back by the architect (ADR 0007).
- **M2. No notification channel**
  - **Choice:** Alertmanager has one receiver, `operator`, with no integrations. Firing alerts are visible in the Alertmanager UI and API and on the Grafana dashboard. NFR3 "detectable" means visible within 5 minutes, not delivered to a person (P2-D4).
  - **Why:** a single operator, no secrets in the stack, and the test proves the alert reaches Alertmanager. Adding a channel later is a configuration change only.
  - **Considered:** email through SMTP (needs credentials in `.env` and secret handling); a chat webhook (needs an external account; not offline-testable).
  - **Tradeoff:** nobody is notified; an alert is seen only when someone looks.
  - **Revisit when:** someone other than the developer operates the service, or an on-call rotation exists (B2B).
  - **Confirmed (2026-11-24, Phase 6):** Considered, Tradeoff and Revisit when explained back by the architect (ADR 0007).
- **M3. Route labels for answers given before routing**
  - **Choice:** a 401 or 503 from the session check (before Express matches a route) is labelled with its route template: a UUID path segment becomes `:id`, and the result is kept only if it equals a known route; anything else, including static files, is labelled `other`.
  - **Why:** without it every AC7 503 would be labelled `other`, and 5xx by route (FR4) would be useless. Restricting labels to known routes keeps the label set bounded and puts no document id in a label.
  - **Considered (DRAFT):** label all of them `other` (bounded but useless for AC7); use the raw path (one series per document id: unbounded cardinality and leaks ids).
  - **Tradeoff (DRAFT):** a little routing knowledge duplicated in the metrics code; unknown paths are lumped together.
  - **Revisit when (DRAFT):** routes with path parameters other than a UUID are added.
- **M4. Grafana read-only, no login**
  - **Choice:** anonymous Viewer access, the login form and basic auth disabled, no admin account; the data source and dashboards are provisioned from files in `monitoring/grafana`.
  - **Why:** dashboards as code are reproducible from a clean checkout (P1-D4) and need no password in `.env`.
  - **Considered (DRAFT):** an admin password in `.env` (allows editing in the UI, but adds a secret and a README step, and UI edits are lost on rebuild).
  - **Tradeoff (DRAFT):** dashboards can be changed only by editing the JSON file; anyone who can reach the port can view them.
  - **Revisit when (DRAFT):** the UI is reachable from outside the host, or several people need their own dashboards.
- **M5. Monitoring UIs on 127.0.0.1 only**
  - **Choice:** Grafana 3001, Prometheus 9090, Alertmanager 9093, bound to 127.0.0.1, each changeable in `.env`. Test stacks use random host ports and query the APIs from inside the containers.
  - **Why:** the UIs have no authentication (M4), so they must not be reachable from the network; random ports keep tests from colliding with the developer's stack.
  - **Considered:** publish on all interfaces (reachable by anyone on the network); no host ports at all (the operator would need `docker exec` to look).
  - **Tradeoff:** remote viewing needs an SSH tunnel.
  - **Revisit when:** monitoring moves to its own host, or authentication is added in front of it.
  - **Confirmed (2026-11-24, Phase 6):** Considered, Tradeoff and Revisit when explained back by the architect (ADR 0007).
- **M6. Monitoring storage**
  - **Choice:** Prometheus keeps 15 days on a named volume, `prometheus-data`, which is not backed up. Alertmanager has no volume.
  - **Why:** 15 days covers incident review; metrics are rebuildable operational data, not user data.
  - **Considered (DRAFT):** back up the Prometheus volume (more backup size for data of low value); no volume (history lost on every restart).
  - **Tradeoff (DRAFT):** history is lost with the volume; Alertmanager silences are lost on restart.
  - **Revisit when (DRAFT):** longer-term trends (capacity planning) are needed, or silences become part of operations.
- **M7. `ReplicaDown` without a waiting period**
  - **Choice:** `up{job="app"} == 0` with no `for`, as approved in P2-D4. It fires on the first failed scrape (22-28 s measured).
  - **Why:** a replica down halves capacity and removes failover; it should be visible at once.
  - **Considered (DRAFT):** `for: 30s` (hides restarts shorter than 30 s, but delays a real outage alert by 30 s).
  - **Tradeoff (DRAFT):** a crash followed by a fast restart can raise a short alert that clears itself.
  - **Revisit when (DRAFT):** short false alerts become noise, or notifications are added (M2).
- **M8. `RealtimeFanoutDegraded` rule**
  - **Choice:** `sum by (instance) (increase(realtime_pubsub_errors_total[1m])) > 0` for 1 minute, severity `warning`. `HighErrorRate` and `ReplicaDown` are severity `page`. All go to the same receiver for now.
  - **Why:** a Redis outage degrades only cross-replica delivery (P2-D3 soft dependency), so it is less urgent than errors or a down replica; per instance shows which replica lost Redis.
  - **Considered (DRAFT):** one severity for all (no way to route later); fire without `for` (noisy on a single blip).
  - **Tradeoff (DRAFT):** a Redis blip shorter than about 1 minute raises no alert.
  - **Revisit when (DRAFT):** notification routing by severity is added (M2), or Redis becomes a hard dependency.
- **M9. What is counted**
  - **Choice:** requests with the `X-Probe` header and requests to `/healthz`, `/metrics` and `/metrics/prometheus` are not counted (the same rule as the JSON `/metrics`). Prometheus scrapes are not logged.
  - **Why:** probes and scrapes would dilute the error rate and add about 8 log lines per minute.
  - **Considered (DRAFT):** count everything (simpler, but monitoring traffic changes the 5xx ratio).
  - **Tradeoff (DRAFT):** the request rate of the monitoring itself is not visible.
  - **Revisit when (DRAFT):** scrape load must be measured.
- **M10. Metric details**
  - **Choice:** the request-duration histogram has `method` and `route` labels, not `status` (buckets 5 ms to 5 s); the login histogram has buckets 25 ms to 1 s. `auth_logins_total{result}`: 200 `success`, 401 `invalid`, 5xx `error`, anything else `rejected`. The error and login counters start at zero.
  - **Why:** dropping `status` keeps the histogram series count small; login buckets around 200 ms make NFR1's p95 readable; zero-initialized series make `rate()` and alerts work before the first event.
  - **Considered (DRAFT):** a `status` label on the histogram (more series per route).
  - **Tradeoff (DRAFT):** latency cannot be split by status.
  - **Revisit when (DRAFT):** slow error responses need to be told apart from slow successes.
- **M11. Built-in process metrics**
  - **Choice:** prom-client's default process metrics (memory, CPU, event-loop lag) are exposed in addition to the C10 list.
  - **Why:** they cost nothing to add and help explain latency (NFR1, NFR2).
  - **Tradeoff (DRAFT):** a few dozen more series per replica.
  - **Revisit when (DRAFT):** series count or scrape size becomes a concern.
- **M12. Pinned versions**
  - **Choice:** `prom/prometheus:v3.1.0`, `prom/alertmanager:v0.28.0`, `grafana/grafana:11.4.0`; `prom-client` 15.1.3.
  - **Why:** reproducibility from a clean checkout (P1-D4).
  - **Tradeoff (DRAFT):** three more image pulls on a fresh deploy (Grafana is several hundred MB, against the 10-minute deploy budget); upgrades are manual.
  - **Revisit when (DRAFT):** a security fix is published for one of them.
- **M13. AC7 test traffic and the pub/sub counter**
  - **Choice:** the AC7 test sends a request every 200 ms through nginx; during the database outage each takes about 2 s (connection timeout), about 0.45 requests/s. The 2b in-memory pub/sub error count became `realtime_pubsub_errors_total` (B11 done), and the degraded-Redis test checks that it grows.
  - **Why:** the alert depends on the share of errors, not the volume; the boundary at high load is covered by the promtool tests.
  - **Tradeoff (DRAFT):** the integration test does not exercise the rule at production traffic levels.
  - **Revisit when (DRAFT):** the rule starts depending on volume (for example a minimum request rate).
- **M14. C10 covers all spellings of the path**
  - **Choice:** nginx answers 404 to any spelling of `/metrics/prometheus` (case-insensitive, trailing slash), including the `/_replica` paths. The JSON `/metrics` is unchanged.
  - **Why:** the endpoint must stay internal (C10) the same way the auth paths cannot be bypassed (P2-S5 A1, A5).
  - **Tradeoff (DRAFT):** none measurable.
  - **Revisit when (DRAFT):** Prometheus scrapes through nginx, or a second metrics path is added.
- **Phase 6 (2026-11-24):** not in an ADR; kept as recorded, unconfirmed (the DRAFT markers stay). Applies to M3, M4 and M6-M14.

### P2-S9. Sub-phase 2d verification choices (V0-V5)
Approved by the Software Architect at the end of sub-phase 2d (2026-11-14). Choice is approved; **Considered, Tradeoff and Revisit when are DRAFT**.

- **V0. As-built Phase 2 diagram**
  - **Choice:** the cumulative diagram at the top of this file shows the as-built Phase 0 + 1 + 2 system and replaces the approved Phase 0 + 1 diagram, which is kept in git history only (commit `13c19c0` and earlier).
  - **Why:** HowToWork requires one cumulative diagram that matches what was built. It was checked against the code, not copied from the target. Differences from the target: no notification channel (M2), monitoring UIs on 127.0.0.1 only (M5), read-only Grafana (M4), backup changed (P2-S6), `DELETE /api/docs/:id` in the API only.
  - **Considered (not carried into an ADR; closed 2026-11-24, Phase 6):** keep both diagrams in the file (history visible without git, but two diagrams to keep in sync and a longer file).
  - **Tradeoff (not carried into an ADR; closed 2026-11-24, Phase 6):** the Phase 0 + 1 picture is seen only through git history.
  - **Revisit when (not carried into an ADR; closed 2026-11-24, Phase 6):** the next phase changes a component or a connection (the diagram is updated again at its end).
- **V1. NFR1 test: logins alone, through nginx**
  - **Choice:** a test in `tests/load/load.test.js` registers 20 users, then sends 6 logins/s on an open-loop schedule for 60 s (360 logins) through nginx to both replicas, with the rate limit active and no other load, and asserts every status is 200 and p95 < 200 ms. Measured: p50 47 ms, **p95 58 ms** (53 ms in the full run), in line with the P2-D2 estimate of about 50-85 ms.
  - **Why:** the number isolates the password-hash cost that NFR1 depends on (P2-D2). A mutation (scrypt `p` raised 8×) gave p95 278 ms and the test failed.
  - **Considered (not carried into an ADR; closed 2026-11-24, Phase 6):** logins during the 100 writes/s run (more realistic, but a failure would not show whether writes or logins caused it).
  - **Tradeoff (not carried into an ADR; closed 2026-11-24, Phase 6):** login latency under concurrent write load is not measured; same-machine generator, one run.
  - **Revisit when (not carried into an ADR; closed 2026-11-24, Phase 6):** the hash parameters change, logins move to a vendor, or production login p95 (the `auth_login_duration_seconds` histogram) approaches 200 ms.
- **V2. Fresh-machine deploy time: one-off measurement**
  - **Choice:** the real `stack/deploy.test.js` (clone mode) was run once by hand against an isolated Docker daemon with an empty image store (docker-in-docker). **Result: 44 s** from clone to healthy, including the build and the pull of all 7 images (about 1.4 GB), against the 10-minute budget (P1-NFR5). **This figure is a one-off on this machine's internet connection**, not a precise or general figure. It is not part of `npm test`.
  - **Why:** an empty image store is the honest "new machine" case; a separate daemon left the developer's images untouched.
  - **Considered (not carried into an ADR; closed 2026-11-24, Phase 6):** automate it in `npm test` (repeatable, but needs a privileged docker-in-docker container in the suite).
  - **Tradeoff (not carried into an ADR; closed 2026-11-24, Phase 6):** no regression guard: an image-size or network change is noticed only by measuring again.
  - **Revisit when (not carried into an ADR; closed 2026-11-24, Phase 6):** a large image is added, deploys move to another network or CI, or a deploy gets close to 10 minutes.
- **V3. SLA test (AC9) in `tests/docs/sla.test.js`**
  - **Choice:** the test parses the P2-D5 table, recomputes every product, availability (±0.01 percentage points) and downtime per year (±0.1 h), checks every met/missed cell against the target in its column header, and checks the conclusion line against the "Chosen" row and the market chosen in P2-D1. A second test feeds 5 broken copies (product, downtime, cell, conclusion, market changed to B2B) and each must be rejected. It runs first in `npm test` (`npm run test:docs`, no stack).
  - **Why:** AC9 asks for a computed SLA with a conclusion; reading the table from this file keeps the document and the test in step. The self-test shows the checker is not accepting everything.
  - **Considered (not carried into an ADR; closed 2026-11-24, Phase 6):** a hard-coded expected table in the test (simpler, but would not notice when the document changes).
  - **Tradeoff (not carried into an ADR; closed 2026-11-24, Phase 6):** the test depends on the table layout and the wording "target is met" / "target is missed"; a reformat breaks it.
  - **Revisit when (not carried into an ADR; closed 2026-11-24, Phase 6):** P2-D5 is restructured, or the market (P2-D1) changes.
- **V4. Sessions excluded from backups (implements P2-S6 A9)**
  - **Choice:** `scripts/backup.sh` runs `pg_dump --exclude-table-data=sessions`: the table definition is dumped, its rows are not. `stack/backup.test.js` restores a real dump and checks that `sessions` exists with 0 rows (while the source has live sessions) and that `users` is restored. A mutation (flag removed) made the test fail.
  - **Why:** dumps never carry session tokens (even as hashes); a restore forcing a new login is acceptable for B2C.
  - **Considered (not carried into an ADR; closed 2026-11-24, Phase 6):** dump everything (a restore keeps users signed in, but a stolen dump keeps sessions alive until they expire).
  - **Tradeoff (not carried into an ADR; closed 2026-11-24, Phase 6):** every restore logs every user out.
  - **Revisit when (not carried into an ADR; closed 2026-11-24, Phase 6):** sessions move out of Postgres, or a restore must be invisible to users.
- **V5. Clean-checkout test also runs the SLA test**
  - **Choice:** `stack/clean-checkout.test.js` runs `npm ci`, `npm run test:docs` and `npm run test:api` in a fresh clone of the committed state.
  - **Why:** AC9 must hold from a clean checkout like every other acceptance criterion.
  - **Considered (not carried into an ADR; closed 2026-11-24, Phase 6):** leave the clean-checkout test as API-only.
  - **Tradeoff (not carried into an ADR; closed 2026-11-24, Phase 6):** the test fails whenever the committed state lacks the docs test (as it did until 2d was committed); it still does not run the stack tests in the clone.
  - **Revisit when (not carried into an ADR; closed 2026-11-24, Phase 6):** a new test group is added (add it to the clone run), or CI takes over the clean-checkout role.

---

## Sub-phase 2e: WorkOS identity (reopens P2-D2)

Opened on 2026-11-16. **Open risk:** WorkOS-side deletions and revocations reach our sessions only by hand, so access can last up to 7 days (P2-E8). The **Choice** of P2-E1 to P2-E9 was explicitly approved by the Software Architect on 2026-11-16. **Considered, Tradeoff and Revisit when are DRAFT** until the architect confirms they can explain them. WorkOS facts below were checked in the WorkOS documentation on 2026-11-16 (pages named inline). Nothing in 2e is implemented yet; the as-built diagram and P2-D5's table are updated only at the end of 2e.

---

## P2-E1. Identity provider and integration pattern

**Affects:** FR1, FR2, NFR1, NFR5, AC1-AC4, P2-D2, P2-D2b, P2-D3c, P2-D5. **Status:** Choice approved (Option A, 2026-11-16).

- **Choice:**
  - **WorkOS AuthKit (hosted login page) proves who the user is:** email/password and Google sign-in. The browser is redirected to WorkOS and comes back to our callback.
  - **Our own session is created on the callback.** The app exchanges the one-time code with WorkOS on the server, maps the WorkOS user to our `users` row, and creates an opaque session exactly as in P2-D2: a random 32-byte token in an `HttpOnly; SameSite=Lax` cookie, only its SHA-256 hash in `sessions`, 7-day expiry.
  - **WorkOS tokens do not authorize our requests.** Everything after login is unchanged: the P2-D2b status order, the owner filter, the Socket.IO handshake and `join` check, logout disconnect, the 60 s sweep, backups without session rows.
  - Kept from P2-D2: the credential form. Replaced: the provider and the password hashing (scrypt is removed after the cutover).
- **Why:**
  - **Architect's reason:** "The system is collaborative and live, so logout must revoke the session immediately and also close the user's socket connection, without waiting for a token to expire. A keeps AC1, socket auth, the sweep and backups unchanged, and existing users aren't logged out at cutover."
  - **Reopen reason:** Google sign-in and managed password security (P2-D2 Tradeoff items 1 and 2), done while few components depend on auth.
  - **FR1:** our logout still deletes the session row and disconnects that session's sockets (C7), so revocation stays immediate.
  - **Cost:** WorkOS pricing: "First 1 million monthly active users free", and AuthKit includes email + password, social login, passkeys and MFA (workos.com/pricing). Scenario S-B peaks at 10,000 + 90,000 × 11 = **1,000,000 MAU in month 12**, exactly at the free limit, so year 1 costs **$0** in both scenarios. Above 1M MAU the price is $2,500/month per extra million.
  - **NFR1** is redefined in P2-E2 (our callback does no password hashing). **NFR5** is recomputed in P2-E5.
- **Considered:**
  - **A. WorkOS for identity, our sessions stay (chosen).** See Why.
  - **B. WorkOS owns the sessions** (WorkOS sealed-session cookie and short-lived JWT access tokens, our `sessions` table removed).
    - Advantages: less code to own; no database read per request.
    - Disadvantages: logout takes effect only when the access token expires, which breaks AC1's revocation; the handshake, the sweep and the logout disconnect need a redesign.
  - **C. Our login page, WorkOS password APIs behind it.**
    - Advantages: C5-C8 stay as they are; the smallest UI change.
    - Disadvantages: no Google sign-in without the redirect flow anyway; we still handle passwords in transit.
  - **D. Stay custom, add an identity interface in Phase 3, swap later.**
    - Advantages: no risk now; fits Phase 3's theme.
    - Disadvantages: no Google sign-in; the switch costs more after Phase 3 and Phase 4 add dependents.
- **Tradeoff:** Given up:
  1. **Login no longer works offline from the vendor:** a WorkOS outage blocks new logins (existing sessions keep working).
  2. **User records also live at WorkOS:** lock-in, and two user stores to keep in step (our `users` row maps to a WorkOS user id).
  3. **Two session layers** (WorkOS's and ours) that can disagree; see the WorkOS logout/revocation decision still to be approved.
  4. **Control over end-to-end login time** (P2-E2).
  5. **End-to-end login in tests:** clean-checkout tests use a fake WorkOS (P2-E3).
- **Revisit when:** MAU approaches 1,000,000 or WorkOS pricing changes; WorkOS outages show up in login errors; P2-D1 moves to B2B (AuthKit's enterprise SSO fits this pattern, organizations are added); session lookups show in database CPU at 10x (the P2-D2 trigger still applies to our sessions).
- **Confirmed (2026-11-24, Phase 6):** Considered, Tradeoff and Revisit when explained back by the architect (ADR 0004).

---

## P2-E2. NFR1 redefined: our server's callback time

**Affects:** NFR1, P2-S9 V1. **Status:** Choice approved (2026-11-16).

- **Choice:**
  - **NFR1 now reads:** p95 < 200 ms for **our server's handling of the login callback**, **excluding the WorkOS code-exchange call**, at MVP scale.
  - The total time the user waits (redirects to WorkOS and Google, their pages, the code exchange) is no longer bound by NFR1.
  - The WorkOS call gets its own latency histogram, so the excluded part stays visible.
  - The P2-S9 V1 load test keeps its shape (6 logins/s, 60 s, through nginx) but drives the callback against the fake WorkOS (P2-E3), whose answer takes about 0 ms, so the measured p95 is our time only.
- **Why:**
  - **Architect's approval:** gives up control over the login time itself in exchange for security and Google sign-in.
  - **Math:** our part is the state check (in memory), one indexed user read or upsert (≈ 1-2 ms) and one session insert (≈ 1-2 ms), so ≈ 5-10 ms against 200 ms. The scrypt cost of ≈ 50 ms (P2-D2) disappears, and with it the libuv thread-pool load in P2-D2's 10x math (NFR4).
  - The end-to-end path has 2 or more round trips over the internet (≈ 300-600 ms, P2-D2 Why), which we cannot control or test from a clean checkout.
- **Considered:**
  - **Keep NFR1 end-to-end at 200 ms.** Advantage: describes what the user feels. Disadvantage: not achievable with a hosted login, and not testable offline.
  - **End-to-end with a new target (for example p95 < 1 s), measured in production.** Advantage: honest about the user's experience. Disadvantage: no automated test from a clean checkout; depends on WorkOS and Google.
- **Tradeoff:** the NFR1 number no longer describes what the user feels; a slow WorkOS or Google login shows only in the separate histogram, and nothing fails a test because of it.
- **Revisit when:** users complain about login time; the WorkOS-call histogram p95 rises above about 1 s; or login moves back in-house.
- **Confirmed (2026-11-24, Phase 6):** Considered, Tradeoff and Revisit when explained back by the architect (ADR 0004).

---

## P2-E3. Test strategy for an external identity provider

**Affects:** AC1-AC4, AC8, NFR1, P2-S2. **Status:** Choice approved (2026-11-16).

- **Choice:**
  - **AC tests use a fake WorkOS:** a small HTTP service in the test stack that implements only the WorkOS calls we use (authorization redirect, code exchange, user creation for the import, logout URL) and returns known test users. The app reaches it through its configured WorkOS base URL.
  - **One opt-in test against a real WorkOS staging environment**, run only when the WorkOS staging credentials are set in the environment, as its own npm script. The default `npm test` skips it.
  - Google sign-in end-to-end stays a **manual check** by the architect (Google's page cannot be driven by our tests).
- **Why:**
  - HowToWork: every acceptance criterion has an automated test that runs from a clean checkout. A clean checkout has no WorkOS secrets (the P2-D2 testability argument).
  - The fake keeps AC1-AC4 meaningful: they test *our* callback, sessions, revocation and ownership, which is the code we own.
  - The opt-in test catches the fake drifting away from the real WorkOS API.
- **Considered:**
  - **Real WorkOS staging in every run.** Advantage: no drift. Disadvantages: secrets needed in every checkout; network-dependent and flaky; breaks the clean-checkout rule.
  - **Replace the WorkOS SDK inside the app process (in-process mock).** Advantage: fastest. Disadvantages: does not exercise the HTTP path; puts test seams into the app.
- **Tradeoff:** the fake can diverge from the real WorkOS, and only the opt-in test notices, only when someone runs it. Google sign-in is never tested automatically.
- **Revisit when:** the opt-in test fails while the default suite passes (the fake drifted); or CI with stored secrets exists (then run the opt-in test there on every change).
- **Confirmed (2026-11-24, Phase 6):** Considered, Tradeoff and Revisit when explained back by the architect (ADR 0013).

---

## P2-E4. HTTPS is a go-live requirement

**Affects:** P2-D2b (known TLS gap), P2-S6, FR1. **Status:** Choice approved (2026-11-16).

- **Choice:**
  - **HTTPS is a hard requirement before going live** (any deployment that is not on the developer's machine). The cookie's `Secure` flag (`COOKIE_SECURE`) is set there.
  - **TLS is not built in 2e.** 2e runs locally against a WorkOS staging environment, and the "No TLS" gap stays open locally until go-live.
  - **Check (first implementation step of 2e): whether a WorkOS staging environment accepts an `http://localhost` redirect URI.** *Result (2e-1, 2026-11-16): **accepted.*** The architect registered `http://localhost:3000/api/auth/callback` (default), `http://localhost:*/api/auth/callback`, the initiate-login URI `http://localhost:3000/api/auth/login` and the sign-out URI `http://localhost:3000/login.html`; the dashboard accepted all four. `tests/workos/staging.test.js` (opt-in) confirms that WorkOS sends ports 3000 and 3180 on to the hosted sign-in page, and that an unregistered URI is refused (WorkOS redirects it to its `redirect-uri-invalid` page instead of returning an HTTP error). No local TLS or tunnel is needed in 2e.
- **Why:**
  - Without TLS, the session cookie and the one-time login code travel in plain text and can be stolen on the network.
  - WorkOS states for sign-out URLs: "The protocol of the URL must not be http: in production environments" (workos.com/docs/user-management/sessions).
- **Considered:**
  - **Build TLS inside 2e.** Advantage: closes the gap early. Disadvantage: certificates and nginx work in 2e for a system that only runs locally.
  - **Keep it a known gap with no gate.** Rejected: a live system with an identity provider over plain HTTP leaks session tokens.
- **Tradeoff:** until go-live, cookies and codes travel unencrypted on the local machine; acceptable only on localhost.
- **Revisit when:** the first non-local deployment is planned; then TLS gets its own decision (for example, TLS at nginx with Let's Encrypt, or a managed load balancer).
- **Confirmed (2026-11-24, Phase 6):** Considered, Tradeoff and Revisit when explained back by the architect (ADR 0004).

---

## P2-E5. Combined SLA with WorkOS

**Affects:** NFR5, AC9, P2-D5. **Status:** Choice (figures and conclusion) approved (2026-11-16).

- **Choice:**
  - WorkOS is outside the app process, so it gets its own factor: the worksheet baseline 0.999 (the same baseline P2-D5 uses for Auth0/WorkOS).
  - **Conclusion for the planned 2e system:** 99.75% (Redis soft) ≥ the B2C target of 99.5%. The strict reading gives 99.65%, which also meets it.
  - P2-D5's table describes the system as built. It is replaced with these rows **at the end of 2e**, when WorkOS is actually in the system; the AC9 test (`tests/docs/sla.test.js`) then checks the new rows.

| Combination (planned, 2e) | Product | Availability | Downtime/yr | B2C 99.5% (43.8 h) | B2B 99.9% (8.76 h) | B2G 99.95% (4.38 h) |
|---|---|---|---|---|---|---|
| WorkOS + Socket.IO, Redis soft | 0.999 × 0.9995 × 0.999 | 99.75% | 21.9 h | met | missed | missed |
| WorkOS + Socket.IO, Redis strict | 0.999 × 0.9995 × 0.999 × 0.999 | 99.65% | 30.6 h | met | missed | missed |

- **Why:**
  - Downtime per year = (1 − A) × 8,760 h. 0.999 × 0.9995 × 0.999 = 0.99750 → 21.9 h; × 0.999 again = 0.99650 → 30.6 h. The B2C budget is 43.8 h, so the margin falls from 30.7 h (P2-D5) to 21.9 h (soft).
  - **Honesty notes:**
    1. 0.999 is the worksheet's baseline, not WorkOS's published SLA (not checked).
    2. **The factor is conservative:** with P2-E1, a WorkOS outage blocks only *new* logins. Users with a session keep editing. Multiplying by 0.999 counts a login-only outage as a full outage.
    3. P2-D5's notes still apply: the DB baseline assumes managed Postgres, and everything runs on one host.
- **Considered:**
  - **Count WorkOS as 1.0** because existing sessions survive an outage. Advantage: closer to what users experience. Disadvantage: hides that new users and users whose session expired cannot log in.
- **Tradeoff:** about 8.8 h/year more modelled downtime than P2-D5; B2B (99.9%) moves further away (with the P2-D5 gap-analysis fixes, 99.89% instead of 99.99%).
- **Revisit when:** P2-D1 changes market; WorkOS publishes an SLA below 99.9%; or measured login failures caused by WorkOS exceed the modelled 8.76 h/year.
- **Confirmed (2026-11-24, Phase 6):** Considered, Tradeoff and Revisit when explained back by the architect (ADR 0002).

---

## P2-E6. Google OAuth credentials

**Affects:** P2-E1, P2-E4. **Status:** Choice approved (2026-11-16).

- **Choice:**
  - **During 2e:** the WorkOS staging environment's **shared Google credentials** (provider `GoogleOAuth`). WorkOS: "WorkOS provides a default Google Client ID and Client Secret combination", available only in staging; Google's screen shows WorkOS's name and logo (workos.com/docs/integrations/google-oauth).
  - **Before go-live (together with HTTPS, P2-E4):** our own Google OAuth client:
    1. a Google Cloud project with an OAuth consent screen;
    2. an OAuth client of type "Web application";
    3. its authorized redirect URI is the one shown in the WorkOS Dashboard (Authentication → OAuth providers → Google → Manage);
    4. the client ID and secret are pasted into WorkOS under "Your app's credentials";
    5. the app is **published** in Google (otherwise users get "Access Blocked");
    6. no extra scopes, so Google app verification is not needed for sign-in.
- **Why:** building and testing 2e needs no Google setup; the production setup is a known checklist and does not change our code (only WorkOS Dashboard configuration).
- **Considered:**
  - **Our own Google client from the start.** Advantage: our branding on Google's screen from day one. Disadvantage: Google Console work and one more secret during development.
- **Tradeoff:** during 2e, Google's consent screen shows WorkOS's name and logo; the production Google client is untested until go-live.
- **Revisit when:** the first non-local deployment; or a demo needs our own branding.
- **Confirmed (2026-11-24, Phase 6):** Considered, Tradeoff and Revisit when explained back by the architect (ADR 0004).

---

## P2-E7. Migration of existing users and cutover

**Affects:** FR1, FR2, AC1, AC4, P2-D2, P2-E1. **Status:** Choice approved (2026-11-16), with the architect's addition (linking test). **SUPERSEDED on 2026-11-16 by P2-E13:** there are no real users, so no existing account needs to survive the switch (architect, 2026-11-16; replaced by P2-E13). No import is built and the rollback flag is removed. The staging check results below stay as a record; `scripts/workos-hash.js` is kept until the architect says otherwise.

- **Choice:**
  1. **One-time import script:** creates each existing user in WorkOS with their existing scrypt hash and stores the returned WorkOS user id in a new `users.workos_user_id` column.
  2. **Hash conversion:** our stored `scrypt$16384$8$1$<salt b64>$<key b64>` becomes WorkOS's PHC format `$scrypt$v=1$n=16384,r=8,p=1,kl=64$<salt>$<hash>`, base64 with the `=` padding trimmed, `password_hash_type: "scrypt"` (workos.com/docs/migrate/other-services).
  3. **Our `users.id` stays the internal key**, so `documents.owner_id` and every ownership check are unchanged.
  4. **A user whose import fails** gets a password reset through WorkOS.
  5. **Existing sessions stay valid** at cutover: nobody is logged out.
  6. **Rollback:** the custom login path stays behind a configuration flag for one release; then scrypt and `users.password_hash` are removed (after 2e, its own step). **In that removal step, `password_hash` is cleared or dropped for imported users too, and a test proves no user row holds a hash** (architect's addition, 2026-11-16; see P2-E10).
  7. **Required staging checks before cutover**, results recorded in this decision:
     - **(a) Hash import:** one user with a known password is imported and logs in with that password in staging. *Result (2e-1, 2026-11-16): **passed.*** `tests/workos/staging.test.js` (opt-in) hashes an 8-character lowercase password exactly as `server.js` does, converts it with `scripts/workos-hash.js`, imports it with `email_verified: true`, logs in with the password through the WorkOS API (200, same user id), and is rejected with a wrong password (400 `invalid_credentials`). Mutation checks: a salt encoded as text instead of bytes, or a wrong key length, are rejected, so WorkOS uses the salt as decoded bytes like our code. Further findings: (1) a password below the WorkOS policy (10 characters, complexity 3) still logs in after import, so existing users are not locked out by the policy; (2) a user imported with `email_verified: false` gets 403 `email_verification_required` on password login (a one-time email code); (3) the staging environment routes `@example.com` to a seeded test SSO connection (`sso_required`), so tests use `@example.net`.
     - **(b) Google linking (architect's addition):** an imported email/password user then signs in with Google using the same email; check whether WorkOS links it to the same WorkOS user (same user id) or creates a second user. **If WorkOS does not link them, work stops and the consequence for existing users is brought to the architect before continuing.** *Result (2e-1, 2026-11-16, run by the architect with `tests/workos/linking-check.js`): **linked, in both import modes.*** Round 1, imported with `email_verified: false`: the Google sign-in returned the same WorkOS user id (`authentication_method` GoogleOAuth), 1 user with that email. Round 2, imported with `email_verified: true`: the same result. The WorkOS event log (read by the agent) confirms both rounds and adds one fact: **in round 1 the Google sign-in changed the user's `email_verified` from false to true** (`user.updated` event). The work does not stop; the consequence of that fact is recorded in P2-E11.
- **Why:** users keep their passwords, documents keep their owners, nobody is logged out, and there is a way back. Plain `scrypt` in PHC format is a supported import type (`bcrypt, scrypt, firebase-scrypt, ssha, ssha256, pbkdf2, and argon2`, workos.com/docs/reference/user-management/user/create). The documentation does not say whether the salt is used as decoded bytes (as our code does), so check (a) proves it.
- **Considered (superseded, not carried into an ADR; closed 2026-11-24, Phase 6):**
  - **Everyone resets their password.** Advantage: simplest, no hash conversion. Disadvantage: every user is interrupted.
  - **Switch with no rollback flag.** Advantage: less code. Disadvantage: no way back if the WorkOS path fails in production.
- **Tradeoff (superseded, not carried into an ADR; closed 2026-11-24, Phase 6):** for one release, two login paths exist in the code; the user record lives in two places that must stay in step.
- **Revisit when (superseded, not carried into an ADR; closed 2026-11-24, Phase 6):** check (a) fails (then the migration moves to password resets); check (b) shows no linking (then the architect decides how existing users are matched); or the rollback flag is still in the code after one release.

---

## P2-E8. WorkOS logout and WorkOS-side revocation

**Affects:** FR1, AC1, AC3, P2-D3c, P2-E1, P2-E4. **Status:** Choice approved (2026-11-16), with the open risk recorded as the architect asked.

- **Choice:**
  - **Included in 2e:** our logout also ends the **WorkOS** session: after deleting our session and disconnecting its sockets (C7), the response gives the browser WorkOS's logout URL to go to. Without this, on a shared computer, "Sign in" would sign the previous user straight back in.
  - **Deferred:** reacting to changes made **on the WorkOS side** (`session.revoked`, `user.deleted`, workos.com/docs/events), by webhook or by the Events API. Until then, a user deleted or a session revoked in the WorkOS Dashboard is also removed from our database by hand (a runbook step).
- **Why:**
  - A webhook needs a public HTTPS endpoint, which waits for go-live (P2-E4).
  - In B2C nobody except us manages users in WorkOS, so WorkOS-side changes are rare and made by us.
- **Considered:**
  - **Poll the WorkOS Events API from the app.** Advantage: works without a public address, could be in 2e. Disadvantage: a third background job (next to the sweep and metrics); a cursor to store.
  - **Webhook in 2e.** Advantage: immediate. Disadvantage: needs a tunnel or TLS now.
- **Tradeoff:** WorkOS-side deletions and revocations do not reach our sessions automatically.
- **Open risk (recorded at the architect's request):** **a user deleted, or a session revoked, in the WorkOS Dashboard keeps access through our session for up to 7 days** (our session expiry, P2-D2), including open sockets, unless the runbook step is done. Owner: Software Architect. Status: open.
- **Revisit when:** going live with HTTPS; or the first time anyone besides us manages users in WorkOS.
- **Confirmed (2026-11-24, Phase 6):** Considered, Tradeoff and Revisit when explained back by the architect (ADR 0004).

---

## P2-E9. Contract and schema changes (C11-C14, migration 003)

**Affects:** C5-C8, P2-D2b, AC1-AC4, AC8, `login.html`, nginx. **Status:** Choice approved (2026-11-16).

- **Choice:**

| # | Change |
|---|---|
| C11 | `POST /api/auth/register` and `POST /api/auth/login` (C5, C6) are **removed**. Registration and login happen on WorkOS's hosted page. |
| C12 | New `GET /api/auth/login[?provider=google]`: 302 to WorkOS; sets a short-lived state cookie (protects the login flow against cross-site forgery). |
| C13 | New `GET /api/auth/callback?code&state`: on success sets our session cookie and 302 to `/index.html`; on a bad state or code, 302 to `/login.html?error=…` with no session; 503 when the database is unavailable. |
| C14 | `POST /api/auth/logout` (C7): `200 { "logoutUrl": "…" }`, the WorkOS logout URL the browser goes to next; 204 when there is no WorkOS session. Deleting our session and disconnecting its sockets is unchanged. |

  - **Unchanged:** C1-C4, C8 (`GET /api/auth/me`), C9, C10; the document shape and the version/409 mechanism.
  - **`login.html`:** two buttons, "Sign in" and "Continue with Google".
  - **nginx rate limit:** moves to `/api/auth/login` and `/api/auth/callback`.
  - **Migration 003:** `users.workos_user_id` (text, unique, nullable until the import is done); `users.password_hash` becomes nullable; `sessions.workos_session_id` (text, nullable, needed for the WorkOS logout URL).
  - **Effect on P2-D2b:** the generic login 401, the 409 on a duplicate email and the email-enumeration gap now belong to WorkOS's hosted page, not to us.
- **Why:** the hosted login (P2-E1, Google sign-in) replaces our password endpoints; everything after the session cookie exists stays the same, so C1-C4 and C8-C10 do not change.
- **Considered (DRAFT):**
  - **Keep `POST /api/auth/login` and `/register` as aliases that answer with a redirect URL.** Advantage: old clients keep working. Disadvantage: two ways to do one thing; we have no other clients.
- **Tradeoff (DRAFT):** the login contract is now a browser redirect flow, so non-browser clients cannot log in with email and password through our API.
- **Revisit when (DRAFT):** a non-browser client (mobile app, CLI) is planned.
- **Phase 6 (2026-11-24):** not in an ADR; kept as recorded, unconfirmed (the DRAFT markers stay).

---

## P2-E10. Sub-phase 2e plan: target diagram, sub-phases, test plan

**Affects:** P2-E1 to P2-E9, AC1-AC9, NFR1. **Status:** Choice approved (2026-11-16), with the architect's change to AC1.

- **Choice:**
  - **Target diagram:** the planned 2e diagram in `phase2e-plan.md` section 1 (WorkOS and Google as an external identity layer on the login path only; changed: `login.html`, `index.html`, nginx, app1/app2, Postgres, `schema`; new: the one-shot user import). It replaces the cumulative diagram at the top of this file only as the as-built version at the end of 2e.
  - **Sub-phases:** 2e-1 WorkOS staging checks (stop and report if localhost is refused or Google linking fails); 2e-2 login through WorkOS; 2e-3 import and cutover; 2e-4 verification and documentation.
  - **Test plan:** `phase2e-plan.md` section 3. **AC1 (architect's change):** the existing "salted password hashes" check is **kept for the legacy login path** while the rollback flag exists; **added:** "no password material is stored for users created through WorkOS"; **added for the removal step:** when the flag and scrypt are removed, a test asserts that `password_hash` is cleared or dropped for imported users too.
- **Why:** the order puts the three unknowns (localhost callback, hash import, Google linking) first, before any code depends on them; the AC1 change keeps the hash guarantee for as long as hashes are still created, and closes it when they are removed, so no stored hash is left behind unchecked.
- **Considered (not carried into an ADR; closed 2026-11-24, Phase 6):**
  - **Replace the AC1 hash check outright** (the first proposal). Advantage: one check fewer. Disadvantage: the legacy path would still create hashes with no test, and imported hashes could stay in the database after the removal.
  - **One sub-phase for login and import together.** Advantage: fewer gates. Disadvantage: a failed import would block the login work.
- **Tradeoff (not carried into an ADR; closed 2026-11-24, Phase 6):** four gates make 2e slower; the removal-step test runs only when that later step happens.
- **Revisit when (not carried into an ADR; closed 2026-11-24, Phase 6):** a 2e-1 check fails (the plan changes before 2e-2); or the removal step is scheduled (then its test is written first).

---

## P2-E11. Existing users are imported as "email not verified"

**Affects:** FR1, P2-E7, 2e-3. **Status:** Choice approved (2026-11-16). **SUPERSEDED on 2026-11-16 by P2-E13** (no import, so no import mode): there are no real users, so no existing account needs to survive the switch (architect, 2026-11-16; replaced by P2-E13). **Open check (c) is superseded too and will not be run.**

- **Choice:** the one-time import (P2-E7) creates every existing user with `email_verified: false`.
- **Why:**
  - The custom sign-up (P2-D2) never checked that a user owns their email address, so marking them verified would state something we do not know.
  - Effect measured in 2e-1 (P2-E7 a): such a user's first password login gets 403 `email_verification_required`, a one-time code sent to the mailbox. Only the mailbox owner can pass it.
  - **What this protects against ("pre-account hijacking"):** someone registered *another person's* email in our app before the owner did, and knows that password. With "not verified", that person cannot log in with the password without a code from the owner's mailbox.
  - **Limit found in 2e-1 (P2-E7 b):** a Google sign-in by the real owner **links** to the imported user **and sets `email_verified` to true**. After that, the protection above depends on whether WorkOS still accepts the old imported password for that user. This is not known yet: **open check (c)**.
- **Open check (c) (SUPERSEDED with this decision, not run):** import a user as "not verified" with a known throwaway password, sign in with Google as the owner, then try the password. *Result: not run yet.* If the password still works, the pre-account-hijacking risk stays open for every existing user who later signs in with Google, and this decision comes back to the architect (the alternative below closes it).
- **Considered (superseded, not carried into an ADR; closed 2026-11-24, Phase 6):**
  - **Import as "verified".** Advantage: no extra step for existing users. Disadvantage: the password of a squatted email works at once; we would state an ownership we never checked.
  - **Import without password hashes** (every existing user resets their password by email or uses Google). Advantage: closes pre-account hijacking completely, because no password survives the import. Disadvantage: every existing user is interrupted once.
- **Tradeoff (superseded, not carried into an ADR; closed 2026-11-24, Phase 6):** every existing user enters one email code at their first password login after the cutover.
- **Revisit when (superseded, not carried into an ADR; closed 2026-11-24, Phase 6):** check (c) shows the old password still works after a Google link; or the number of existing users makes the one-time code a support burden.

---

## P2-E12. Legacy registration keeps the 8-character rule while the rollback flag exists

**Affects:** P2-E7 (rollback flag), P2-E9, AC1. **Status:** Choice approved (2026-11-16). **SUPERSEDED on 2026-11-16 by P2-E13:** there are no real users, so no existing account needs to survive the switch (architect, 2026-11-16; replaced by P2-E13); the legacy registration path is removed with the rollback flag.

- **Choice:** on the legacy path (rollback flag set to custom), `POST /api/auth/register` keeps its current rule: a password of at least 8 characters (P2-S5). It is not raised to the WorkOS policy.
- **Why:**
  - The WorkOS staging policy (as set by the architect on 2026-11-16) is at least 10 characters, complexity 3. It applies on WorkOS's hosted pages, which show their own messages, so the WorkOS path needs no policy text of ours.
  - The legacy path lives for one release only, and 2e-1 showed that passwords below the WorkOS policy still log in after import (P2-E7 a), so a legacy registration made during a rollback is not lost at the next import.
  - Copying WorkOS's "complexity 3" rule into our code would duplicate a rule we do not own.
- **Considered (superseded, not carried into an ADR; closed 2026-11-24, Phase 6):**
  - **Disable registration on the legacy path.** Advantage: no new weaker passwords, and no users created only in our database. Disadvantage: nobody can sign up during a rollback.
  - **Raise the legacy rule to 10 characters.** Advantage: closer to the WorkOS policy. Disadvantage: still not the same rule (no complexity check); more code for one release.
- **Tradeoff (superseded, not carried into an ADR; closed 2026-11-24, Phase 6):** users registered during a rollback can have passwords weaker than the WorkOS policy, and they exist only in our database until the import runs again (the import is idempotent, P2-E7).
- **Revisit when (superseded, not carried into an ADR; closed 2026-11-24, Phase 6):** the rollback flag is used for longer than one release; or the WorkOS password policy is changed.

---

## P2-S10. Sub-phase 2e-2 implementation choices (L1-L4)
Approved by the Software Architect on 2026-11-16, before 2e-2 started (option analysis in `phase2e-plan.md` section 4.1). Choice is approved; **Considered, Tradeoff and Revisit when are DRAFT**.

- **L1. The app talks to WorkOS with plain `fetch`**
  - **Choice:** three calls without an SDK: build the authorize URL, exchange the code (`POST /user_management/authenticate`), build the logout URL. The WorkOS base URL is a setting, so tests point it at the fake WorkOS.
  - **Why:** no new dependency (P1 item 7A); the fake WorkOS stays a plain HTTP server; the opt-in staging test already calls the same endpoints.
  - **Considered:** the `@workos-inc/node` SDK (maintained helpers and types, but a dependency for three calls, and the fake would have to match the SDK's expectations).
  - **Tradeoff:** WorkOS API changes are ours to follow; nothing warns us at upgrade time except the opt-in test.
  - **Revisit when (DRAFT):** we use more WorkOS features (organizations, events, MFA management), or the opt-in test breaks on an API change.
  - **Confirmed (2026-11-24, Phase 6):** Considered and Tradeoff explained back by the architect (ADR 0004); Revisit when stays DRAFT.
- **L2. Two static login pages while the rollback flag exists**
  - **Choice:** the server serves `login.html` (two buttons) in `workos` mode and `login-legacy.html` (the current form) in `custom` mode, at the same `/login.html` address.
  - **Why:** no new endpoint (no contract change); the legacy page is deleted together with the flag.
  - **Considered (superseded, not carried into an ADR; closed 2026-11-24, Phase 6):** one page that asks the server which mode is on (one page, but a new endpoint and a contract change).
  - **Tradeoff (superseded, not carried into an ADR; closed 2026-11-24, Phase 6):** two pages to keep in step for one release.
  - **Revisit when (superseded, not carried into an ADR; closed 2026-11-24, Phase 6):** the rollback flag is removed (then the legacy page goes).
- **L3. Mapping a WorkOS user to our `users` row on the callback**
  - **Choice:** (1) by `workos_user_id`; (2) if there is none, by email **only when WorkOS reports `email_verified: true`**, and the WorkOS id is then stored on that row; (3) otherwise a new row is created. **Architect's addition:** the fake WorkOS and the tests cover `email_verified: false`: no match by email, a new user row is created.
  - **Consequence found while implementing (needs the architect's confirmation):** `users.email` is unique, so step (3) cannot create a second row with an email that already exists. For `email_verified: false` **and** an email that already belongs to another row, the callback creates no session and sends the browser to `/login.html?error=account_conflict`. In practice this needs an unverified WorkOS user whose email already exists in our table, which WorkOS normally prevents (an imported unverified user must confirm a code before login, P2-E7 a).
  - **Why:** an existing user keeps their documents even if their import failed; an account is never attached by an email nobody proved.
  - **Considered (superseded, not carried into an ADR; closed 2026-11-24, Phase 6):** by `workos_user_id` only (an unimported legacy user would get a second, empty account).
  - **Tradeoff (superseded, not carried into an ADR; closed 2026-11-24, Phase 6):** a user whose email is unverified at WorkOS and already in our table cannot log in until WorkOS has verified the email.
  - **Revisit when (superseded, not carried into an ADR; closed 2026-11-24, Phase 6):** the import (2e-3) has stored every `workos_user_id` (then step 2 is only a safety net), or users change their email at WorkOS.
- **L4. `PUBLIC_ORIGIN` setting for the addresses WorkOS sends the browser back to**
  - **Choice:** the callback and sign-out addresses are built from a `PUBLIC_ORIGIN` setting (default `http://localhost:${HTTP_PORT}`), not from the request's `Host` header.
  - **Why:** a forged `Host` header cannot change where WorkOS sends the one-time code.
  - **Considered (DRAFT):** the request's `Host` header (no setting, but attacker-controlled input decides the redirect target).
  - **Tradeoff (DRAFT):** one more setting to get right per deployment; a wrong value breaks login (WorkOS refuses an unregistered address).
  - **Revisit when (DRAFT):** the app is served from more than one public address.
- **Phase 6 (2026-11-24):** not in an ADR; kept as recorded, unconfirmed (the DRAFT markers stay). Applies to L1 Revisit when and L4.

---

## P2-S11. Sub-phase 2e-2 implementation findings (1-6) and test-stack DNS fix

**Phase 6 (2026-11-24):** closed as not carried into an ADR; the DRAFT fields below are not confirmed.
Approved by the Software Architect on 2026-11-16, after the architect's manual check against the WorkOS staging environment passed (email and password sign-in, Google sign-in, logout asks for credentials again, return to the document after sign-in). Choice is approved; **Considered, Tradeoff and Revisit when are DRAFT**.

1. **Return path through WorkOS.** `GET /api/auth/login` accepts `?next=` (a same-origin path, checked again on the server); the callback returns there instead of always to `/`. Keeps the Phase 2a behaviour of the login page. Considered: always `/index.html` (simpler, but a user opening a document link lands on the list). Revisit when: other return targets are needed.
2. **The callback checks the database before calling WorkOS** (`SELECT 1`). A database outage gives 503 (C13, P2-D2b order) instead of "unavailable" after a 3 s wait, and no one-time code is spent on a login that cannot create a session. Found in the full run: with Postgres down, the app's connection attempts held up the WorkOS call until it timed out. Tradeoff: one extra query per login (about 1 ms). Revisit when: login rate makes the extra query visible.
3. **WorkOS call timeout 3 s**, below nginx's 5 s `proxy_read_timeout`, so a hung or unreachable WorkOS gives the login page with "unavailable", not an nginx 504 with a retry on the other replica. Tradeoff: a WorkOS answer slower than 3 s counts as a failure. Revisit when: the WorkOS-call histogram shows normal answers near 3 s.
4. **Callback error reasons** `cancelled`, `invalid_state`, `invalid_code`, `unavailable`, `account_conflict`, `unsupported_email`, shown as text by `login.html`; an unknown `provider` gets 400; ASCII-only emails (P2-S5 A3) apply to WorkOS users too. **Architect's addition:** the `account_conflict` message tells the user how to sign in to the account (Google with that address, or email and password plus the WorkOS confirmation code). Revisit when: emails beyond ASCII are needed.
5. **L3 consequence confirmed:** an unverified WorkOS email that already belongs to another account gets no account and no session (`account_conflict`), because `users.email` is unique.
6. **Metrics:** `auth_logins_total` has a `provider` label; `auth_login_duration_seconds` leaves out the time spent waiting for WorkOS (NFR1 as redefined in P2-E2); new `workos_request_duration_seconds{call, outcome}`. The Grafana dashboard is unchanged and still works. Revisit when: the dashboard gets a WorkOS panel.
- **Test-stack DNS fix (architect's instruction):** the test Compose file (`tests/compose.test.yml`, renamed from `tests/compose.workos-fake.yml`) gives the Prometheus container an explicit DNS search domain. On this machine the host resolver hands containers `search .`, with which the `wget` inside the Prometheus image cannot resolve any name (the `/metrics/prometheus` test failed). Only test stacks are changed; Prometheus itself was never affected. Considered: changing the test to query through Prometheus's API (no Compose change, but a different check than C10's). Revisit when: the Prometheus image or the host resolver changes.

---

## P2-E13. No user migration: back up, wipe the data, WorkOS is the only login

**Affects:** FR1, FR2, AC1, AC4, AC8, P2-E7, P2-E11, P2-E12, P2-E9 (C11), P2-E10, 2e-3. **Status:** Choice approved by the Software Architect on 2026-11-16; the mechanism W1-W4 approved the same day (P2-S12).

- **Choice:**
  - **No import of existing users.** Instead: take a `pg_dump` backup, then **wipe the data** (`users`, `sessions`, `documents`), **keeping the schema and the migrations**.
  - **WorkOS becomes the only login:** the rollback flag (`AUTH_PROVIDER`), the legacy login path (`POST /api/auth/register`, `POST /api/auth/login`), `login-legacy.html`, scrypt and `users.password_hash`, and the legacy tests are removed.
  - **Kept for now:** `scripts/workos-hash.js` (until the architect says otherwise).
  - **AC1 checks (P2-E10) after 2e-3:** check (1) "salted hashes on the legacy path" is **removed** with the legacy path; check (2) "no password material for users created through WorkOS" stays; check (3) runs now instead of one release later: **`users` has no `password_hash` column**, so no user row can hold a hash.
  - **Documents that reference users:** `documents.owner_id` is `NOT NULL REFERENCES users (id)` with no `ON DELETE` action, so Postgres refuses to delete a user who still owns documents; `sessions.user_id` is `ON DELETE CASCADE`. The wipe therefore removes **documents, sessions and users together in one transaction**: no document can be left without its owner, and every document is deleted with the users (they are covered by the backup).
- **Why:**
  - There are no real users (architect, 2026-11-16), so P2-E7's import, P2-E11's import mode, P2-E12's legacy rule and open check (c) protect nothing.
  - One login path instead of two: less code, no rollback path to keep secure, and AC1 check (3) can run at once.
  - The backup first keeps the data recoverable if the assumption "no real users" turns out wrong.
- **Considered:**
  - **Import as planned (P2-E7).** Advantage: users and documents survive. Disadvantage: import script, hash conversion, rollback flag and two login paths for one release, all for users who do not exist.
  - **Keep the data, remove only the legacy login.** Advantage: nothing deleted. Disadvantage: legacy rows without a WorkOS id stay attached only by verified email (L3 step 2), and their password hashes would have to be cleared anyway.
- **Tradeoff:** all current accounts and documents are gone from the running system (only in the backup); there is no rollback to the custom login; deploying from the README now needs a WorkOS environment (P1-NFR5's "clean machine" includes a WorkOS account).
- **Revisit when:** real users exist before a future identity change (then a migration like P2-E7 is needed again); or WorkOS must be replaced (there is no fallback login).
- **Confirmed (2026-11-24, Phase 6):** Considered, Tradeoff and Revisit when explained back by the architect (ADR 0004).

---

## P2-S12. Sub-phase 2e-3 implementation choices (W1-W4)

**Phase 6 (2026-11-24):** closed as not carried into an ADR; the DRAFT fields below are not confirmed.
Approved by the Software Architect on 2026-11-16 (option analysis in `phase2e-plan.md` section 5.1). Choice is approved; **Considered, Tradeoff and Revisit when are DRAFT**.

- **W1. Backup and wipe by a one-shot script.** `scripts/wipe-data.sh --yes`, run by hand in the `backup` service (`docker compose run --rm --no-deps backup sh /scripts/wipe-data.sh --yes`): `pg_dump` to `BACKUP_DIR/manual/collabdocs-pre-wipe-<UTC time>.dump` (session rows excluded, P2-S9 V4; the folder is never pruned), `pg_restore --list` check, then one transaction `TRUNCATE documents, sessions, users`. Without `--yes`, or if the dump fails or is unreadable, nothing is wiped. Considered: the wipe inside migration 004 (automatic, but any upgrading instance loses its data and the backup depends on memory). Tradeoff: one manual step. Revisit when: a second instance with real data exists.
- **W2. Migration 004.** Drops `users.password_hash`, sets `users.workos_user_id NOT NULL`, and first refuses (clear error, no change) while any user has no WorkOS id, so "wipe, then upgrade" is enforced. L3 is simplified: by WorkOS id, else a new row; an email already in use gives `account_conflict` (step 2, attach by verified email, is removed). Considered: drop the column only and keep L3 (dead code once every row has a WorkOS id). Tradeoff: a user whose WorkOS account is deleted and re-created with the same email cannot reach the old account without a manual database change. Revisit when: accounts must survive a WorkOS account change.
- **W3. README deploy test with the fake WorkOS.** The test plays the README's "edit `.env`" step with fake WorkOS values and adds the test Compose file. Considered: a real WorkOS staging environment in the test (secrets, breaks the clean-checkout rule). Tradeoff: the deploy test never touches the real WorkOS (covered by the opt-in `npm run test:workos`). Revisit when: CI with stored WorkOS secrets exists.
- **W4. Opt-in staging test kept.** The hash-import check is marked historical; it stays with `scripts/workos-hash.js` until the architect removes both. Revisit when: the architect decides on `workos-hash.js`.

---

## P2-S13. Sub-phase 2e-4 verification and documentation choices (F1-F4)

**Phase 6 (2026-11-24):** closed as not carried into an ADR; the DRAFT fields below are not confirmed.
Approved by the Software Architect on 2026-11-16 (option analysis in `phase2e-plan.md` section 6.1). Choice is approved; **Considered, Tradeoff and Revisit when are DRAFT**.

- **F1. P2-D5's table:** the P2-E5 rows are the "Chosen" rows (99.75% soft, 99.65% strict); the 2a-2d rows stay as "Before 2e (not chosen any more)", so the cost of moving login out of the process is visible. The AC9 test reads the new rows. Considered: only the new rows. Revisit when: P2-D5 is restructured or the market changes.
- **F2. As-built diagram:** WorkOS and Google as an external identity layer, `wipe-data.sh` as a one-off operation; test-only parts not shown. Considered: without `wipe-data.sh`. Revisit when: the next phase changes a component or a connection.
- **F3. Runbook for the P2-E8 open risk:** README "Removing a user" (delete in WorkOS, then documented SQL). Considered: a `remove-user.sh` script with a test. Tradeoff: manual and untested SQL. Revisit when: users are removed more than rarely.
- **F4. One commit** "Phase 2e: WorkOS identity" (when the architect says so). Considered: one commit per sub-phase (files changed in all of them). Tradeoff: the sub-phases are not separate in git history; this file and `phase2e-plan.md` record them.

---

## Phase 2 summary table

| # | Decision | Chosen | Main driver | Accepted gap |
|---|---|---|---|---|
| P2-D1 | Market | B2C | NFR5 met on one host; self-serve shape | No SSO or compliance; low ARPU |
| P2-D2 | Auth (**superseded 2026-11-16** by P2-E1, P2-E13; session form kept) | Custom, opaque PG session, scrypt | NFR1 (≈ 50-85 ms), cost, offline tests, no SLA factor | Security is ours; no MFA or SSO |
| P2-D2b | Auth rules | 401 / 404 / generic login 401 / 409 duplicate; SameSite + JSON; rate limit; 401-503-401 order | AC2, AC4, AC7 | No TLS (known gap); email enumeration on signup |
| P2-S5 | 2a details | Rate limit per address; JSON-only writes; ASCII emails; 7-day sessions; exact paths; JSON errors | P2-D2b, security review | Shared-address users share a budget; no non-ASCII emails; expired sessions linger until the user's next login |
| P2-D3 | Real-time | Socket.IO websocket-only, Redis pub/sub (soft) | NFR2, NFR4, AC3, AC6 | Library lock-in; cross-replica updates lost while Redis is down |
| P2-D3b | Conflict and cadence (**superseded 2026-12-01** by P2-F1; the cadence and `saved` are kept) | Live apply on matching base; first save wins; R1-R6; deltas every 100 ms; 1 s persistence | NFR2 (≈ 110-200 ms), P1 write sizing, P1-FR3 | No merge; spurious 409s on near-simultaneous edits |
| P2-F1 | Concurrent editing, Yjs CRDT (2f, **approved 2026-12-01** with the part c limits, the port and part b2; Considered/Tradeoff/Revisit DRAFT) | Merged Yjs state saved debounced, `content` as projection, `PUT` kept with 409, `version` a persist counter; vendored CodeMirror 6 binding; rights as today (C1); revisions as text snapshots, restore as a transaction | FR3, NFR2, NFR4, P1-FR3 | 1 s window of unsaved updates; vendored bundle (rule 3 exception); revocation window as today |
| P2-F2 | Test-freeze exception for 2f (**E2 approved 2026-12-01**; floors confirmation pending; Considered/Tradeoff/Revisit DRAFT) | One new guard and one baseline B replace the Phase 1-2 and Phase 4 guards; Phase 6 guard re-scoped to `ca42573..2d8e5d7`; docs-move path fixes; retired and replaced tests listed; p95 < 500 ms kept | P5-D6 precedent, NFR2, P1-FR3 | Modified files protected by review during 2f; 55 tests retired and replaced |
| P2-F3 | Persist-tick stagger and `ydoc` compaction by generation (approved 2026-12-01; Tradeoff/Revisit DRAFT) | Stagger; compaction over 256 KB at idle by a compare-and-set on `(version, generation)`; O1 cluster check, skipped when Redis is down; 1 MiB freeze backstop; floors 286/109/19/4/49 | NFR2, P2-F1 D1, S3 measurements | Unsent offline edits are merged by hand; an always-occupied document freezes at 1 MiB |
| P2-D3c | Channel auth | Cookie + Origin + ownership on join; disconnect on logout; 60 s session sweep | AC3, AC4, AC6 | Same-origin browser clients only; dead sessions may receive edits up to 60 s |
| P2-S7 | 2b details | Late replay after hung Redis accepted; sweep; dirty tab diverges; 1/s resync; draft liveness; PING watchdog | P2-D3, P2-D3c, review | Late edits after Redis recovers (harmless by R1); no live view while both tabs type |
| P2-D4 | Monitoring | Prometheus + Alertmanager + Grafana; JSON `/metrics` kept | NFR3 (≈ 2.5 min, visible not delivered), offline tests | No stack traces; monitoring dies with the host; no notification channel |
| P2-S8 | 2c details | "About 1%"; route templates; read-only Grafana on 127.0.0.1; ReplicaDown without wait; fan-out warning; probes not counted | P2-D4, C10, AC7 | Exactly 1.000% may not alert; nobody is notified; short restarts can alert |
| P2-D5 | SLA (updated for 2e) | 99.75% (soft) / 99.65% (strict) vs 99.5%, WorkOS included | NFR5, AC9 | Misses B2B and B2G; model, not measurement |
| P2-S9 | 2d verification | As-built diagram; NFR1 logins alone (p95 58 ms); deploy 44 s one-off; SLA test parses this file; sessions not backed up | NFR1, AC9, P1-NFR5, P2-S6 | No login-under-write-load figure; deploy time not guarded by a test; a restore logs everyone out |
| P2-E1 | Identity (2e, planned) | WorkOS AuthKit for identity (email/password + Google); our opaque sessions stay | Google sign-in, managed password security, immediate logout revocation (FR1, AC1) | Vendor on the login path; user records at WorkOS; two session layers |
| P2-E2 | NFR1 redefined (2e) | p95 < 200 ms of our callback time, WorkOS call excluded | Testable from a clean checkout; scrypt cost gone | NFR1 no longer what the user feels |
| P2-E3 | 2e tests | Fake WorkOS for AC tests; opt-in real-staging test; Google manual | Clean-checkout rule | Fake can drift; Google never tested automatically |
| P2-E4 | HTTPS (2e) | Go-live requirement; not built in 2e | Session token and login code in plain text otherwise | Plain HTTP stays on localhost until go-live |
| P2-E5 | SLA with WorkOS (2e, planned) | 99.75% (soft) / 99.65% (strict) vs 99.5% | NFR5 | 21.9 h modelled downtime; B2B further away |
| P2-E6 | Google credentials (2e) | WorkOS shared staging credentials now; own Google client before go-live | No Google setup needed to build 2e | WorkOS branding on Google's screen during 2e |
| P2-E7 | User migration (2e) (**superseded by P2-E13**) | Import with converted scrypt hashes; our `users.id` stays the key; rollback flag for one release; staging checks for import and Google linking | Users keep passwords and documents; nobody logged out | Two login paths for one release; linking result still unknown |
| P2-E8 | WorkOS logout (2e) | Our logout also ends the WorkOS session; WorkOS-side events deferred | Webhook needs public HTTPS (P2-E4) | **Open risk:** up to 7 days of access after a WorkOS-side deletion or revocation |
| P2-E9 | Contracts (2e) | C11-C14: hosted login redirect, callback, logout returns `logoutUrl`; migration 003 | Hosted login replaces our password endpoints | Login is browser-only |
| P2-E10 | 2e plan | Target diagram; sub-phases 2e-1 to 2e-4; test plan; AC1 keeps the hash check for the legacy path, adds no-password-for-WorkOS-users and a removal-step check | Unknowns first; no stored hash left unchecked | Four gates; the removal-step test waits for that step |
| P2-E11 | Import mode (2e) (**superseded by P2-E13**) | Existing users imported as "email not verified" | We never verified emails; blocks password use of a squatted email until the owner signs in with Google | One email code per existing user; open check (c): does the old password survive a Google link? |
| P2-E12 | Legacy password rule (2e) (**superseded by P2-E13**) | 8 characters kept on the legacy path while the rollback flag exists | One release only; WorkOS policy lives on its hosted pages | Rollback-time users may have weaker passwords |
| P2-S10 | 2e-2 choices | L1 plain fetch; L2 two login pages by flag; L3 map by WorkOS id, then verified email only; L4 PUBLIC_ORIGIN | No new dependency; no contract change; no takeover by unverified email; Host header cannot redirect the code | WorkOS API changes are ours to follow; an unverified email that already exists cannot log in |
| P2-S11 | 2e-2 findings | Return path kept; database checked before WorkOS; 3 s WorkOS timeout; error reasons; L3 conflict; metrics; test-stack DNS fix | C13 503 order; no nginx 504; NFR1 excludes WorkOS | One extra query per login; slow WorkOS answers count as failures |
| P2-E13 | 2e-3 revised | No import; pg_dump backup, then wipe users, sessions, documents (schema kept); WorkOS the only login | No real users | Current data only in the backup; no rollback login; deploy needs a WorkOS environment |
| P2-S12 | 2e-3 choices | Wipe by one-shot script after a checked dump; migration 004 drops `password_hash`, WorkOS id required, guard; deploy test with fake WorkOS; staging test kept | Never wipe without a backup; no hash can remain; clean-checkout rule | One manual step; a re-created WorkOS account cannot reach its old row |
| P2-S13 | 2e-4 choices | SLA chosen rows with WorkOS; as-built diagram with external identity; README runbook for WorkOS-side removals; one commit | AC9, HowToWork diagram rule, P2-E8 risk | Manual runbook; one commit for four sub-phases |

---

# Phase 3: Abstraction layer (interfaces over off-the-shelf libraries, cross-cutting middleware)

**Status: Phase 3 implemented and verified (3a-3e, 2026-11-17).** Commits: 3a `b9f0f7f`, 3b `6c55864`, 3c `d6794c8`, 3d `b739d17`, 3e (this commit). Plan and option analysis: `phase3-plan.md` (three independent perspectives: performance/resilience, testability/maintainability, minimalism); section 6 there holds the approvals and notes collected during 3a-3d. Decisions P3-A, P3-B, P3-C and P3-D1 to P3-D6 are final (explained back and confirmed on 2026-11-17); each now ends with an **As built** note recording how implementation refined it, for the architect's final look. The sub-phase choices approved in chat are recorded as **P3-S1 to P3-S4**; every field was explained back and confirmed by the architect on 2026-11-17. **No DRAFT field is left in Phase 3.** The cumulative diagram at the top of this file is the approved as-built Phase 3 state. Summary (input for Phase 4): `phase3-summary.md`; sub-phase history and verification: `phase3-handoff.md`.
- Fields marked **DRAFT** are not final until the architect confirms they can explain them.

## Context

### Requirements referenced
**In this section FRn/NFRn mean Phase 3.** Phase 2 ids carry the prefix **P2-**, Phase 1 ids **P1-**.

| Id | Requirement |
|---|---|
| FR1 | Route handlers do not import off-the-shelf libraries directly. All access goes through our abstractions. |
| FR2 | Cross-cutting concerns (request correlation, structured logging, error mapping) are handled once in a middleware pipeline. |
| FR3 | External API behavior is unchanged. All Phase 1 and Phase 2 tests still pass. |
| NFR1 | Test isolation: unit tests run with no real infrastructure (no DB, no network, no real-time server). |
| NFR2 | Suite speed: the test suite is faster than at the end of Phase 2 (measured on the unit suite, P3-A). |
| NFR3 | One-file swap: switching the technology of an abstracted component touches only the file implementing that abstraction. |

| AC | Acceptance criterion |
|---|---|
| AC1 | No off-the-shelf library (database driver, real-time, auth, monitoring) is imported directly by any route handler. |
| AC2 | Cross-cutting concerns (request ID, structured logging, error mapping) are visible in the request lifecycle and not duplicated across handlers. |
| AC3 | New unit tests run without external infrastructure: at least the in-memory implementations and the middleware behavior. |
| AC4 | All Phase 1 and Phase 2 tests still pass without changes (zero observable behavior change). |
| AC5 | Swapping the technology of one abstracted component touches only its implementation file (the library import appears in one place). |

Quality-attribute ranking: **Performance > Resilience > Scalability > Consistency > Maintainability.**

Constraints (do not yet):
- no domain layer; handlers may still hold rules such as "only the owner can edit" (Phase 4);
- no use cases, DTOs or input validators (Phase 5);
- repositories are pure CRUD; permission checks and validation stay in the handlers (Phases 4 and 5);
- no architectural patterns such as CQRS or Event Sourcing (Phase 6).

Decision-file note: the worksheet asks for `phase3-decisions.md` with a "Decisions Made" digest. Per the working agreement, the single decision log is this file, in the 5-field format.

### Contract changes this phase makes (the only one)
- **C15:** every HTTP response carries an `X-Request-Id` header (additive; P3-C), including static files, redirects, Express's default 404 and the error mapper's answers. An inbound `X-Request-Id` matching `^[A-Za-z0-9._-]{1,128}$` is echoed back (P3-S1). No route, status code, body, cookie, redirect, socket message or metric name changes; the 3a-3d reviews and the full suite found none.

### Approved plan: target diagram (planned, not as-built)

Kept for the record; the as-built state is the cumulative diagram at the top of this file. Approved by the Software Architect on 2026-11-17. Inside the app box, one subgraph per layer folder (P3-D6); teal = new in Phase 3; dotted arrows = an interface and its production adapter (P3-D2). Not shown: in-memory implementations and contract tests (`tests/`), `scripts/init-schema.js`, `wipe-data.sh`, `BACKUP_DIR`.

```mermaid
flowchart TB
  user([User])
  operator([Operator])

  subgraph PRES["Presentation layer: browser"]
    login["login.html"]
    idx["index.html<br/>own documents list"]
    doc["doc.html<br/>editor, autosave, R1-R6"]
  end

  subgraph EXT["External identity (SaaS, HTTPS)"]
    workos["WorkOS AuthKit"]
    google["Google OAuth"]
  end

  subgraph EDGE["Edge layer"]
    nginx["nginx 1.27<br/>proxy, failover, WebSocket,<br/>auth rate limit"]
  end

  subgraph APP["Application: app1 + app2 (same image, Node 22, stateless)"]
    root["server.js: composition root<br/>config once, builds adapters,<br/>createApp(deps), start/stop order"]
    subgraph WEB["Web layer: src/app.js, src/http, src/realtime (no library imports)"]
      mw["Middleware pipeline<br/>1 request ID, X-Request-Id header<br/>2 access log + timing + metrics<br/>3 static  4 session check, JSON-only<br/>5 routes  6 error mapper"]
      routes["Route handlers<br/>/api/docs, /api/auth/*, /healthz, /metrics<br/>throw typed errors; ownership rule here"]
      rth["Real-time handlers<br/>handshake, join, edit, sweep"]
    end
    subgraph PORTS["Abstraction layer: src/ports (our interfaces)"]
      repo["Document / Session / User<br/>Repository (generic conditions)"]
      gw["RealtimeGateway"]
      idp["IdentityProvider"]
    end
    subgraph ADP["Adapters: src/adapters (the only library imports)"]
      pga["postgres.js<br/>pg Pool"]
      sio["socketio.js<br/>Socket.IO"]
      rfo["redis-fanout.js<br/>redis + redis-adapter"]
      wos["workos.js<br/>fetch, 3 s timeout"]
      pma["prometheus.js<br/>prom-client (module, no seam)"]
    end
  end

  subgraph DATA["Data layer"]
    pg[("PostgreSQL 16<br/>documents, users, sessions")]
    redis[("Redis 7<br/>pub/sub, soft dependency")]
  end

  subgraph OPS["Operations"]
    schema["schema migrations 001-004"]
    backup["backup, hourly pg_dump"]
    prom["Prometheus"]
    am["Alertmanager"]
    graf["Grafana"]
  end

  user --> PRES
  user -- "HTTPS sign-in" --> workos
  workos --> google
  login -- "HTTP" --> nginx
  idx -- "HTTP + cookie" --> nginx
  doc -- "HTTP + WebSocket + cookie" --> nginx
  nginx -- "HTTP" --> mw
  nginx -- "WebSocket" --> sio
  root -- "createApp(deps)" --> mw
  mw --> routes
  mw -- "metrics" --> pma
  sio -- "events" --> rth
  routes --> repo
  routes -- "saved, disconnect" --> gw
  routes --> idp
  rth --> repo
  repo -. "implemented by" .-> pga
  gw -. "implemented by" .-> sio
  idp -. "implemented by" .-> wos
  sio -- "Socket.IO adapter" --> rfo
  pga -- "SQL" --> pg
  rfo -- "pub/sub" --> redis
  wos -- "HTTPS API" --> workos
  schema -- "DDL" --> pg
  backup -- "pg_dump" --> pg
  prom -- "scrape /metrics/prometheus<br/>internal network, each replica" --> mw
  prom --> am
  graf -- "PromQL" --> prom
  operator --> graf

  classDef p0 fill:#e8f0fe,stroke:#4a6fa5,color:#000
  classDef p1 fill:#e6f4ea,stroke:#3b7d4f,color:#000
  classDef p2 fill:#fde8d7,stroke:#c0612b,color:#000
  classDef p2e fill:#efe4fb,stroke:#6b3fa0,color:#000
  classDef p3 fill:#d9f2ef,stroke:#00796b,stroke-width:2px,color:#000
  class idx,doc p0
  class nginx,pg,schema,backup p1
  class login,redis,prom,am,graf,operator p2
  class workos,google p2e
  class root,mw,routes,rth,repo,gw,idp,pga,sio,rfo,wos,pma p3
```

## P3-A. Suite speed (NFR2): split the suite

**Affects:** NFR1, NFR2, AC3, AC4. **Status:** Choice approved by the Software Architect on 2026-11-17; Tradeoff and Revisit when explained back and confirmed the same day.

- **Choice:**
  - Add `npm run test:unit`: no infrastructure, runs in seconds. It sits next to the existing Docker tests.
  - NFR2 is measured on the unit suite, for daily development. The full `npm test` is not expected to get faster.
  - The existing tests stay unchanged (AC4); only the way they are run is organized.
- **Why:**
  - NFR1 and NFR2 cannot be met by the existing tests: they are black-box tests against Docker stacks and must not change (AC4).
  - Most of the full run's ≈ 15 min is Docker startup and the monitoring test waiting for `HighErrorRate` (P2-D4). No refactor removes that.
- **Considered (confirmed by the architect, 2026-11-17):**
  - **Split, with the unit suite as the NFR2 measure (chosen).** Advantages: meets NFR1 and NFR2 without touching prior tests. Disadvantages: two suites to run and maintain.
  - **Make the full suite faster** (parallel stacks, shorter alert wait). Advantage: one command stays fast. Disadvantages: touches the existing tests or the alert rule (AC4, P2-D4).
  - **Unit tests only, Docker tests on demand.** Advantage: fastest daily loop. Disadvantage: the ACs are no longer proven on every full run.
- **Tradeoff (confirmed by the architect, 2026-11-17):**
  - The full `npm test` stays about 15 min and even gets slightly longer (the new unit tests). Only `test:unit` is fast; it helps daily development, not the full run before a commit.
  - **A passing unit run proves nothing about the real infrastructure** (SQL, Socket.IO/Redis, nginx, WorkOS wiring): the unit tests run on in-memory implementations. An adapter bug, or an in-memory implementation that behaves differently from the real one, is found only by the slow suite (the contract tests reduce this, they do not remove it). Only the full `npm test` proves the acceptance criteria.
  - A second script to maintain, and someone could run only the unit tests and skip the stack tests.
- **Revisit when (confirmed by the architect, 2026-11-17):**
  - Bugs keep passing `test:unit` and failing only in the Docker tests (or reach production), because a real adapter behaves differently from its in-memory implementation. The unit suite then gives false confidence and the contract tests are not enough.
  - Running only `test:unit` before a commit becomes a habit and the Docker tests get skipped, so the split weakens the quality gate instead of helping.
  - The full run (≈ 15 min, a little more with the new tests) becomes a real bottleneck for development or CI, for example past about 20 min, so splitting is not enough and the Docker tests need to run in parallel (separate CI runners) or be shortened.
- **Revisit note (2026-11-19, Phase 4b; architect's decision):** the third trigger ("past about 20 min") fired: the full `DEPLOY_SOURCE=worktree npm test` at the end of sub-phase 4b took **about 1207 s (20.1 min)**, all groups passing.

  | Group | Tests (floor) | Time | End of 4a |
  |---|---|---|---|
  | unit | 126 (77) | 0.7 s | 0.6 s |
  | docs | 2 (2) | 0.1 s | 0.1 s |
  | test stack up | - | about 14 s | about 14 s |
  | api | 89 (89) | 11.8 s | 11.8 s |
  | load | 3 (3) | 349.0 s | 349.0 s |
  | stack | 33 (30) | 825.6 s | 801.4 s |
  | teardown | - | about 6 s | about 6 s |
  | **total** | | **about 1207 s** | about 1180 s |

  Load and stack are 97% of the time; the three new 4b stack tests add about 36 s. **Decision: option (a), keep `npm test` as it is for Phase 4** (options considered: (a) keep; (b) a quick `npm test` beside the full one, which changes the guarded `package.json` scripts; (c) the load group once per phase, which saves about 6 min per run but 4c's p95 check needs those runs). Inside a sub-phase only the touched groups run (`phase4-plan.md` section 8.0), so the full run happens only at the end of 4c, 4d and 4e. **New concrete trigger:** revisit at the start of Phase 5, or when the full run passes **about 25 minutes**, whichever comes first.
- **As built (3a-3e):**
  - `npm run test:unit` = `node --test "tests/unit/*.test.js"`; the shared contract files run inside it (`tests/unit/contracts.test.js`), so no separate `tests/contract` glob is needed. `npm test` (`tests/run.js`) runs it first, prints its time, and stops before any stack starts if it fails or takes more than 30 s.
  - **NFR2 measured (3e):** 77 unit tests; 10 runs of `npm run test:unit`, wall clock including npm start-up: median 569 ms, maximum 614 ms (536-614 ms). End of Phase 2: the only automated check of the app was the full `npm test`, about 15 min. The full `DEPLOY_SOURCE=worktree npm test` in 3e took **1194 s (19.9 min)**, against about 15 min at the end of Phase 2: it grew, as this decision's Tradeoff expected (the time per group was not measured; the new Docker work is the two contract runs, each starting a container in the test stack; run-to-run variation of the monitoring test's alert wait is also large: `HighErrorRate` fired after 76-97 s across the Phase 2 and 3 runs), and it is now **at this decision's revisit threshold ("past about 20 min")**. **Architect's decision (2026-11-17): a note only, no action now;** at the next full run (start of Phase 4) measure the time per group, so the trigger rests on data.
  - **AC4 guard** (`tests/unit/prior-tests-unchanged.test.js`): compares the Phase 1 and Phase 2 tests and helpers with `296990d`. Changed in 3b (P3-S2): it checks only the prior files (`git diff --no-renames --diff-filter=DMRT`), so new Phase 3 tests may live in the guarded folders. **Limits:** it needs git and the history that contains `296990d` (a tarball or a shallow clone fails with a clear message, never a silent pass); it compares tracked files only and does not check added files; it does not guard the runner (`tests/run.js`, the `package.json` scripts), so a runner change that skips or alters a prior group is caught only by review (P3-S2 Tradeoff); the existing clean-checkout test runs `test:docs` and `test:api` in the clone, not `test:unit` (that test is a prior test and cannot change).

## P3-B. Repository writes and reads with a generic condition (PUT atomicity vs pure CRUD)

**Affects:** FR1, FR3, AC4, constraint "repositories are pure CRUD", P2-D2b, P2-D3b, P2-D3c, C1-C14. **Status:** Choice and its four details approved by the Software Architect on 2026-11-17; Tradeoff and Revisit when explained back and confirmed the same day.

- **Choice:**
  - Repository methods take a **generic condition built by the handler**, for example `{ id, ownerId, version }`. The repository does not know what ownership means.
  - **The same kind of condition is used by `findOne`, `list`, `updateWhere` and `deleteWhere`,** not only by the update.
  - `updateWhere(condition, values)` performs **one atomic conditional write** and returns the updated row or "not updated". The PUT stays atomic, so version/409 and C1-C14 are unchanged.
  - **The handler passes the new version:** the condition has `version: v`, the new values have `version: v + 1`. The repository knows nothing about version conflicts; it sets `updatedAt` itself (storage bookkeeping).
  - **A condition may use only a fixed set of fields per repository, with equality only.** An unknown field is a programming error (it throws; it is never a 400).
  - **Socket `join` becomes two repository calls** (the session is still live, then `findOne({ id, ownerId })`) instead of one SQL JOIN of `documents` and `sessions`.
  - 404 vs 409 after a failed update is told apart by a second read, as today (failure path only). The in-memory implementation checks and writes with no `await` in between, so it is as atomic as the SQL statement.
- **Why:**
  - The worksheet constraint keeps permission checks out of the repository until Phases 4-5, so ownership must not move into it.
  - Moving the owner check into the handler as "read, then check" would add a round trip to GET and DELETE (Performance is ranked first) and leave a gap between the check and the delete. A condition evaluated inside the one storage call keeps every document operation a single atomic statement, as in Phase 2.
  - A pure CRUD repository cannot JOIN across tables; the extra round trip on `join` is never on the edit path (edits do not touch the database).
- **Considered (confirmed by the architect, 2026-11-17):**
  - **Generic condition on every read, update and delete (chosen).** Advantages: atomic, one round trip, repository stays rule-free. Disadvantage: handlers know storage field names.
  - **Ownership-aware repository methods** (`updateOwned(userId, ...)`). Advantage: simplest handlers. Disadvantage: puts a permission rule in the repository (breaks the constraint).
  - **Read, then check in the handler, then write by id.** Advantage: the plainest CRUD. Disadvantages: an extra round trip, a check-then-act gap, and the PUT's version check is no longer atomic.
- **Tradeoff (confirmed by the architect, 2026-11-17):**
  - **No single home for the ownership rule.** Each handler that touches a document builds its own `{ ownerId }` condition: list, GET, PUT, DELETE and socket `join` (5 places). It hurts when the rule changes (for example sharing in Phase 4), or when a handler forgets the condition and opens a permission hole.
  - **The repository does not hide the details.** Handlers must know which fields a condition may use and that the version appears twice (`version: v` in the condition, `v + 1` in the new values). After "not updated" the PUT handler cannot answer 409 directly: the update alone cannot tell "missing or someone else's" (404, C3) from "mine with a version mismatch" (409), so it does a second read, `findOne({ id, ownerId })`: nothing found means 404, otherwise 409 with the version it read. Mapping "not updated" straight to 409 would reveal that another user's document exists. A mistake in building a condition is a silent bug; it hurts when a new handler is added.
  - **One extra round trip on socket `join`** (two repository calls instead of one SQL JOIN). It hurts if joins become frequent, for example many reconnects after a replica restart. It is never on the edit path.
- **Revisit when (confirmed by the architect, 2026-11-17):**
  - Phase 4 moves the ownership rule into the domain layer (that one place then builds the condition).
  - Sharing (Phase 4): access is no longer "owner equals user", and an equality condition cannot express "the user is in the document's access list".
  - A condition needs more than equality (ranges, OR).
  - A storage technology without an **atomic conditional write (compare-and-set)** is considered: the PUT would lose its atomicity and the 409 mechanism would break.
  - Handlers start repeating the same condition-building code in many places.
- **As built (3b):**
  - Conditions are equality only on `id`, `ownerId`, `version`. An unknown field, an `undefined` value **or an empty condition** throws a programming error (it ends as 503 through the route wrapper, never 400; the empty-condition rule was approved in 3b, P3-S2).
  - The second read after "not updated" is in the PUT handler with the same owner condition: another user's document is 404 on GET, PUT (any version) and DELETE, never 409 (C3); checked by the 3b reviewer and unit tests with mutation checks.
  - **A second example of this decision's Tradeoff (version knowledge moves to the handlers):** because the handler passes `version: v + 1`, `PUT` with `version: 2147483647` would send 2147483648, which Postgres rejects even when no row matches (503 where Phase 2 answered 404 or 409). Approved fix (3b, P3-S2): at the limit the handler skips the write and only does the owner-conditioned read (null → 404, other version → 409, equal → 503 `integer out of range`, as in Phase 2).
  - Socket `join` is two calls (`findLive`, then `findOne({ id, ownerId })`), with the same acks as the old SQL join.
  - The contract cases run on the in-memory implementation and on real Postgres (23/23), including the conditional-write race, the version limit, upper-case UUIDs and the foreign keys.

## P3-C. Request ID and the access log line (sub-decision of D3)

**Affects:** FR2, AC2, AC4, C15. **Status:** Choice approved by the Software Architect on 2026-11-17 (option 3-ii); Considered, Tradeoff and Revisit when explained back and confirmed the same day. The rest of D3 (which concerns, middleware order, error types, deferred items) is not decided yet.

- **Choice:**
  - The request ID is **created once in middleware** (an inbound `X-Request-Id` is reused only if it matches a safe pattern; otherwise a new UUID).
  - It is **returned in the `X-Request-Id` response header (C15)** and **written on the other log lines of the request** (for example `storage error`, `WorkOS unreachable`).
  - **The access log line stays unchanged** (`ts, level, instance, method, path, status, durationMs`). It is not added to error bodies.
  - **No change to any prior test.**
- **Why:**
  - No worksheet sentence requires the request ID or the user on the access line: FR2 and AC2 require request correlation, structured logging and error mapping to be handled once and visible in the request lifecycle. "JSON to stdout with request ID, user, ..." describes one candidate in the worksheet's Decision 3.
  - `tests/api/observability.test.js` asserts the exact key set of every access line, and error bodies are compared with `deepEqual`. Adding a field there changes a prior test, which AC4 forbids. The ranking does not favor either option, so AC4 decides.
- **Considered (confirmed by the architect, 2026-11-17):**
  - **3-ii, access line unchanged (chosen).** Advantages: zero prior-test change; FR2/AC2 met (created once, in the header and on the request's other log lines); no new log contract. Disadvantage: weaker correlation than the worksheet's candidate.
  - **3-i, add `requestId` and `userId` to the access line and change one assertion.** Advantages: one line answers which request, which user, what status, how long; access and error lines join by ID. Disadvantages: changes a Phase 1 test (AC4); a new log-format contract; an internal user id on every line.
  - **3-iii, a second log line per request carrying the ID.** Rejected: doubles log volume; a workaround, not a design.
- **Tradeoff (confirmed by the architect, 2026-11-17):**
  - **Exact correlation during an incident.** The access line has no request ID, so it can be matched to the request's error lines only by `instance` + timestamp + path, which is weak when many requests hit the same path at about the same time.
  - **Knowing who made the request.** The user id is not in the log at all, so "what did this user do" cannot be answered from the logs.
- **Revisit when (confirmed by the architect, 2026-11-17):**
  - **Tooling:** the logs are collected into a search tool, where joining access and error lines by ID is cheap and pays off.
  - **Later-phase rules:** a later phase opens the log format for change anyway (for example audit or sharing), or needs to know who made each request, so changing the access-line test is part of a planned change and not a forbidden one.
  - **Operations:** a real incident where an access line could not be matched to its error, or the affected user could not be told. Then the tradeoff is no longer theoretical.
- **As built (3a):**
  - The request ID is created in `src/http/middleware/request-context.js` and set as `X-Request-Id` on every response. **An inbound ID is reused only if it matches `^[A-Za-z0-9._-]{1,128}$`** (approved in 3a, P3-S1); anything else, including a repeated header, gets a new UUID.
  - **The inbound request ID is not trustworthy:** nginx passes the client's `X-Request-Id` through, so any client can choose the ID that appears in our logs. The pattern prevents log injection; it does not prevent a client from faking or reusing a correlation ID. Nothing depends on the ID being trustworthy today.
  - The ID is on the request's other log lines (`storage error`, `unhandled error`, `WorkOS unreachable`, `WorkOS answered with an error`) through a logger bound to the request (`res.locals.log`); the access line keeps exactly its seven keys (unit test and the unchanged Phase 1 test).

## P3-D1. What to abstract

**Affects:** FR1, NFR1, NFR3, AC1, AC5. **Status:** Choice approved by the Software Architect on 2026-11-17 (option 1A); Considered, Tradeoff and Revisit when explained back and confirmed the same day. How each seam is shaped is P3-D2 (not decided yet).

- **Choice:**
  - **Seams (abstractions) for three dependencies:** storage (`pg`), real-time (Socket.IO), identity provider (the WorkOS API).
  - **Consolidated, no seam of their own:** `prom-client` moves into one metrics module, the only file that imports it; Redis (`redis`, `@socket.io/redis-adapter`) moves into its own file, used only by the real-time adapter.
  - **Not abstracted:** Express (the web layer itself; handlers are Express handlers by definition) and `scripts/init-schema.js` (a separate one-shot migration process, not the app; it keeps its own `pg` import, and AC5 is scoped to the app).
- **Why:** the count on `server.js` at `296990d` (the whole backend; "files" is 1 for every library, so places and lines decide):

| Dependency | Route handlers using it directly | Lines that change on a swap |
|---|---|---|
| `pg` | 9 (+ session check, 2 helpers, 3 socket places) | ≈ 58 |
| Socket.IO | 2 (PUT `saved`, logout disconnect) + the socket block | ≈ 85 |
| WorkOS API (plain `fetch`, no SDK) | 3 (login, callback, logout) | ≈ 60 |
| `prom-client` | 1 (`/metrics/prometheus`) | ≈ 75, most already in one block |
| Redis + its Socket.IO adapter | 0 | ≈ 62, already in one function |

  - The top three by handlers coupled get seams (the worksheet's "pick the 2-3 worst"). WorkOS has no library import; its seam is earned by coupling (3 handlers build WorkOS URLs and read WorkOS responses, so an identity-provider swap would touch 3 handlers, NFR3) and by testability (the callback can be unit-tested without the HTTP fake WorkOS, NFR1).
  - `prom-client` and Redis are already almost in one place: moving them gives one import site per library (AC5) without the cost of a seam.
- **Considered (confirmed by the architect, 2026-11-17):**
  - **1A, three seams and two consolidations (chosen).** Advantages: follows the count; one import site per library (AC1, AC5); auth handlers unit-testable (NFR1); identity swap touches one file (NFR3). Disadvantages: the WorkOS seam is argued from coupling, not an import; three adapters plus two moved modules to maintain.
  - **1B, two seams (`pg`, Socket.IO), WorkOS and metrics only moved.** Advantages: fewest files; literally meets AC1. Disadvantages: login, callback and logout still know WorkOS shapes (NFR3 not met for identity); callback tests still need the HTTP fake (NFR1 weaker).
  - **1C, all five abstracted, each with an in-memory implementation.** Advantage: uniform. Disadvantages: Redis has 0 handler call sites and `prom-client` already runs in-process, so the extra implementations buy nothing (over-engineering).
- **Tradeoff (confirmed by the architect, 2026-11-17):**
  - **Simplicity of reading.** We add three adapters, their interfaces, three in-memory implementations with their contract tests, and two moved modules. To understand a handler you jump from handler to interface to implementation.
  - **A truly provider-neutral identity seam.** The interface is shaped after the WorkOS redirect flow (login, callback, logout). A provider that works differently changes the interface itself, not only the adapter file, so "swap in one file" holds only for similar providers.
  - **Seams for metrics and Redis.** Metrics behavior can be tested only through the real `prom-client`, and Redis fan-out only in the Docker tests (no in-memory implementation). Replacing Redis changes only `redis-fanout.js`, because it builds the Socket.IO adapter and the Socket.IO adapter file just plugs in whatever it gets; replacing Socket.IO changes both files, because `redis-fanout.js` produces a Socket.IO-specific adapter.
  - **Abstraction of Express and `init-schema.js`.** Changing the web framework touches every handler. Changing the database touches the storage adapter and also `init-schema.js` (its own `pg` import) and the SQL migrations 001-004.
- **Revisit when (confirmed by the architect, 2026-11-17):**
  - **Identity provider:** a second provider is planned, or one that works differently (SAML, tokens without a redirect), because the interface itself would change.
  - **Metrics:** metric behavior in handlers must be tested in isolation, or we move to another monitoring tool, so a Facade with a test version pays off.
  - **Express:** changing the web framework is considered, because the handlers themselves become the thing to separate.
  - **Redis:** behavior that depends on Redis beyond fan-out is added (cache, rate limiting), or it must be tested without Docker, so Redis earns its own seam.
  - **Database:** changing the database is considered, because `init-schema.js` and migrations 001-004 enter the plan and AC5 (app only) is not enough.
- **As built (3a-3d):** as decided. Each library has exactly one import site: `pg` → `src/adapters/postgres.js`, `socket.io` → `socketio.js`, `redis` and `@socket.io/redis-adapter` → `redis-fanout.js`, `prom-client` → `prometheus.js`, `fetch(` → `workos.js`; `express` only in `src/app.js`; `server.js` imports no library. Enforced by `tests/unit/architecture.test.js` (AC1, AC5; 9 import mutation checks). **Limit of the import scan:** it reads literal `require('name')` calls and literal `fetch(` text; a dynamic `import()`, a `require` with a variable or computed name, or `fetch` reached through an alias is not detected (code review covers those).

## P3-D2. Shape of each seam, and the core APIs

**Affects:** FR1, NFR1, NFR3, AC1, AC3, AC5, P3-B, P3-D1. **Status:** Choice (2A-S, 2A-R, 2A-I) and the core APIs approved by the Software Architect on 2026-11-17; Considered, Tradeoff and Revisit when explained back and confirmed the same day. `prom-client` and Redis need no shape decision: per P3-D1 each is a plain module in one file, with no interface and no test version.

- **Choice:**
  - **Storage (2A-S):** three repository interfaces, `DocumentRepository`, `SessionRepository`, `UserRepository`, plus `ping()` and `close()`. **One file (`postgres.js`) implements all three** and is the only file that imports `pg`; one in-memory implementation serves the unit tests. The adapter turns every driver error into our `StorageUnavailableError`, keeping the driver error as its cause.
  - **Real-time (2A-R):** a `RealtimeGateway` interface. The Socket.IO adapter only translates events into calls to our own library-free real-time handlers (handshake check, `join`, `edit`, sweep) and emits what they return. An in-memory gateway serves the unit tests.
  - **Identity (2A-I):** an `IdentityProvider` interface with three methods; failures are returned as results, not thrown. The handlers keep the flow and the rules (state cookie, mapping users by WorkOS id (L3), session creation); the adapter knows only WorkOS URLs and response shapes. An in-memory provider serves the unit tests; the HTTP fake WorkOS keeps driving the real adapter in the Docker tests.
  - **Core APIs (approved):**

| Interface | Methods |
|---|---|
| `DocumentRepository` | `list(where)` → summaries `{id, title, updatedAt}` · `create({id, title, ownerId})` · `findOne(where)` · `updateWhere(where, values)` → document or null · `deleteWhere(where)` → count. Allowed condition fields: `id`, `ownerId`, `version` (P3-B) |
| `SessionRepository` | `create({tokenHash, userId, maxAgeSeconds, workosSessionId})` · `findLive(tokenHash)` → `{userId}` or null · `liveTokenHashes(hashes)` → set (the sweep's one bulk query) · `deleteByTokenHash(hash)` → `{workosSessionId}` or null · `deleteExpiredForUser(userId)` |
| `UserRepository` | `findByWorkosId(id)` · `createIfAbsent({id, email, workosUserId})` → id, or null on an email conflict · `findById(id)` → `{id, email}` |
| `RealtimeGateway` | `attach(httpServer, {authenticate, onJoin, onEdit})` · `broadcastToDoc(docId, event, payload)` (to everyone, for `saved`) · relay to everyone except the sender after `onEdit` accepts · `disconnectSession(tokenHash)` (all replicas) · `localConnections()` · `disconnectLocal(ids)` · `connectionCount()` · `close()` |
| `IdentityProvider` | `authorizationUrl({provider, state, redirectUri})` · `exchangeCode(code)` → `{ok: true, user: {id, email}, sessionId, durationMs}` or `{ok: false, reason: 'invalid_code' or 'unavailable', durationMs}` · `logoutUrl(sessionId, returnTo)` |
| metrics module (no seam, P3-D1) | `recordHttp` · `recordLogin` · `recordWorkosCall` · `countError(kind)` · `countPubsubError()` · `connectionSource(fn)` · `render()`. Metric names, labels and buckets byte-identical |

  - `findLive` ("not expired") is a fixed method, not a generic condition: expiry is part of what a session is (storage level), not a permission rule, so P3-B's equality-only rule holds. `exchangeCode` returns `durationMs` so the callback keeps leaving the WorkOS wait out of the NFR1 login metric (P2-E2).
- **Why:**
  - Every library ends up in exactly one file and our rules stay out of the adapters: a swap rewrites only the adapter (NFR3, AC5), and the rules are unit-testable on in-memory implementations (NFR1).
  - One Postgres file for three interfaces: three small interfaces that match the tables, but one `pg` import (three files would break NFR3).
  - Real-time rules (session check, ownership on `join`, edit validation) and identity rules (state, L3 mapping, session creation) are not moved into the adapters, which the "no domain layer yet" constraint and NFR3 both require.
  - Votes: all three perspectives chose an interface for storage and real-time; two of three for identity.
- **Considered (confirmed by the architect, 2026-11-17):**
  - Storage: **2A-S three interfaces, one file (chosen)**; 2B-S one `Store` interface with every method (one dependency, but a big mixed interface every test version must implement); 2C-S three interfaces, three Postgres files (one file per table, but `pg` in three files breaks NFR3).
  - Real-time: **2A-R gateway with handlers outside (chosen)**; 2B-R outbound-only interface with handshake/`join`/`edit` left inside the Socket.IO file (fewer moves, but rules and storage calls in the adapter: NFR3 fails and the rules cannot be unit-tested); 2C-R Strategy (nothing varies at runtime; rejected).
  - Identity: **2A-I three-method interface with result values (chosen)**; 2B-I a Facade over the whole login (simplest handler, but user mapping and session creation move into the WorkOS file, against the constraint, and a provider swap rewrites our rules); 2C-I one injected `exchangeCode` function (smallest change, but login and logout still build WorkOS URLs: NFR3 only partly met).
- **Tradeoff (confirmed by the architect, 2026-11-17):**
  - **Storage:** `postgres.js` is one long file with three repositories. The in-memory implementation must copy Postgres exactly: the P3-B equality conditions on `updateWhere`, `findOne` and `deleteWhere`, and `createIfAbsent` in the user-creation race (null on an email conflict). If it differs, unit tests pass and the bug shows only in Docker; the contract tests reduce this risk but do not remove it. Because every driver error becomes `StorageUnavailableError`, handlers lose the ability to react differently to different database errors and see every failure as 503; the log keeps the original driver error (kept as the cause and written by the error mapper), and expected outcomes such as an email conflict come back as null, not as an error.
  - **Real-time:** one more hop on every socket event, including the edit relay, the busiest path, where performance ranks first, so it must be measured. The gateway is built around Socket.IO rooms and "everyone except the sender", which another transport may not have, so a swap could change the interface itself.
  - **Identity:** every handler must check `ok` and handle both outcomes; a handler that forgets silently ignores a failure. Two WorkOS doubles (in-memory and the HTTP fake) must be kept in step with the real API.
  - **APIs:** the methods are specific, so every new storage need means a new method in the interface, in Postgres and in the in-memory implementation, plus a contract test. That is more work than a generic condition, and it grows with each feature.
- **Revisit when (confirmed by the architect, 2026-11-17):**
  - **Storage file:** `postgres.js` grows too large to navigate or change safely, or one table moves to a different store (for example sessions to Redis).
  - **Storage, in-memory:** the contract tests keep showing behavior gaps between the in-memory implementation and Postgres, so it no longer represents reality.
  - **Real-time:** a measurement on the edit path (the Phase 2 edit-to-peer p95 test) shows the extra hop hurts performance, or we change to a transport without rooms.
  - **Identity:** a second provider is planned, or one that works differently (linked to P3-D1's trigger).
  - **APIs:** the interfaces keep growing with specific methods, and a later phase (domain layer in Phase 4, use cases in Phase 5) should absorb that growth, so the shape of the APIs must be reviewed.
- **As built (3b-3d):**
  - **Storage:** as approved, plus `ping()` and `close()` on the storage object; the composition root passes `storage` and the three repositories to `createApp`.
  - **Real-time:** `attach(httpServer, { authenticate, onJoin, onEdit })` with the library-free handlers in `src/realtime/handlers.js`, which also hold `sweep(gateway)` (the composition root runs it every `SESSION_SWEEP_MS`). The Redis fan-out is passed when the gateway is created (`createSocketIoGateway({ fanout })`). `setupRedis` moved byte for byte (word diff in `phase3-handoff.md`). Edit-to-peer p95 before and after 3c, interleaved, 10 runs each: same median (6.8 ms crossPeer); the "extra hop" revisit trigger is not met (P3-S3). The Socket.IO wiring is covered only by the Docker tests (P3-S3).
  - **Identity:** **extension of the approved shape (approved in 3d, P3-S4):** the `unavailable` failure of `exchangeCode` carries an optional `cause` (`{ error }` when the call did not complete, `{ status }` when WorkOS answered with an error or without a user), so the handler writes Phase 2's two log lines with the request ID. `createWorkosProvider` takes an optional `fetchImpl` (default: the global `fetch`) for the adapter unit test.
  - **Metrics module:** `render()` returns `{ contentType, body }` (the content type is needed by `/metrics/prometheus`); `createMetrics({ authProvider })` moved byte for byte; our metric families render byte-identically (unit test pins the text).

## P3-D5. Dependency injection: explicit `createApp(deps)`

**Affects:** NFR1, AC3, AC5, P3-D2. **Status:** Choice approved by the Software Architect on 2026-11-17 (option 5A); Considered, Tradeoff and Revisit when explained back and confirmed the same day.

- **Choice:**
  - An explicit **`createApp(deps)` factory**, no container and no framework.
  - **`server.js` stays the entry point** (the Dockerfile and the observability test start it) and becomes the **composition root**:
    1. read the configuration from the environment **once** (app modules never read `process.env`);
    2. check it and exit 1 before listening (today's `configError()`);
    3. build the real adapters (storage, metrics, identity, real-time with Redis fan-out);
    4. `createApp({ documents, sessions, users, storage, realtime, identity, metrics, log, config, clock })`;
    5. attach real-time to the HTTP server, then listen;
    6. on SIGTERM keep today's order: close real-time (`io.close()` also closes the HTTP server), then storage, then exit.
  - Dependencies are built once at startup, never per request. Unit tests call `createApp(fakes)` with the in-memory implementations and a fake `clock`.
- **Why:**
  - About ten dependencies: one visible call wires them all, with no new library and no new concept (NFR1: a test swaps everything in one line).
  - Votes: all three perspectives chose 5A; the worksheet notes "explicit, no framework" fits most Phase 3 stacks.
- **Considered (confirmed by the architect, 2026-11-17):**
  - **5A explicit `createApp(deps)` (chosen).** Advantages: no magic, greppable, no new library, tests swap everything in one line. Disadvantages: the `deps` object is maintained by hand; nothing in the language stops a library or global from being imported again (guarded by the AC1/AC5 import test).
  - **5B a small custom container (`register` / `resolve`).** Advantages: one registry, lazy creation. Disadvantages: hides the wiring behind string names; a wrong name fails only at runtime; one more concept, no gain at this size.
  - **5C a DI framework (Awilix, InversifyJS, NestJS).** Advantages: lifetimes and scopes, automatic wiring. Disadvantages: a new dependency and learning cost; InversifyJS wants TypeScript decorators; NestJS would replace Express (a rewrite, against FR3).
- **Tradeoff (confirmed by the architect, 2026-11-17):**
  - **An automatic deps object.** It is maintained by hand: every new dependency means a new field in `createApp`, in `server.js` and in the test fakes, and a forgotten field fails only at runtime.
  - **Language-level protection.** A developer can still import `pg`, `socket.io` or a global directly inside a handler and bring back the coupling. The only guard is the AC1/AC5 import test, with its mutation check.
  - **Order and scope.** `server.js` owns the startup and shutdown order (configuration check and exit 1 before listening; on SIGTERM close real-time, then storage, then exit). Rearranged, the server could listen with a bad configuration, or in-flight requests could hit a closed pool and get 503s during shutdown (`io.close()` also closes the HTTP server, which is why real-time closes first). There is no per-request scope as a framework gives; request-specific data such as the request ID reaches the code through the middleware (`req` / `res.locals`), not through the dependencies.
- **Revisit when (confirmed by the architect, 2026-11-17):**
  - **Size:** `deps` grows to roughly 15-20 dependencies, or forgotten fields keep causing runtime errors, or `createApp` becomes too long to read.
  - **More than one entry point:** a new process needs the same dependencies (a background worker, a migration process that uses the adapters, a second service), which would force a second composition root and repeated wiring.
  - **Lifetimes:** a need for per-request scopes, for example Phase 5 use cases that need their own instance per request (with the user and request ID inside), or a transaction per request, which a container or framework provides and we do not.
- **As built (3a-3d):** `createApp({ config, log, metrics, storage, documents, sessions, users, realtime, identity, clock? })`. The temporary `pool` (3a) and `io` (3a-3b) dependencies are gone; `clock` is optional (defaults to `Date.now`) and used by the unit tests. `server.js` order, checked by the fresh reviewer in every sub-phase: configuration read once → `configError()` and exit 1 before anything is built → metrics, log, storage, Redis fan-out (only with `REDIS_URL`), real-time gateway, identity provider, real-time handlers → `createApp` → HTTP server, `attach`, sweep timer → listen; SIGTERM: log, real-time close (also closes the HTTP server), storage close, exit.

## P3-D3. Cross-cutting concerns: middleware pipeline, error types, deferred items

**Affects:** FR2, FR3, NFR1, AC2, AC4, P3-C. **Status:** Choice approved by the Software Architect on 2026-11-17 (3a-A, 3b-A, 3c-A, with the middleware order and the "outside the error mapper" list); Considered, Tradeoff and Revisit when explained back and confirmed the same day. The request ID and the access line are P3-C.

- **Choice:**
  - **Concerns added:** request correlation (P3-C), structured logging, centralized error handling, response timing. Timing stays a log field and a metric only, as today.
  - **Middleware order:**
    1. request context (request ID, start time);
    2. access log, timing and HTTP metrics, recorded when the response finishes: today's hook moved intact (`X-Probe` neither logged nor counted; `/healthz` and `/metrics` logged but not counted; `/metrics/prometheus` neither; route templates as labels; the callback's login result and WorkOS wait time);
    3. static files;
    4. per route group: session check (401 → 503 → 401, unchanged), JSON-only (415), body parser;
    5. routes, which throw typed errors instead of writing error responses;
    6. the error mapper.
  - **No new JSON 404:** unknown paths keep Express's default 404.
  - **Outside the error mapper:** `/healthz` (its own 503 body), the callback's redirects to `/login.html?error=<reason>` (outcomes, not errors), and socket handlers (ack codes such as `unavailable`).
  - **3a-A error types:** `AppError` (base: status and body; used directly for 415 and the body parser's 400/413), `ValidationError` (400, message), `UnauthenticatedError` (401), `NotFoundError` (404 `Document not found`), `ConflictError` (409 with `currentVersion`), `StorageUnavailableError` (503, keeps the driver error as its cause, P3-D2). No `ForbiddenError`: another user's document is a 404 by contract C3. Each type maps to today's exact status and body.
  - **3b-A unexpected errors keep today's two paths:** an unknown rejection inside an async route handler becomes `StorageUnavailableError` (503 `Storage unavailable`, `app_errors_total{kind="storage"}`, today's `handle()`); anything else reaching the final mapper is 500 `Internal error` (`kind="unhandled"`).
  - **3c-A deferred:** rate limiting (stays in nginx, P2-D2b), CORS (same-origin only), security headers, input validation (Phase 5), tracing / OpenTelemetry, log-level configuration, nginx generating the request ID, request ID on socket events, a timing response header.
- **Why:**
  - FR2/AC2: each concern is written once, in a visible place in the pipeline; handlers only throw.
  - FR3/AC4: every status, body, counter and log rule stays exactly as in Phase 2; that rules out the JSON 404, the 500-for-everything mapping and a timing header.
  - Votes: all three perspectives put log, timing and metrics in one finish hook with the mapper last; error types 6 / 5 / 3 (3a-A in the middle); two of three kept 503 for unknown errors.
- **Considered (confirmed by the architect, 2026-11-17):**
  - Error types: **3a-A base plus five (chosen)**; 3a-B `HttpError` plus `NotFound` and `Conflict` (fewest types, but 400/401/503 are anonymous numbers); 3a-C one generic `HttpError` (just `res.status()` moved into a throw; centralizes nothing).
  - Unexpected errors: **3b-A keep both paths (chosen)**; 3b-B every unknown error is 500 `unhandled` (honest, but a behavior change: a different counter moves); 3b-C every unknown error is 503 (hides today's 500 cases; rejected).
  - Deferred: **3c-A defer all (chosen)**; 3c-B add a `Server-Timing` header (visible in dev tools, but a new contract item nothing consumes).
- **Tradeoff (confirmed by the architect, 2026-11-17):**
  - **Error types:** six names to learn, each of which must stay mapped to today's exact status and body, so an accidental body change is a contract change. The new AC2 middleware tests check each type against today's exact status and body, so a mapping change fails in `test:unit`, and the old tests catch it in the Docker suite. Status numbers still appear outside the types: `AppError` used directly (415, body parser 400/413), `/healthz` with its own 503, and socket ack codes.
  - **Unexpected errors:** a programming bug inside a handler looks like 503 "Storage unavailable" and moves the `kind=storage` counter, so an alert may send the on-call person to Postgres while the bug is in the code; the log line still shows the real error. Two paths (503 inside handlers, 500 in the final middleware) are more complicated than one rule; they exist only to avoid a behavior change.
  - **Centralization:** three places stay outside the error mapper (`/healthz`, the callback redirects, socket handlers), so "errors are handled once" is true only for regular HTTP routes, not for the whole system.
  - **Deferred:** no application-level rate limiting, CORS or security headers; no request ID from nginx, so no following a request across replicas or to WorkOS, and no tracing; no request ID on socket events.
- **Revisit when (confirmed by the architect, 2026-11-17):**
  - **Unexpected errors:** a real incident where a code bug was reported as 503 "storage" and the `kind=storage` counter misled the on-call person, or false storage alerts appear. Then move to 3b-B (every unknown error is 500 `unhandled`), approved as an explicit behavior change.
  - **Error format:** the API changes how it reports errors (a standard error format or a new API version), which reshapes the error types.
  - **Centralization:** socket handlers, `/healthz` or the callback need to share the same pipeline, for example a feature that needs uniform error reporting on socket events.
  - **Exposure:** the way the app is reached changes (a public API, more origins, or nginx removed from the front), which brings rate limiting, CORS or security headers back in.
  - **Tracing:** the system splits into several services or adds more external calls, so following one request across components becomes necessary, which makes a request ID from nginx and propagation worth adding.
- **As built (3a):**
  - Pipeline exactly in the approved order; **static files run before the ops routes** (`/healthz`, `/metrics`, `/metrics/prometheus`), where Phase 2 had them after (approved in 3a, P3-S1). Nothing changes today (`public/` holds only the three pages); the risk is a future file at a route path answering instead of the route. **Guarded by `tests/unit/public-collision.test.js` (3e):** it reads every route path from the app and fails if `public/` holds a file or folder at it (3 mutation checks).
  - Unknown rejections inside async route handlers go through `route()` (`src/http/middleware/error-mapper.js`) to `StorageUnavailableError`; anything else unknown reaching the mapper is 500 `unhandled`; body-parser 400/413 as before.
  - "Not duplicated" is checked on the source by `tests/unit/architecture.test.js`: routes contain no `console.`, no 4xx/5xx `res.status` and no try/catch around an awaited call, with `/healthz` (its own 1 s race and 503) as the one listed exception. The callback's two WorkOS log lines are outcome logging written with the request-bound logger, not error mapping.

## P3-D4. Test fixture strategy: in-memory implementations by default

**Affects:** NFR1, NFR2, AC3, P3-A, P3-D2, P3-D5. **Status:** Choice approved by the Software Architect on 2026-11-17 (option 4A), including the NFR1 interpretation below. Considered, Tradeoff and Revisit when were first left DRAFT, then explained back and confirmed the same day.

- **Choice:**
  - **The in-memory implementations (P3-D2) are the default fixture** for unit tests: storage, real-time and identity; metrics uses the real `prom-client` with a fresh registry.
  - **Shared contract tests:** one file per interface takes a factory and runs the same cases. `test:unit` runs it against the in-memory implementation; a new Docker test runs **the same file** against real Postgres, and the real WorkOS adapter against the HTTP fake WorkOS. Cases include the conditional write and its race, the allowed condition fields, expiry boundaries, `null` on an email conflict, the user-creation race and the sweep's bulk lookup.
  - **A fault switch** in the in-memory implementations (`down`, `failNext`) for the 503 paths; **a fake `clock`** injected through `createApp` for session expiry.
  - **No mocking library** (no sinon, no jest); the built-in `node:test` `mock` only for a rare one-off spy.
  - **NFR1 interpretation (approved):** "no network" means **no external infrastructure**. Handler tests start `createApp(fakes)` on a random port on 127.0.0.1 inside the test process and call it with `fetch`; nothing outside the process is reached (no Docker, no DNS, no external host). This is allowed.
- **Why:**
  - NFR1 and NFR2: no infrastructure and seconds, not minutes.
  - Tests check behavior, not call shapes, so they survive the refactor; the contract run catches drift between an in-memory implementation and the real adapter (P3-A, P3-D2 Tradeoffs).
  - Loopback handler tests exercise Express's real request handling (the middleware order of P3-D3) without a new library.
  - Votes: all three perspectives chose in-memory implementations with shared contract tests.
- **Considered (confirmed by the architect, 2026-11-17):**
  - **4A in-memory implementations as the default (chosen).** Advantages: behavior-level tests that survive refactoring; fast and deterministic; drift caught by the contract run. Disadvantages: the in-memory implementations are code to write and maintain; contract tests reduce drift but do not remove it.
  - **4B per-test mocks or stubs (sinon, `mock.method`) as the default.** Advantages: exact control of each call; nothing to write up front. Disadvantages: every test re-describes how the database behaves; tests break when call shapes change; drift between a mock and Postgres is invisible. Fits a single rare failure the fault switch cannot express.
  - **4C Testcontainers.** Advantage: closest to production. Disadvantages: needs Docker (NFR1) and seconds per container (NFR2); the existing Docker suite and the new contract run already play this role.
  - For the NFR1 question: **loopback inside the process (chosen)** vs hand-made request and response objects (no sockets, but fragile: skips Express's real request handling) or an injection library (a new dependency).
- **Tradeoff (confirmed by the architect, 2026-11-17):**
  - **Maintenance:** every new interface method is written three times: in Postgres, in the in-memory implementation, and as a contract case that runs against both. The fault switch and the fake clock must also be kept correct. The in-memory implementation has to behave like Postgres, and the contract case is what checks that it does.
  - **Partial realism:** contract tests cover only the cases someone wrote, so behavior nobody thought to test can differ between the in-memory implementation and Postgres, and the unit suite will not notice. Examples: timestamp precision, locking under real concurrency, Socket.IO reconnects, and the order of `list` results when two documents have the same `updated_at`: Postgres leaves tied rows in no defined order despite `ORDER BY updated_at DESC`, the in-memory implementation keeps insertion order, and ties are more likely in memory (milliseconds vs microseconds).
  - **The fault switch is coarse:** it simulates "storage is down" and "the next call fails", but not a slow answer, a partial failure or a hung connection. Those are tested only in the Docker tests.
  - **The NFR1 reading is ours:** handler tests open a local port, and a strict reviewer could say loopback is still network. Our answer: nothing outside the test process is reached (no Docker, DNS or external host), and NFR1's purpose is tests that do not depend on infrastructure and do not fail for infrastructure reasons.
- **Revisit when (confirmed by the architect, 2026-11-17):**
  - The contract run keeps finding gaps, or a bug reaches the Docker tests that the in-memory implementation hid. Then widen the contract cases, and if it continues give more weight to tests against real Postgres.
  - A failure mode the fault switch cannot express (slowness, timeouts, partial failure) is needed in daily development. Then extend the switch, or use a one-off mock (4B) for that case.
  - The unit suite goes well past about 10 s, so NFR2 is no longer met. Then find what slowed it (usually loopback tests or rebuilding the app) and fix or split it.
  - The test environment forbids opening local ports (some sandboxes or CI runners). Then handler tests move to a request-injection library (for example `light-my-request`), which still runs Express's real request handling without a port; the cost is a new dependency. Hand-made request/response objects are not the fallback, because they skip the real pipeline.
- **As built (3b-3e):**
  - In-memory implementations: `tests/fakes/memory-storage.js` (fault switch `down` / `failNext`, fake clock, Postgres constraints copied), `memory-realtime.js` (simulated clients), `memory-identity.js` (the same one-time codes as the HTTP fake WorkOS). Shared helper `tests/fakes/test-app.js` starts `createApp` with them on 127.0.0.1 (approved in 3b, P3-S2).
  - Contract files in `tests/contract/` run in `test:unit` on the in-memory implementations and in Docker (`tests/stack/contracts.test.js`, inside the app image on the stack's network) on real Postgres (23 cases) and on the real WorkOS adapter with the HTTP fake WorkOS (6 cases).
  - `tests/unit/workos-adapter.test.js` drives the real WorkOS adapter with an injected `fetch` and checks that it never logs or touches the request (approved in 3d, P3-S4).
  - The Socket.IO wiring (`src/adapters/socketio.js`) is copied, not exercised, by the in-memory gateway; it is tested only by the Docker tests (P3-S3).
  - AC4 guard: see P3-A (changed to `--diff-filter=DMRT` in 3b; limits).

## P3-D6. Module layout and the layer of each component

**Affects:** FR1, NFR3, AC1, AC5, P3-D1, P3-D2, P3-D4, P3-D5. **Status:** Choice approved by the Software Architect on 2026-11-17 (option 6A). Considered, Tradeoff and Revisit when were first left DRAFT, then explained back and confirmed the same day.

- **Choice (layers as folders):**

| Path | Layer | What |
|---|---|---|
| `server.js` | composition root | configuration, building the adapters, lifecycle (P3-D5) |
| `src/app.js` | web layer | `createApp(deps)`, the middleware pipeline (P3-D3) |
| `src/http/middleware/` | web layer, cross-cutting | request context, access log, session check, JSON-only, error mapper |
| `src/http/routes/` | web layer | `docs.js`, `auth.js`, `ops.js` (`/healthz`, `/metrics`); the ownership rule stays here |
| `src/realtime/handlers.js` | web layer | handshake check, `join`, `edit`, sweep (library-free, P3-D2) |
| `src/errors.js`, `src/log.js` | web layer, cross-cutting | the error types (P3-D3); JSON logging to stdout |
| `src/ports/` | abstraction layer | the interfaces as JSDoc type definitions (no runtime code) |
| `src/adapters/` | adapters | `postgres.js`, `socketio.js`, `redis-fanout.js`, `workos.js`, `prometheus.js`: the only files that import a library |
| `tests/fakes/` | test only | the in-memory implementations with the fault switch |
| `tests/unit/`, `tests/contract/` | test only | unit tests; the shared contract files (P3-D4) |

  - The Dockerfile gains `COPY src ./src` (an image change, no behavior change). `.dockerignore` already excludes `tests/`, so the in-memory implementations never ship.
- **Why:**
  - The folder tree shows the layers of the diagram one to one, which is what this phase is about (the course's emphasis on SW layers).
  - The AC1/AC5 import test becomes one rule: no library outside `src/adapters/`.
  - Interfaces live in the app (`src/ports/`), so the abstraction layer exists as a real folder; the contract tests stay the executable definition of each interface.
  - Votes: no majority (testability: layered `src/` with in-memory implementations inside `src/`; minimalism: about eight flat files, in-memory implementations as test helpers; performance: no layout).
- **Considered (confirmed by the architect, 2026-11-17):**
  - **6A layers as folders, in-memory implementations under `tests/fakes/` (chosen).** Advantages: tree matches the diagram; simple import test; no test code in the image. Disadvantages: about 15 files instead of 1; an interface in `src/ports/` has one implementation in `src/adapters/` and the other in `tests/fakes/`.
  - **6B in-memory implementations under `src/adapters/memory/`.** Advantages: both implementations side by side; the app could run without a database. Disadvantages: test code (including the fault switch) ships in the production image; nobody needs a database-free run today.
  - **6C a few top-level files.** Advantages: fewest files, quick to navigate. Disadvantages: layers invisible in the tree; the import test must name files instead of one folder.
- **Tradeoff (confirmed by the architect, 2026-11-17):**
  - **More structure than the code needs:** about 15 files and five folders replace one. Example: adding a stored document field (say `archived`) used to touch two files (`server.js` and a new migration); now it touches six (`src/ports/`, `src/adapters/postgres.js`, the in-memory implementation in `tests/fakes/`, the contract file, `src/http/routes/docs.js`, and the migration).
  - **Two trees per interface:** to see everything about one interface, open `src/ports/` for the definition, `src/adapters/` for the real implementation, `tests/fakes/` for the test version and `tests/contract/` for the executable definition. No single place shows it all.
  - **Documentation, not enforcement:** JSDoc types are not checked when the code runs (no TypeScript). If an interface changes and the contract file is updated but an implementation is not, the contract tests catch it (the in-memory implementation in `test:unit`, the real adapter in the Docker run against Postgres). If only the JSDoc in `src/ports/` changes, nothing fails: the documentation silently drifts from the code. The contract file is the executable definition; keeping the JSDoc in step with it is a review item.
  - **The image change:** `test:unit` runs the code straight from disk and does not build the image, so a new top-level folder without a matching `COPY` in the Dockerfile goes unnoticed there. The container breaks only when it is built and started, so the Docker tests (the full stack and the clean-checkout test) catch it.
- **Revisit when (confirmed by the architect, 2026-11-17):**
  - **Phase 4 adds a domain layer or Phase 5 adds use cases:** new layer folders, and the import rule likely needs a second boundary (for example, the domain must not import the web layer), so the tree is updated.
  - **The project moves to TypeScript:** `src/ports/` becomes real interfaces checked by the compiler, and the JSDoc drift disappears.
  - **A database-free local run or demo is wanted:** the in-memory implementations move into `src/adapters/memory/` (option 6B), at the cost of test code, including the fault switch, shipping in the image.
  - **The tree feels heavier than the code** (many folders with one small file each): merge folders.
- **As built (3a-3d):** the layout as approved, plus: `src/ids.js` (`uuidPattern`, shared by the docs routes and the real-time handlers; approved in 3d, P3-S4), `src/ports/storage.js`, `realtime.js`, `identity.js` (JSDoc only), `src/realtime/handlers.js`; tests in `tests/unit/`, `tests/contract/`, `tests/fakes/`, plus the Docker contract run `tests/stack/contracts.test.js`. The `Dockerfile` copies `src/`; `.dockerignore` keeps `tests/` out of the image. `src/http/routes/` contains `docs.js`, `auth.js`, `ops.js`; `src/http/middleware/` contains `request-context.js`, `access-log.js`, `session.js`, `require-json.js`, `error-mapper.js`.
- **Amendment (2026-11-22, approved by the Software Architect):** the `src/` folders are regrouped by layer: `src/infrastructure/` (`ports/`, `adapters/`, `errors.js`, `log.js`) and `src/web/` (`app.js`, `http/`, `realtime/`, `ids.js`), beside the unchanged `src/domain/`. The paths in this decision's table are the Phase 3 paths, kept as history. The current layout and its reasons: **SRC-D1** (section "Side task: source tree by layer"). This answers the first "Revisit when" above ("Phase 4 adds a domain layer ... the tree is updated").

## P3-S1. Sub-phase 3a implementation choices

**Affects:** C15, P3-C, P3-D3, P3-D5. **Status:** Choice approved by the Software Architect on 2026-11-17 (3a file list and 3a report). Why is from those approvals. Considered, Tradeoff and Revisit when explained back and confirmed by the architect on 2026-11-17. No DRAFT field left.

- **Choice:**
  - **Inbound request ID:** an inbound `X-Request-Id` is reused only if it matches `^[A-Za-z0-9._-]{1,128}$`; otherwise (including a repeated header) a new UUID.
  - **Static files before the ops routes:** the approved P3-D3 order is kept literally, so `express.static` runs before `/healthz`, `/metrics` and `/metrics/prometheus` (Phase 2 had them after). A test fails if `public/` ever holds a file or folder at a route path (added in 3e).
  - **Temporary metrics object in `server.js`** (3a-3c) with the approved metrics API names, so the access-log middleware could move in 3a; `prom-client` itself moved in 3d.
  - **Request-bound logger:** the request ID reaches the request's other log lines through `res.locals.log` (explicit), not through `AsyncLocalStorage`.
- **Why:**
  - The pattern keeps C15 safe in logs (letters, digits, `.`, `_`, `-`; no spaces, quotes or control characters; bounded length) while letting nginx or a client supply an ID later (P3-C).
  - The architect chose to keep the approved pipeline order rather than add an exception; the observable difference is nil today and the collision test turns the risk into a failing test.
  - The temporary metrics object kept the sub-phase order of the plan (metrics in 3d) without blocking the pipeline in 3a.
- **Considered (confirmed by the architect, 2026-11-17):**
  - Request ID: **the safe pattern (chosen)**: advantages: safe in logs, allows an upstream ID; disadvantage: a client can choose it. **Always generate a new ID:** advantage: the ID is always ours; disadvantage: nginx or a caller can never pass a correlation ID in. **Accept any inbound value:** advantage: simplest; disadvantage: log injection and unbounded length.
  - Pipeline: **static before the ops routes (chosen)**: advantages: the approved order exactly; one rule for the board; disadvantage: a file in `public/` could shadow a route. **Ops routes before static (Phase 2 order) as a listed exception:** advantage: no shadowing possible; disadvantage: an exception to the approved order.
  - Logger: **explicit request-bound logger (chosen)**: advantage: visible, no hidden context; disadvantage: code that logs must have `res.locals`. **`AsyncLocalStorage`:** advantage: any code can log with the ID; disadvantage: implicit context, harder to explain and test.
- **Tradeoff (confirmed by the architect, 2026-11-17):**
  - **Trust:** a client can put any ID matching the pattern into our logs; an operator must not treat it as proof of anything.
  - **Shadowing:** a future file or folder in `public/` at a route path would answer instead of the route; only the collision test stops it. Every `/healthz` probe also costs one file-system lookup.
  - **Reach of the ID:** code without access to the request (adapters, socket handlers) cannot write the ID; socket events have no request ID (deferred, P3-D3).
- **Revisit when (confirmed by the architect, 2026-11-17):**
  - nginx starts generating the request ID (tracing, P3-D3 deferred items): then strip or replace the client's inbound header at nginx.
  - Something starts relying on the request ID for security or audit (it would have to come from nginx, not the client).
  - Static files move to a CDN or nginx serves them, or the collision test starts failing because a page needs a path that is also a route.
  - Code far from the request needs to log with the ID (for example Phase 5 use cases): then either `AsyncLocalStorage` (accepting the implicit context) or passing the request-bound logger explicitly into the new layer.

## P3-S2. Sub-phase 3b implementation choices

**Affects:** AC4, P3-A, P3-B, P3-D4. **Status:** Choice approved by the Software Architect on 2026-11-17 (3b file list, 3b report). Considered, Tradeoff and Revisit when explained back and confirmed by the architect on 2026-11-17. No DRAFT field left.

- **Choice:**
  - **AC4 guard, option (a):** the guard checks only the prior files (`git diff --no-renames --diff-filter=DMRT 296990d`): a deleted, modified, renamed or type-changed prior test fails it; added files are allowed.
  - **An empty condition throws** a programming error (ends as 503, never 400), like an unknown field or an `undefined` value.
  - **PUT at version 2147483647, option (a):** the handler skips the write and only does the owner-conditioned read, so Phase 2's answers (404, 409, 503) are kept exactly.
  - **`tests/fakes/test-app.js`:** one shared test-only helper that starts `createApp` with the in-memory implementations (beyond the approved file list, approved).
- **Why:**
  - The approved plan put the Docker contract run in `tests/stack/`, which the old guard (no exceptions) would have reported as a change; what AC4 forbids is changing prior tests, not adding new ones. Mutation checks: editing, deleting and renaming a prior test (also a staged `git mv`) and editing a prior helper each fail the guard; an added file passes.
  - An empty condition would act on every document; making it an error keeps P3-B's "condition built by the handler" from silently widening.
  - The version-limit case was a real behavior change found by a unit test (503 instead of 404/409); FR3/AC4 require zero observable change.
- **Considered (confirmed by the architect, 2026-11-17):**
  - Guard: **(a) prior files only (chosen)**: advantages: keeps the plan's file names; matches AC4's meaning; disadvantage: changes how an approved guard works. **(b) new Docker tests in a new folder (`tests/integration/`):** advantage: the guard unchanged; disadvantages: the plan's paths change and the runner gets one more group.
  - Version limit: **(a) restore Phase 2 exactly (chosen)**: advantage: zero behavior change; disadvantage: a special case in the handler that exists only to keep old answers. **(b) accept 503 as an approved behavior change:** advantage: no code; disadvantage: a contract change on an edge nobody reaches in practice.
  - Empty condition: **throw (chosen)** vs **allow and treat as "all rows"** (simpler, but one forgotten field deletes or lists everything). Throwing covers only an empty condition: a handler that forgets just `ownerId` still builds a valid condition, which only the handler tests (404 for another user's document) catch.
- **Tradeoff (confirmed by the architect, 2026-11-17):**
  - **Guard:** it checks only that prior files are unchanged. Added files are not checked (a new file in a guarded folder, such as new test data or shared state, can still influence a prior test), and the runner (`tests/run.js`, the `package.json` scripts) is not guarded, so a change that skips or alters a prior group leaves the guard green; only review catches it. It also needs the git history: in a tarball or a shallow clone it fails with a clear message, not silently. It hurts when the runner is changed or shared test data is added without review: AC4 looks satisfied when it is not.
  - **Version limit:** the handler now owns a rule about the storage's integer range, a second example of P3-B's Tradeoff (version knowledge in the handlers); a storage with a different range would need this code revisited.
  - **Empty condition:** a programming error surfaces as a 503 to the client, not as a test failure, if no test covers that path.
  - **Shared helper:** unit tests depend on one helper; a change there touches many tests at once.
- **Revisit when (confirmed by the architect, 2026-11-17):**
  - Phase 4 moves the ownership rule and version handling into the domain layer: the version-limit special case and the condition building move with them, and the empty-condition and version-limit choices are rechecked.
  - The storage changes to one with a different integer range or with server-side version increments.
  - The guard gets in the way of a planned, approved change to a prior test (then the change is approved and the baseline commit moves).
  - The shared helper grows options for many special cases (then split it).
  - The runner (`tests/run.js` or the `package.json` test scripts) is changed: review that every prior group still runs with the same settings, or extend the guard to the runner (for example by comparing the list of test files it runs).

## P3-S3. Sub-phase 3c implementation choices

**Affects:** P3-D2 (real-time), NFR2 of Phase 2 (edit-to-peer p95), P3-D4. **Status:** Choice approved by the Software Architect on 2026-11-17 (3c file list and 3c report). Considered, Tradeoff and Revisit when explained back and confirmed by the architect on 2026-11-17. No DRAFT field left.

- **Choice:**
  - **Edit-path cost measured, not assumed:** `tests/api/realtime.test.js` p95 before and after 3c, two interleaved rounds of 5 runs each on the same machine. Result: crossPeer median 6.8 ms before and 6.8 ms after; nginxPeer 6.0 ms and 6.45 ms; within run-to-run noise. The P3-D2 trigger ("the extra hop hurts performance") is not met.
  - **`setupRedis` moved byte for byte** into `src/adapters/redis-fanout.js`; the only edits: `log` and `metrics` passed in, the log throttle inside the function, the Socket.IO adapter returned instead of set.
  - **The Socket.IO wiring is tested only by the Docker tests:** the in-memory gateway copies the gateway rules (join before ack, relay to everyone but the sender, no-ack join ignored, rejection shape); three Docker mutation checks showed the existing tests catch a wrong relay (1 test), a missing `data.code` (2) and ack before join (6).
- **Why:**
  - Performance ranks first; a single before/after pair differed by 1-2 ms because of machine state, so only interleaved runs could tell code from noise.
  - The Redis hardening (offline queue off, queue bound, backoff, watchdog, patched publish and subscribe) was tested hard in Phase 2; moving it unchanged keeps that evidence valid.
  - A unit test of the Socket.IO adapter would need a real Socket.IO server and clients; the Docker tests already exercise it end to end.
- **Considered (confirmed by the architect, 2026-11-17):**
  - Measurement: **interleaved before/after rounds (chosen)** vs one run each (cheap, but showed a false 1-2 ms difference) vs a micro-benchmark of the handler call (precise, but not the user-visible path).
  - Socket.IO coverage: **Docker tests only, with Docker mutation checks (chosen)** vs an adapter-level unit test with a real Socket.IO server on loopback (faster feedback, but more test code and close to the Docker tests).
  - Redis code: **moved byte for byte (chosen)**, proven by a word-level diff, vs redesigning it while moving (a cleaner module, but it would throw away the Phase 2 evidence that the hardening works).
- **Tradeoff (confirmed by the architect, 2026-11-17):**
  - **Wiring bugs found late:** a mistake in `socketio.js` (ack before join, relay to the sender) passes `test:unit` and is caught only by the full suite (about 20 minutes). It hurts when that file changes often and only `test:unit` is run before a commit, or when CI slows the feedback.
  - **The measurement is local:** one machine, a quiet stack, 100 edits per run; it says nothing about many concurrent users; it would matter when real load grows (many rooms and replicas), where the extra hop might be felt.
  - **Byte-for-byte move:** the Redis code keeps its Phase 2 shape (a function with patches), not a cleaner design; harder to read and extend when it must change, the price of keeping the Phase 2 evidence that the hardening works.
- **Revisit when (confirmed by the architect, 2026-11-17):**
  - The edit-path p95 grows in a later phase, or the load grows well beyond the MVP: measure again with the same interleaved method and recheck P3-D2's trigger (the gateway hop).
  - A bug in `socketio.js` reaches the Docker suite or production: add the adapter-level unit test with a real Socket.IO server on loopback (not added so far).
  - Redis gets more uses (cache, rate limiting): then it earns its own seam (P3-D1 trigger) and the module is redesigned instead of keeping a function with patches.

## P3-S4. Sub-phase 3d implementation choices

**Affects:** P3-D2 (identity, metrics), P3-D6, P2-E2, P2-S10. **Status:** Choice approved by the Software Architect on 2026-11-17 (3d decisions 1-2, the 3d report). Considered, Tradeoff and Revisit when explained back and confirmed by the architect on 2026-11-17. No DRAFT field left.

- **Choice:**
  - **`cause` on `exchangeCode`'s `unavailable` failure** (`{ error }` or `{ status }`), an extension of the approved P3-D2 shape, so the handler writes Phase 2's two log lines (`WorkOS unreachable`, `WorkOS answered with an error`) with the request ID; the adapter writes no log line and never touches the request or response.
  - **`src/ids.js`** holds `uuidPattern`, imported by the docs routes and the real-time handlers (the real-time rules no longer depend on an HTTP route file).
  - **`tests/unit/workos-adapter.test.js` and the optional `fetchImpl` parameter:** the real WorkOS adapter is unit-tested with an injected `fetch`; a source check proves it never logs or touches `res.locals` (the mutation check the architect asked for, which no other test could catch).
  - **`?provider=toString` kept as in Phase 2:** the provider lookup uses a plain object, so built-in keys pass and WorkOS gets a meaningless provider value; not fixed (zero behavior change), recorded for Phase 5 input validation.
- **Why:**
  - The log lines and their request IDs are part of the observable behavior (FR3, P3-C); only the handler has the request-bound logger.
  - Keeping the adapter out of the request keeps the provider swappable (NFR3) and the P2-E2 sum in one place.
  - Fixing the odd provider input would be a behavior change (400 instead of 302), which belongs to a phase that owns input validation.
- **Considered (confirmed by the architect, 2026-11-17):**
  - Logging: **`cause` returned, handler logs (chosen)** vs the adapter logs without a request ID (loses C15 correlation on those lines) vs passing the request logger into `exchangeCode` (the adapter would know about requests).
  - `uuidPattern`: **`src/ids.js` (chosen)** vs leaving it in `docs.js` (a real-time rule depending on an HTTP route file) vs a validation module (overlaps Phase 5).
  - Adapter test: **injected `fetchImpl` plus a source check (chosen)** vs only the Docker contract run against the HTTP fake (no fast feedback, and it cannot see an adapter that writes to `res.locals`).
  - Provider input: **keep (chosen)** vs fix now with `Object.hasOwn` (a 400 for odd inputs: a behavior change).
- **Tradeoff (confirmed by the architect, 2026-11-17):**
  - **Interface:** one field beyond the approved shape; a second provider must fill `cause` the same way or the handler logs a line without its detail. The shared identity contract asserts `cause` on the `unavailable` cases, so a provider put through it (P3-D4) fails a test; one that is not only gives poorer logs, exactly when a login failure is investigated.
  - **Source check:** a text check on one file (comments stripped); a variable named `res` or a call like `log(` in `workos.js` raises a false alarm, and an alias or indirect access fools it. It hurts when someone relies on it as full protection, or when false alarms teach people to ignore it.
  - **Latent input:** odd provider names still reach WorkOS; harmless today (WorkOS rejects them), but it is input we accept without meaning. It hurts if WorkOS starts accepting such values, and Phase 5 will have to approve fixing it as an explicit behavior change.
- **Revisit when (confirmed by the architect, 2026-11-17):**
  - A second identity provider is added (P3-D1 trigger): review whether `cause` is the right shape for it, and run it through the shared identity contract.
  - Phase 5 adds input validation: fix the provider lookup there (`Object.hasOwn` or a closed list), approved as an explicit contract change.
  - The adapter grows (token refresh, user lookups): the source check is no longer enough: turn it into a review rule or a lint rule.

## Phase 3 summary table

| # | Decision | Chosen | Main driver | Accepted gap |
|---|---|---|---|---|
| P3-A | Suite speed | `test:unit` (no infrastructure) beside the Docker tests; NFR2 measured on the unit suite | NFR1, NFR2 without changing prior tests (AC4) | Full run stays ≈ 15 min; a green unit run proves nothing about real infrastructure |
| P3-B | Repository conditions | Generic equality condition on findOne/list/updateWhere/deleteWhere; handler passes `version: v+1`; `join` as two calls | PUT atomicity and one round trip, rule-free repositories | Ownership rule in 5 handlers until Phase 4; handlers know field names |
| P3-C | Request ID and access log | ID created once, `X-Request-Id` header (C15), on the request's other log lines; access line unchanged | AC4 (no prior-test change), FR2/AC2 | Access line joins error lines only by time and path; no user per request |
| P3-D1 | What to abstract | Seams: storage (`pg`), real-time (Socket.IO), identity provider (WorkOS API); `prom-client` and Redis consolidated into one file each; Express and `init-schema.js` not abstracted | Count: handlers coupled and lines on a swap (FR1, NFR1, NFR3) | More files and one more hop; identity interface shaped after WorkOS's flow |
| P3-D2 | Shape of each seam | 2A-S three repository interfaces, one `postgres.js`; 2A-R `RealtimeGateway` with library-free handlers; 2A-I three-method `IdentityProvider` with result values; core APIs approved | One import per library, rules outside the adapters (NFR1, NFR3) | Long storage file; in-memory must copy Postgres; extra hop on the edit relay; specific methods grow with features |
| P3-D5 | Dependency injection | Explicit `createApp(deps)`; `server.js` as composition root; configuration read once; startup and shutdown order kept | No new concept or library; one-line swap in tests (NFR1) | Hand-maintained deps; only the import test guards against coupling; no per-request scope |
| P3-D3 | Cross-cutting concerns | Pipeline: request context → access log/timing/metrics → static → session/JSON/body → routes → error mapper; base plus five error types; unknown errors keep 503 in handlers and 500 elsewhere; rate limit, CORS, tracing and others deferred | FR2/AC2 written once; FR3/AC4 nothing observable changes | A handler bug looks like a storage outage; three places outside the mapper; no tracing or socket correlation |
| P3-D4 | Test fixtures | In-memory implementations by default; shared contract tests run on in-memory (unit) and on real Postgres and the HTTP fake WorkOS (Docker); fault switch and fake clock; no mocking library; loopback handler tests allowed by NFR1 | NFR1, NFR2; behavior-level tests that survive the refactor | Three implementations to maintain; contract tests cover only written cases; coarse fault switch; the NFR1 reading is ours to defend |
| P3-D6 | Module layout | Layers as folders: `server.js` root, `src/app.js` + `src/http` + `src/realtime` (web), `src/ports` (interfaces), `src/adapters` (only library imports); in-memory implementations in `tests/fakes`; Dockerfile `COPY src` | Tree matches the diagram; one import rule (AC1, AC5) | About 15 files for one; two trees per interface; ports are documentation only; a forgotten `COPY` shows only in Docker tests |
| P3-S1 | 3a choices | Inbound request ID reused only if `^[A-Za-z0-9._-]{1,128}$`; static files before the ops routes (P3-D3 order) with a `public/` collision test; temporary metrics object in `server.js` until 3d; request-bound logger | Keep the approved order and C15 safe in logs | Client-chosen IDs in our logs; a future file in `public/` could shadow a route (test guards) |
| P3-S2 | 3b choices | AC4 guard checks prior files only (`--diff-filter=DMRT`); empty condition throws; PUT at version 2147483647 only reads (Phase 2 answers kept); shared `tests/fakes/test-app.js` | AC4 meaning kept with new tests in the guarded folders; zero behavior change | A special case in the PUT handler; the guard does not see added files or the runner (review only) |
| P3-S3 | 3c choices | Edit-path p95 measured interleaved (no change, trigger not met); `setupRedis` moved byte for byte; Socket.IO wiring tested only in Docker (3 Docker mutation checks) | Evidence before claiming no cost; Redis hardening untouched | Adapter wiring bugs found only by the slow suite |
| P3-S4 | 3d choices | `exchangeCode` failure carries an optional `cause`; `src/ids.js`; adapter unit test with injected `fetchImpl`; `?provider=toString` kept as in Phase 2 | Same log lines with request IDs; adapter stays out of the request | One field beyond the approved shape; a latent odd input left for Phase 5 |

---

# Phase 4: Domain layer (business rules, sharing, revision history, domain events)

**Status: Phase 4 plan approved (2026-11-19); implemented in sub-phases 4a-4e (4a `007fa97`, 4b `eb7c3fc`, 4c `c4ae91a`, 4d `a8518d7`, 4e the verification commit); the as-built diagram at the top of this file was approved on 2026-11-20 and lists the differences from the target; results, known gaps and the as-built contracts: `phase4-summary.md`.** All ten decisions below (P4-D1 to P4-D7d) are final; the approved target diagram, test plan and sub-phases 4a-4e are in `phase4-plan.md` sections 6-8; the input for the implementation session is `phase4-handoff.md`. Plan and option analysis: `phase4-plan.md` (three independent perspectives: A product and collaboration, B domain purity and testability, C minimalism and performance). Decision order approved: P4-D1 language, P4-D2 entities and value objects, P4-D3 permission model, P4-D4 versioning and conflict, P4-D5 aggregate boundaries, P4-D6 domain events, then P4-D7a domain folder and import rule, P4-D7b storage port and schema 005, P4-D7c routes, contract changes and UI, P4-D7d prior tests and the AC4 guard.
- Fields marked **DRAFT** are not final until the architect confirms they can explain them.
- In Phase 4 documents, FRn/NFRn/ACn mean Phase 4 ids; earlier ids carry their prefix (P2-, P3-).

## Context

### Requirements referenced
| Id | Requirement |
|---|---|
| FR1 | Business rules live in pure domain objects, not in route handlers. |
| FR2 | Document sharing exists: multiple users can be granted access to a document; access levels and grant rules are enforced by the domain. |
| FR3 | Version history is first-class: every meaningful edit creates a recorded revision; earlier revisions can be retrieved and restored; rollback never destroys history. |
| FR4 | Permission checks go through one set of domain methods: exactly one way to answer "can this user do X to this document?". |
| FR5 | The domain emits events for material business actions (created, edited, shared, rolled back); not yet consumed (Phase 5). |
| NFR1 | Pure domain: zero imports from infrastructure or framework libraries. |
| NFR2 | Plain-value tests: domain rules tested with `new Document(...)`, no database, HTTP, real-time server or fixtures beyond plain values. |
| NFR3 | The domain test suite runs in milliseconds. |

| AC | Acceptance criterion |
|---|---|
| AC1 | The domain layer exists and has zero imports from infrastructure or framework libraries. |
| AC2 | The Document entity enforces its own invariants; constructing an invalid Document throws a domain error. |
| AC3 | Permission checks happen through domain methods; no route handler implements its own permission rule. |
| AC4 | Two different users can collaboratively edit the same document in real time. |
| AC5 | Revision history is queryable and restore works (restoring an earlier revision creates a new one and preserves the rest). |
| AC6 | Domain unit tests cover entity invariants, the permission model and revision behavior, with no external infrastructure. |
| AC7 | All Phase 1, 2 and 3 tests still pass; prior tests are updated where sharing legitimately changes them, never skipped. |

Out of scope (worksheet constraints): use cases, DTOs and input validators (Phase 5); orchestration cleanup of handlers (Phase 5); consuming domain events (Phase 5); CQRS, Event Sourcing and other architectural patterns (Phase 6).
Quality-attribute ranking: Performance > Resilience > Scalability > Consistency > Maintainability.

## P4-D1. Ubiquitous language

**Affects:** FR1, FR3, every later Phase 4 decision. **Status:** final (choice approved and every field explained back and confirmed by the architect, 2026-11-19).

- **Choice:** eight business terms and one naming rule.

  | Term | Definition |
  |---|---|
  | Document | A titled piece of plain text that people write together. |
  | Owner | The person who created the document and decides who else may use it. |
  | Collaborator | A person the owner has given access to the document. |
  | Access level | How much a person may do with a document (the levels are P4-D3). |
  | Share | The owner gives a person an access level, changes it, or takes it away. |
  | Save | Storing your current text; it is refused if someone else saved first, and your text is kept. |
  | Revision | A recorded snapshot in the document's history, numbered 1, 2, 3, which you can view or restore. |
  | Restore | Making an earlier revision the current text again; it is recorded as a new revision and erases nothing. |

  **Naming rule:** `version` (code, API, the 409 body) always means the save counter that detects two racing saves; "Revision" always means history; the word "version" is never used for history (code, routes, tables, UI text).
- **Why:**
  - **FR1** needs one language for the domain code; these terms become the class, method and event names, so a rule reads the way the product person says it.
  - **FR3** makes history a first-class concept, so it needs its own name. `version` already means the save counter in the document shape (C1-C5), the 409 body and the R1-R6 client rules (P2-D3b); giving history the same word would make "version 7" ambiguous in every conversation, log line and test.
  - **Stability list (`phase3-summary.md` section 6):** keeping `version` for the counter changes no contract and no frozen test.
  - **Save** restates P2-D3b (first save wins, the second gets a 409 and keeps its text); it is not a new rule, only its business wording.
  - **Owner** carries no transfer rule; whether ownership can move is decided in P4-D3.
  - All three independent proposals agreed on the six core terms and on "Revision" for history (`phase4-plan.md` section 3).
- **Considered:**
  - **Option 1, business terms plus the naming rule (chosen).** Advantages: no contract change; every term is a user's word; the collision is solved by the word itself. Disadvantages: the code keeps the technical name `version` for what users call a save.
  - **Option 2, "Version" for history and rename the counter (e.g. `etag`).** Advantages: "version history" is the familiar phrase. Disadvantages: breaks the document shape, the 409 body, R1-R6 and frozen tests, for wording only.
  - **Option 3, technical vocabulary (ACL, snapshot, rollback).** Advantages: precise for engineers. Disadvantages: against the worksheet's "business voice"; users do not think in ACLs.
- **Tradeoff (confirmed by the architect, 2026-11-19):** Given up:
  1. A purely business vocabulary: `version` stays a technical name in the code and API, because renaming it would break the document shape, the 409 body, R1-R6 and frozen tests.
  2. Two close words (`version`, Revision) kept apart only by discipline and review, not by a tool; a slip such as "restore version 3" in code or UI text is possible.
  3. The vocabulary covers only today's product: comments, teams or organizations, invitations to people without an account, and ownership transfer have no terms yet.
- **Revisit when (confirmed by the architect, 2026-11-19):**
  - a contract change replaces or renames the save counter (for example CRDT in P4-D4 drops `version`), so the naming rule is no longer needed;
  - a new product concept arrives that the eight terms cannot express (comments, teams or organizations for a B2B move under P2-D1, invitations by email, ownership transfer);
  - users or support show that people call history something else, so the user-facing word must change.

## P4-D2. Entities vs value objects

**Affects:** FR1, FR4, NFR1, NFR2, AC2, AC3, AC6. **Status:** final (choice and sub-choices approved, every field explained back and confirmed by the architect, 2026-11-19).

- **Choice:**
  - **Document:** entity and aggregate root, rich-aggregate style (each rule lives in the method that guards it).
  - **Collaborator** (a user and an access level on this document): value object; changing a level replaces the grant.
  - **Access level:** value object (a closed list with its table of rights).
  - **Revision:** immutable entity (identified by document and number), outside the Document aggregate; whether it is its own append-only aggregate is settled in P4-D5.
  - **Title:** value object (`Title.of(raw)`).
  - **Owner** is the document's `ownerId` (a role, not a class); **Save, Share, Restore** are methods on Document.
  - **One construction path** for create and load: every invariant is checked every time. Invariants: a valid Title (trimmed, non-empty, at most the length set in P4-D7c); an owner present; `version` a whole number from 1 to 2147483647; the owner not a collaborator; each user at most once; at most the collaborator cap from P4-D3.
  - **Existing data (title option ii):** migration 005 first checks for titles over the limit and stops with a clear message if any exist (changing nothing), then adds a database CHECK; the migration mechanics are P4-D7b.
  - **Methods:** `Document.create`; `can(userId, action)` with `canRead`, `canEdit`, `canShare`, `canRestore`, `canDelete`; `save(userId, content, baseVersion, now)`, checking in order access, edit right, stale version, then the version limit (`limit_reached`); `share`, `unshare`; `restore` (whether it takes `baseVersion` is P4-D4); `delete`; `pullEvents`.
  - **Version limit (option c):** the domain owns it; `limit_reached` is mapped to the same 503 as Phase 2 (same body, same `kind=storage` metric), and no write is attempted.
  - **Revision** validates itself on construction (number at least 1, text, kind, `restoredFrom` smaller than its own number) and has no mutating methods.
- **Why:**
  - **FR1, AC2:** the rule lives in the method that guards it; one construction path means an invalid Document cannot exist, whether new or loaded.
  - **FR4, AC3:** one `can` answers every permission question.
  - **NFR1, NFR2:** plain values only; tests are `new Document({...})`.
  - **Sorting test:** an entity is still a different thing when two have the same data; a value object is the same thing when the data is equal. Two Revisions with the same text are two revisions and are referenced by number, so Revision is an entity although it never changes. Two grants of the same level to the same user on the same document are the same grant, so Collaborator is a value object.
  - **Title** as a value object gives AC2 one home for the title rule and keeps the exact text "Title is required".
  - **Version limit in the domain** keeps the Phase 2/3 answers at 2147483647 (404 missing or not a member, 409 stale, 503 at the limit, no write tried; pinned by `tests/unit/handlers-docs.test.js`) and takes the version arithmetic out of the handler (the P3-B Tradeoff gap).
  - **Existing titles:** measured on the dev database on 2026-11-19 (read-only count): 1 document, longest title 4 characters, none over 200, so the pre-check costs nothing today.
  - **Votes (A/B/C):** rich aggregate 3-0; Collaborator as value object 2-1; Title as value object 2-1; Revision as entity 1-2, chosen by the architect against the majority on the sorting test.
- **Considered:**
  - **Style:** rich aggregate (chosen); anemic Document plus a permission service (rules apart from the data; against FR1, FR4); plain functions over rows (no `new Document`, against NFR2; nothing stops an invalid state).
  - **Collaborator:** value object (chosen: simple, immutable); entity (keeps one grant across level changes, but adds an identity nothing uses).
  - **Revision:** immutable entity (chosen); value object (the majority view; same code, fails the sorting test).
  - **Title:** value object (chosen); plain string checked in the constructor (one class fewer; the rule has no home).
  - **Existing long titles:** (i) check on create only, load skips the rule (two construction paths; a hole in AC2); (ii) one construction path plus migration pre-check and CHECK (chosen); (iii) grandfather old titles with a flag (two rules forever); (iv) no length limit, only non-empty (AC2 still met; unbounded titles in every list response).
  - **Version limit:** (a) no upper bound in the domain, the write is tried and Postgres rejects it (same answers, but a write is attempted); (b) the handler keeps its special case (no test change, but the handler keeps the version arithmetic); (c) the domain owns the limit (chosen).
- **Tradeoff (confirmed by the architect, 2026-11-19):** Given up:
  1. **Tolerance of bad stored data.** Because there is one construction path, a stored row that breaks an invariant (for example a title edited by hand in the database) cannot be loaded until someone fixes it; we prefer that to a second, looser loading path. **Effect on `GET /api/docs`:** the list does not exist as domain code yet; all three proposals make it a storage query that returns summaries (`id`, `title`, `updatedAt`) without building Documents, so a bad row would still be listed and fail only when that document is opened, not the whole list. If the list built full Documents, one bad row would fail the whole list for that user unless each entry were caught. Which list design is used, and how a load-time invariant failure is answered (it is not the client's fault, so not a 400), is settled in P4-D7b and P4-D7c.
  2. **Grant history.** Changing a level replaces the grant, so its "granted at" resets; only the event keeps the old and new level.
  3. **A storage number in the domain.** 2147483647 is the Postgres integer limit, written into the domain as an invariant, and the Phase 2 503 "Storage unavailable" at that limit is kept although it is not an outage.
  4. **A classification against the majority.** Revision as an entity must be defended with the sorting test: two revisions with the same text are still two revisions and are referenced by number.
  5. **The title length rule in two places.** It lives in the domain (`Title`) and in the database CHECK, so changing the number needs both a code change and a migration.
- **Revisit when (confirmed by the architect, 2026-11-19):**
  - the `version` column changes type (for example bigint) or CRDT removes the counter (P4-D4), so the limit moves or disappears;
  - Phase 5 adds input validation and contract work, so the 503 at the limit can become a proper error;
  - the business needs grant history (audit, B2B or B2G compliance), so Collaborator becomes an entity;
  - data that may break the invariants must be imported or migrated, so a deliberate repair path is needed instead of failing to load.

## P4-D3. Permission model

**Affects:** FR2, FR4, AC3, AC4. **Status:** final (choice approved, every field explained back and confirmed by the architect, 2026-11-19).

- **Choice:**
  - **Levels:** Owner, Editor, Viewer.
  - **Rights per level** (the domain's capability table):

    | Operation | Owner | Editor | Viewer | Not a member |
    |---|---|---|---|---|
    | Read (GET, list, join live, receive edits) | yes | yes | yes | 404 |
    | Edit (PUT, relayed `edit`) | yes | yes | 403 (socket edits dropped) | 404 |
    | See history (list and read revisions) | yes | yes | 403 | 404 |
    | Restore | yes | yes | 403 | 404 |
    | Share (grant, change, remove someone else's access) | yes | 403 | 403 | 404 |
    | See the access list (with emails) | yes | 403 | 403 | 404 |
    | Leave (remove yourself) | 400 (domain rule: the owner cannot leave; delete instead) | yes | yes | 404 |
    | Delete the document | yes | 403 | 403 | 404 |
    | Rename | not offered (P0-7 kept) | | | |

  - **Grant rules:** only the owner grants, and only Editor or Viewer; Owner is never granted and ownership is never transferred; granting to the owner is a domain-rule 400; the target must be an existing account found by email (no invitations); re-granting replaces the level, and the same level again is a no-op with no event; at most **50** collaborators per document (a domain-rule 400 beyond it).
  - **Status codes and order:** a non-member gets 404 (C3 unchanged); a member without the right gets 403 `{ "error": "Forbidden" }`. Two kinds of 400: an **input-format 400** (bad id, bad body) stays before 404; a **domain-rule 400** (granting to the owner, the cap, the owner leaving) comes only after 404 and 403. Order: `401 -> 503 -> 401 -> 400 (input format) -> 404 (not a member) -> 403 (member without the right) -> 400 (domain rule) -> 409 -> 503 (version limit)`. Example: an Editor who tries to share with the owner gets 403, not 400.
  - **One source of truth:** the table above, read only through `Document.can(userId, action)` and its named shortcuts.
- **Why:**
  - **FR2:** several users can be granted access; levels and grant rules live in the domain. **FR4, AC3:** one table and one method answer every "can this user do X"; no handler holds a rule. **AC4:** Editors co-edit live through the existing channel.
  - **B2C (P2-D1):** individuals sharing with a few people. Viewer earns its place ("let a friend read my draft" without edit rights); no Commenter (no comments); owner-only granting so the owner always knows who has access and no "who may revoke whom" rules are needed; no transfer (a later feature); no teams, domains or SSO (given up in P2-D1).
  - **Restore open to Editors:** it erases nothing (P4-D4 records the current text first), so it is no more dangerous than an edit.
  - **No history for Viewers:** history can hold text the owner removed on purpose before sharing; a Viewer was shared the current text, not the past. Editors need history to restore.
  - **Access list owner-only:** collaborators do not see each other's emails (B2C privacy); it matches "the owner decides".
  - **Leave:** a person should not be stuck with someone else's document in their list. **The owner leaving is a domain-rule 400, not 403:** the owner holds every right, so "forbidden" would be misleading; the rule is that a document needs its owner.
  - **Re-grant replaces:** "share" and "change access" are one action; a retried request is harmless.
  - **Cap 50:** the grants are loaded with the document on every PUT (P4-D5), so the cap bounds that load to 50 small rows, well above typical B2C sharing.
  - **403 vs 404:** a member already knows the document exists, so 404 would hide nothing and confuse; a non-member keeps 404, so existence is never revealed (C3). **Domain-rule 400 after 403:** a caller without the right learns nothing about the rule's details.
  - **P0-7 kept:** no FR asks for rename; rename brings a new route, a new right and concurrent title changes.
  - **Votes (A/B/C):** owner-only granting, no transfer, the 403/404 split, cap 50, P0-7 kept 3-0; Viewer, leave, replace on re-grant 2-1; history for Viewers (A no, B yes) and access list (A all members, B owner only): the architect chose A's and B's positions respectively.
- **Considered:**
  - **Levels:** Owner + Editor (fewest; no lowered-level case; no read-only sharing); Owner, Editor, Viewer (chosen); plus Commenter (no comments to make).
  - **Granting:** owner only (chosen); Editors grant up to their own level (viral re-sharing, revoke rules).
  - **Re-grant:** replace (chosen); error (UI must remove and re-add); no-op (fits only one grantable level).
  - **Leave:** allowed (chosen); owner only (simpler; the collaborator depends on the owner).
  - **Owner leaving:** domain-rule 400 (chosen); 403 (misleading, the owner has every right).
  - **History for Viewers:** no (chosen); yes (simpler; exposes past text).
  - **Cap:** 10 (tight for a class or family); 50 (chosen); none (PUT load unbounded).
  - **Access list:** owner only (chosen); every member (co-editors know who is in; every email exposed to every collaborator).
  - **P0-7:** keep (chosen); reopen for the owner (new route and right, title invariant and contract change); reopen for owner and Editors (plus concurrent renames).
  - **Member without the right:** 403 (chosen); 404 for everyone (an Editor whose Delete says "not found" is confusing); 403 also for non-members (reveals existence; breaks C3).
- **Tradeoff (confirmed by the architect, 2026-11-19):** Given up:
  1. **Privacy of "does this email have an account".** Any signed-in user can learn it by creating a document and trying to share it; a uniform answer would not hide it, because the owner then sees the access list. Since 2e sign-up is at WorkOS, so the share route is the one place our system reveals it. Mitigations (for example a rate limit on the share route) come in P4-D7c.
  2. **A smooth change of rights on an open document.** A member whose level is lowered gets 403 on the next PUT; a removed member gets 404. R1-R6 do not know 403. Today `public/doc.html` shows "Save failed (403)" or "(404)" and keeps the draft, so nothing is lost, but it is crude. The client rule and the open socket are P4-D7c.
  3. **Features B2C users might want:** no comments, no ownership transfer, no sharing with people who have no account, no rename, and collaborators cannot see who else is in. **Removing an owner from the product removes the document for every collaborator:** the README "Removing a user" runbook deletes all of that user's documents (`DELETE FROM documents WHERE owner_id = ...`). **Removing a user who is a collaborator** would fail unless the grants table cascades on user delete (and revision authorship must not block it either). Both are for P4-D7b (runbook and schema), like `wipe-data.sh`.
  4. **Past text visible to Editors.** An Editor sees all history, including text written before they were invited; that comes with being an Editor.
  5. **Delete and history.** Whether deleting a document also erases its revisions is decided in P4-D4.
- **Revisit when (confirmed by the architect, 2026-11-19):**
  - the market moves to B2B (P2-D1): admin roles, Editors who may share, ownership transfer, a grant audit trail;
  - a compliance need appears for the access lifecycle (expiry, reviews, audit);
  - comments are added, so a Commenter level is needed;
  - users ask for rename, so P0-7 is reopened;
  - real sharing comes close to 50, or loading grants slows the PUT path (P4-D5);
  - abuse of the share route for email checks is seen (the P4-D7c mitigation is not enough);
  - email delivery arrives, so invitations become possible.

## P4-D4. Revisions, restore, delete and conflicts

**Affects:** FR3, FR5, AC4, AC5, AC6, P2-D3b, P1 sizing. **Status:** final (4b-4e approved, then 4a option 2b and retention R1 chosen; every field explained back and confirmed by the architect, 2026-11-19).

- **Choice:**
  - **4a. What a revision records (option 2b, "the replaced text, on time or on a change of saver"):**
    - A save records a revision holding the **text it replaces** (the stored text before this save), not the text it writes, when either:
      - **time:** the last revision (or, if there is none, the document's creation) is at least **10 minutes** old; or
      - **change of saver:** the saver differs from the person who saved the replaced text, and the last revision is at least **1 minute** old.
    - It never records version 1 (always the empty starting text) and never records a version that the last revision already holds (for example right after a restore).
    - A save that gets 409 records nothing: the revision and the conditional write commit together or not at all (the transaction is P4-D7b).
    - The 10 minutes and the 1 minute are fixed constants in the domain, not configuration.
    - Existing documents get revision 1 (kind `baseline`) holding their current text, saved by their owner (before Phase 4 only the owner could save), from migration 005 (P4-D7b).
    - **Each revision stores:** its number (1, 2, 3 per document), the text, `savedBy` (the last person who saved that text; for a restore, the restorer), its kind (`baseline`, `checkpoint`, `before_restore`, `restore`), `restoredFrom`, the `version` it holds, and its time. No title (P0-7 keeps it fixed).
  - **4b. Restore (approved):** Owner and Editor (P4-D3). Restore carries the client's `version` and is refused with 409 if it is stale, like Save (P2-D3b). Steps: (1) if the last revision does not hold the current `version`, record the current text first, kind `before_restore`; (2) record a revision of kind `restore` with `restoredFrom: n` and the restorer; (3) set the text, add 1 to `version`, emit `DocumentRestored`. At most two rows per restore. A restore is undone by restoring its `before_restore` revision; history is never deleted by a restore.
  - **4c. Open tabs after a restore (approved):** new client rule **R6b**: a tab with no unsaved typing that receives `saved` with a hash it does not know re-reads the document (a GET, which R2 already allows on a clean tab). No new socket message. A tab with unsaved typing gets 409 on its next save (R5). Implementation in P4-D7c.
    - **Amendment (2026-11-19, approved by the architect in P4-D7d 7d-6):** R6b re-reads **only when the `saved` message carries `restored: true`**, which only a restore sends; a PUT's `saved` stays exactly `{ docId, version, hash }`, and R6 (ignore an unknown hash) is unchanged for it. **Reason:** the frozen Phase 2 test `tests/api/ui-realtime.test.js` (d) asserts that a clean tab ignores a PUT's `saved` with a hash outside its lineage, and `tests/api/realtime.test.js:72` asserts the exact PUT payload; the original R6b broke the first. **Effect:** R6b no longer repairs a tab that missed deltas, only a tab that missed a restore (R2 still resyncs at the next mismatched delta). This is an additive contract change to the `saved` socket message (recorded in P4-D7c).
  - **4d. Delete (approved):** a hard delete removes the document's revisions with it (cascade). No trash bin.
  - **4e. Conflict position (approved):** keep P2-D3b. The domain accepts a save only on the current `version` and answers a stale one with 409; it never merges. Peers see each other's typing live (R1); only a collision (both typing within about one save window, about 1 s) diverges, and the second save gets 409 and keeps its text. CRDT is deferred. A counter of 409s on shared documents is added so the CRDT trigger rests on data (metric details in P4-D7c).
  - **Retention (R1):** no pruning of revisions in Phase 4; a numeric Revisit when instead.
- **Why:**
  - **FR3, "recovery from a bad edit" (4a):** recording the new text captures the *start* of an editing burst. Example: revision 1 at 10:00, A writes good text G until 10:09, B saves a bad edit at 15:00; recording the new text makes revision 2 the bad text and G is never in history. Recording the replaced text makes revision 2 hold G. The change-of-saver trigger closes the remaining gap: if B's bad edit comes at 10:09:30, within the 10 minutes, the time rule alone would still lose G, but B is a different saver, so G is recorded. With sharing (FR2), another person's edit is the main way good text gets overwritten.
  - **Storage math (4a), upper bound** (P1 sizing: 200 saves/s average at MVP, 2,000 at 10x, 20 KB per document; assumes the average rate for 24 hours, no day/night cycle): about 200 documents are being typed in at any moment. The time rule alone: 200 x 6 per hour x 24 = 28,800 rows/day x 20 KB = about 0.58 GB/day, 0.2 TB/year at MVP, 2 TB/year at 10x, one insert per about 600 saves. With the change-of-saver rule, assuming 10% of active documents are co-edited with a saver change every minute: 180 x 6 + 20 x 60 = 2,280 rows/hour, about 1.1 GB/day, 0.4 TB/year at MVP, 4 TB/year at 10x (1.9 times the time rule alone, and a worst case: savers change at turn boundaries, not every minute).
  - **PUT path (4a):** Phase 3's PUT does not read the document on success (one conditional write; a read only after a failed write or at the version limit). P4-D2's `save()` runs on a loaded Document with its grants, so every Phase 4 PUT is a read plus a conditional write; that cost comes from P4-D2/P4-D3, and P4-D5 settles what is loaded. On top of it, 4a adds: no extra read (the replaced text is the loaded content; the last revision's time and `version` and the last saver are small columns on the document row); one small column write (`last_saved_by`) in the same UPDATE; and, on recording saves only, one insert of about 20 KB in the same transaction. If P4-D5 chooses not to load the content on PUT, the insert can copy the text inside the database instead (a P4-D7b detail).
  - **Note for P4-D5 (PUT cost):** every Phase 4 PUT becomes a read plus a conditional write, so P3-B's one round trip per save is gone. The cause is P4-D2/P4-D3 (the rules run on a loaded Document with its grants), not 4a. Because Performance ranks first, P4-D5 must quantify this at 400 saves/s at peak (and 4,000 at 10x) and state exactly what is loaded on PUT (the content or not, all grants up to 50 or only the saver's).
  - **Restore carries `version` (4b):** the restorer has seen the text they replace; without it a restore can overwrite text saved a moment earlier that the restorer never saw (it would still be kept in `before_restore`, but the choice was made on stale text). Same rule as Save, so one conflict model.
  - **R6b (4c):** a restore sends no deltas, and R6 ignores an unknown hash, so a clean tab would keep showing the old text until a reload. R6b fixes it in the client alone and also repairs a tab that missed deltas.
  - **Hard delete (4d):** FR3's "never destroys history" constrains restore, not the owner's explicit delete; B2C users expect delete to mean delete, including for privacy; it matches the existing cascade style and adds no filter to every query.
  - **P2-D3b kept (4e):** meets AC4 as stated above with no change to the content shape, the `version` mechanism or the client rules except R6b. CRDT (for example Yjs) would change the stored content to binary, the document shape and the `version` mechanism, about 20-40 hours of work; P2-D3b's own Revisit when names Phase 4 sharing, so the trigger is armed and the 409 counter measures it.
  - **Retention (R1):** FR3 says earlier revisions "can be retrieved and restored"; deleting any revision of a live document breaks that clause (it does not break "rollback never destroys history", which is about restore). So pruning is a requirement change, not a design detail. Cheaper levers that keep all history exist and come first: Postgres already compresses large text values (TOAST; the saving is not measured), and revisions could be stored as deltas against the previous one.
  - **Votes (A/B/C):** time checkpoint 3-0 in the first round; recording the replaced text and the change-of-saver trigger came from the architect's review and were not voted. Restore carries `version`: C (B: server uses the loaded version), chosen by the architect. R6b: A. Hard delete: 3-0. Keep P2-D3b: 3-0.
- **Considered:**
  - **4a, what is recorded:**
    - (0) the new text every 10 minutes: captures the start of a burst; loses the example's G. Rejected by the architect.
    - (1) the replaced text every 10 minutes: fixes the example after a pause; still loses up to 10 minutes of another person's work if their bad edit comes within the window. 0.58 GB/day at MVP. Cheapest.
    - (2) as (1), plus the replaced text on every change of saver: closes that gap, but two people co-editing save alternately, so it can record on almost every save of a shared document (up to the every-save rate for those documents: 10% of saves alone would be about 35 GB/day at MVP).
    - (2b) as (2) with a 1-minute floor (chosen): loses at most 1 minute of work to another person's edit and at most 10 minutes to one's own; about 1.1 GB/day at MVP (upper bound).
    - (3) both the replaced and the new text: twice the rows of (1); the new text is the current document and is recorded as replaced text at the next trigger anyway, so half the rows add nothing; does not close the within-window gap.
    - Every save (about 346 GB/day at MVP), every minute (10 times (1)), manual only (fails FR3's "every meaningful edit").
  - **4b:** restore carries `version` (chosen); the server uses the version it loaded (simpler client; the restorer may overwrite unseen text).
  - **4c:** R6b (chosen); a new `restored` socket message (one more contract item for the same effect); accept stale tabs.
  - **4d:** hard delete with cascade (chosen); soft delete or trash (undo, but a new feature and a filter on every query); keep orphaned revisions (unreachable history; rejected).
  - **4e:** keep P2-D3b (chosen); CRDT (real merge; large contract change); one editor at a time with a lock (against AC4); an explicit merge step (a merge engine in the domain).
  - **Retention:** R1 no pruning, numeric trigger (chosen); R2 thinning, for example all revisions for 30 days then one per day (conflicts with FR3); R3 a cap per document, for example the last 500 (conflicts with FR3, and the most edited documents lose their oldest history first).
- **Tradeoff (confirmed by the architect, 2026-11-19):** Given up:
  1. **States between triggers.** Text that exists for less than the trigger interval and is then replaced by the same person is not in history: up to 10 minutes of one's own work, up to 1 minute of work replaced by someone else.
  2. **The newest text is not a revision.** The current text is the document itself; it becomes a revision only when a later save, a restore, or a change of saver replaces it.
  3. **Storage now tracks writes, not documents.** The Phase 1 sizing said growth tracks document count (about 1 GB at MVP); history adds up to about 0.4 TB/year at MVP and 4 TB/year at 10x (upper bound), with no bound in Phase 4. Every hourly and daily dump also holds all history (24 hourly + 7 daily copies), so dump size and duration grow with it.
  4. **Accidental delete.** A deleted document and its history are recoverable only from the backups. **Erasure is not immediate:** copies stay in the hourly dumps for up to 24 hours and in the daily dumps for up to 7 days until they rotate out (`scripts/backup.sh`), and in any off-host copies the operator keeps.
  5. **Real co-editing is limited.** Two people typing at the same moment, even in different paragraphs, is a collision: the second save gets 409 and that person merges by hand.
  6. **One more client rule.** R6b adds a re-read on an unknown hash; a clean tab may do an extra GET after any missed delta.
- **Revisit when (confirmed by the architect, 2026-11-19):**
  - **storage**, whichever comes first: the revisions table passes 100 GB; the hourly dump no longer finishes well within its hour; or the backup volume passes 70% of its disk. Each of the 31 dumps (24 hourly + 7 daily) holds all history, so a 100 GB revisions table means about 3 TB of dumps on one host (raw upper bound; `pg_dump -Fc` compresses, by an amount not measured). First try compression or delta storage; prune only with a change to FR3 (product and legal);
  - users report lost work between triggers, so the intervals shrink;
  - the 409 rate on shared documents shows collisions are common (P2-D3b's trigger): CRDT;
  - users ask to undo a delete: trash bin;
  - a compliance need for immediate erasure appears: the backup rotation must handle it.

## P4-D5. Aggregate boundaries

**Affects:** FR1, FR2, FR3, FR4, AC2, AC3, AC4, AC5, P3-B, P2-D3c, Performance. **Status:** final (choice approved: 5a (i), 5b-1, 5c (i); every field explained back and confirmed by the architect, 2026-11-19).

- **Choice:**
  - **Document aggregate (root: Document).** Inside: title, content, `version`, owner, the collaborators (at most 50, P4-D3), and the revision summary (last revision number, its time, the `version` it holds, and who saved last). Outside, by id: users and revisions.
  - **5a. Revision is its own append-only aggregate,** keyed by document id and number. It is created only through Document's `save` and `restore` and never changes. It is written **in the same transaction** as the Document update: a deliberate exception to "one aggregate per transaction", because a save answered with 409 must not leave a revision (P4-D4) and events have no consumers in Phase 4 (the usual "write it later from an event" is not available).
  - **5b-1. What a PUT loads:** the full Document: content, all grants and the revision summary, built through P4-D2's one construction path. Write p95 is recorded before and after Phase 4 by the existing load test.
  - **5c (i). Concurrency:**
    - **Grant changes** (share, unshare, leave) lock the document row (`SELECT ... FOR UPDATE`), load and re-check the rules under the lock, then write.
    - **Saves** take no lock. The `version` condition on the write prevents lost updates (P2-D3b). The window between the permission check and the write (about one round trip) is accepted: a save that lands just after a revoke counts as made just before it.
  - **Socket path:**
    - **Join** loads the Document once (as GET does), asks `canRead`, and stores the caller's edit right (`canEdit`, from the level at join) on the connection.
    - **The edit relay** checks only that stored right and loads nothing: a Viewer's `edit` messages are dropped (P4-D3), an Editor's or Owner's are relayed as today. Relaying still needs no database (P2-D3c).
    - Keeping the stored right current when a level is lowered or access is removed is P4-D7c.
- **Why:**
  - **Things that change together belong together:** a save changes content, `version`, the revision summary and who saved last (and sometimes adds one revision row); a share changes grants that the cap and the owner rule check together. Both sets are inside one root, so **FR1, FR4, AC3:** every rule runs in one aggregate, with one `can` table.
  - **FR3, AC5 (5a):** a revision never changes after it is written, so it needs no root to guard later changes; the transaction gives the one guarantee it needs (no revision without its save).
  - **AC2 (5b-1):** only a full load keeps P4-D2's one construction path; every invariant is checked on every load.
  - **Performance, quantified (5b-1):** Phase 3 used one round trip per successful save (P3-B); Phase 4 uses at least two (load, then the conditional write, with the revision insert in the same transaction when 4a records one). Queries: **800/s at MVP peak (Phase 3: 400), 8,000/s at 10x (Phase 3: 4,000)**. Bytes read per PUT: about 20 KB of content + about 3 KB of grants (50 x about 60 B) + the summary, so about **9 MB/s at MVP peak and 92 MB/s at 10x**, about the same as the write ingress (8 MB/s at peak). The rows being edited are hot, so they are probably served from memory (not measured). Latency: about one extra same-host round trip, likely under 1 ms (not measured), against a baseline write p95 of 6.1-7.2 ms and the 200 ms limit.
  - **Postgres pool (insufficient for 10x; P4-D7b sizes it):** today each replica has a pool of 10 connections (`src/adapters/postgres.js`), 20 in total. By Little's law, connections in use = queries/s x time each holds a connection: at 800/s and about 2 ms, about 1.6; at 8,000/s, about 16 of the 20, which is about 80% utilization, where queues grow fast, and that is before counting that a transaction (the revision insert, the grant lock) holds its connection across round trips. **The current pool is insufficient for 10x.** P4-D7b sizes the pool and checks Postgres `max_connections` against it.
  - **5c (i), the share race:** two shares from the owner's two tabs can both pass the 50 cap and store 51 grants. **P4-D2's strict construction turns this small race into an unloadable document** (51 breaks an invariant, so the Document cannot be built and every route on it fails), so serializing grant changes is required, not optional. Grant changes are rare, so the lock costs nothing that matters. The database's uniqueness constraint on (document, user) (P4-D7b) is a second guard for duplicates; nothing in the database checks a count.
  - **5c (i), the save window:** closing it would add a retry path to the hottest code path for an effect no user can tell apart from "saved just before the revoke".
  - **Socket path:** deltas arrive every 100 ms per typing user, so a load per delta would multiply database reads by up to 10 per typist per second and end P2-D3c's "live editing survives a database outage". One load at join keeps the relay storage-free.
  - **Votes (A/B/C):** the boundary 3-0; Revision as its own aggregate 3-0; full load on PUT 3-0 (cost first stated in the D7b proposals); save window accepted 2-1 (B: `access_rev`); the share race was found in review, not voted.
- **Considered:**
  - **5a:** (i) own append-only aggregate in the same transaction (chosen); (ii) inside the Document but never loaded (same code, blurs what "inside" means, since a rule inside an aggregate should see everything in it); (iii) plain records read by the history routes (no domain rule guards their creation).
  - **Boundary:** grants as their own aggregate (the cap and the owner rule span both; FR4 loses its single place; rejected 3-0); all revisions inside (unbounded load, thousands of 20 KB rows; rejected 3-0).
  - **5b:** 5b-1 full load (chosen); 5b-2 grants and summary without content (about 3 KB, 1.2 MB/s at peak; a second, partial Document shape, and the database copies the replaced text for P4-D4); 5b-3 only the saver's grant (about 0.3 KB; the cap and uniqueness cannot be checked, breaks P4-D2).
  - **5c:** (i) lock grant changes, accept the save window (chosen); (ii) an `access_rev` counter in every write condition (closes both windows without locks; a reload-and-retry path on every save); (iii) accept both windows (51 grants make the document unloadable; rejected).
  - **Socket path:** level stored at join (chosen); a load per delta (up to 10 reads per typist per second, breaks P2-D3c); no check (Viewers could edit live; breaks P4-D3).
- **Tradeoff (confirmed by the architect, 2026-11-19):** Given up:
  1. **P3-B's one round trip per save.** Every PUT is now a read plus a conditional write: twice the queries (800/s at MVP peak, 8,000/s at 10x) and about 9 MB/s (92 MB/s at 10x) of extra reads, mainly the 20 KB content that only 4a uses.
  2. **"One aggregate per transaction".** A save writes the Document and, sometimes, a Revision in one transaction; this is an exception we must defend.
  3. **A strict revoke.** A save already checked as allowed can land about one round trip after the revoke.
  4. **Lock-free grant changes.** Share, unshare and leave take a row lock. It is required, not optional: P4-D2's strict construction turns the 51-grants race into a document that cannot be loaded at all.
  5. **An always-current edit right on sockets.** The right is stored at join; until P4-D7c keeps it current, a lowered or removed member's open socket keeps relaying edits.
- **Revisit when (confirmed by the architect, 2026-11-19):**
  - write p95 roughly doubles against the Phase 3 baseline, or database CPU becomes the bottleneck: move to 5b-2;
  - the pool runs out (requests wait for a connection, or 503s from the 2 s connection timeout appear): resize it (P4-D7b) or reduce queries per save;
  - Phase 5 adds event consumers: the revision insert could move out of the save transaction;
  - grant changes become frequent (lock waits appear): move to `access_rev`;
  - a requirement for a strict revoke appears (compliance): close the save window with `access_rev`;
  - the collaborator cap is raised well above 50: the full load grows with it.
- **Amendment (2026-11-20, approved by the architect in the 4e review): how the "roughly doubles" trigger is measured.** The text above is unchanged; this note says how its first trigger is checked.
  - **Choice:** the "write p95 roughly doubles" check is measured only with **same-session paired runs**: alternating A/B, 3 + 3, with A = the commit before the change and B = the commit after it, using the frozen load test's 60 s `writeLatencyMs.p95` at 100 and 400 writes/s; the median of each side is compared (B / A). A number stored from an earlier session is not used for this trigger.
  - **Why:** the absolute baseline drifts between sessions by more than the effect we want to see: the same 4a code (`007fa97`) measured 11.1 ms at 400 writes/s in its 4a session (`phase4-plan.md` 5.1) and 6.6 ms in the 4e session. A trigger against a stored number can therefore fire or miss by chance; in 4c it said 0.94x while the paired runs in 4e showed 1.59x. Pairing in one session cancels the drift, because both sides see the same machine state.
  - **Considered:** (a) compare against a stored baseline number, as first measured in 4a and used in 4c: one measurement session per check, but drift between sessions decides the result; (b) same-session paired runs (chosen): drift cancels, at the cost of running both commits.
  - **Tradeoff:** about 36 minutes per check (six load-group runs of about 6 minutes each), accepted because the check runs only at phase boundaries; it also needs the earlier commit to still build and deploy.
  - **Revisit when (confirmed by the architect, 2026-11-20):** the check must run more often than at phase boundaries (for example on every change), so 36 minutes no longer fits; or the measurement moves to a machine where drift between sessions is shown to be well below the effect being checked, so a stored baseline becomes reliable again.

## P4-D6. Domain events

**Affects:** FR5, NFR1, NFR2, AC6, P4-D1, P4-D5. **Status:** final (choice approved: 6a (i), 6b, 6c (i), 6d (i); every field explained back and confirmed by the architect, 2026-11-19).

- **Choice:**
  - **6a. Emission:** the Document aggregate collects events in a private list; a method that succeeds appends its event, a method that refuses appends nothing; `pullEvents()` returns the list and clears it.
  - **6b. The seven events:**

    | Event | Raised by | FR5 action |
    |---|---|---|
    | `DocumentCreated` | `Document.create` | created |
    | `DocumentSaved` | `save`, once per accepted save; names the revision number when P4-D4 recorded one | edited |
    | `CollaboratorAdded` | `share` to a new user | shared |
    | `CollaboratorLevelChanged` | `share` to an existing collaborator with a different level (old and new level) | shared |
    | `CollaboratorRemoved` | `unshare` by the owner, or leave; `removedBy` tells which | shared |
    | `DocumentRestored` | `restore` (`restoredFrom` and the new revision numbers) | rolled back |
    | `DocumentDeleted` | `delete` | (material, not named by FR5) |

    Not events: live `edit` deltas (not domain actions), refused actions, a re-grant at the same level (a no-op, P4-D3), and a separate `RevisionRecorded` (the revision is named by `DocumentSaved` or `DocumentRestored`).
  - **6c. Payload:** a frozen plain object with `type`, `docId`, `actorId`, `occurredAt` (the `now` passed into the method; the domain reads no clock) and the action's own small values (`version`, level, revision numbers, `removedBy`). **Collaborator events carry user ids, never emails.** No document text and no title. No event id in Phase 4.
  - **6d. Phase 4 use:** route and real-time handlers do not call `pullEvents()`; the Document instance lives for one request and its events go with it. Only the domain unit tests pull and check events.
- **Why:**
  - **FR5:** created, edited (as Saved), shared (three events) and rolled back (Restored) are each emitted by the method that performs the action; Deleted is added because deleting a document and its history is a material business action.
  - **NFR1, NFR2, AC6 (6a, 6c):** collecting on the aggregate needs no library, no global state and no clock; a test is `doc.save(...)` then `doc.pullEvents()` compared with plain values.
  - **`DocumentSaved`, not "Edited":** P4-D1 defines Save as the business term (the moment typing becomes the stored document); live typing is not an event.
  - **Ids only (6c):** text would make each `DocumentSaved` about 20 KB (about 4 MB/s at MVP) and put document text, and with emails personal data, into any future log or queue; a consumer that needs more reads it by id. Event volume at MVP is about 200 `DocumentSaved` per second (2,000 at 10x): small objects, never consumed in Phase 4, so the cost is negligible.
  - **No event id:** P4-D2 already passes time and ids into the domain as values, so an id could be passed in too; the reason there is none is that Phase 4 has no consumer that needs one (no de-duplication). Phase 5 adds it when it publishes.
  - **6d:** the worksheet says events are emitted but not consumed in Phase 4; not pulling them in handlers is the most literal reading and adds no placeholder code. Phase 5 adds the pull and publish.
  - **Votes (A/B/C):** collecting on the aggregate, frozen plain objects and not consuming 3-0; the lists differed only in names; `DocumentSaved` and `removedBy` came from review.
- **Considered:**
  - **6a:** (i) collected on the aggregate (chosen); (ii) a global emitter (`DomainEvents.raise`): hidden shared state, every test must reset it, and something must subscribe, close to consuming; (iii) methods return their events: explicit, but clutters every return and the caller can silently drop them.
  - **6b:** "Edited" (FR5's word; clashes with live typing); a separate `RevisionRecorded` (duplicates information in Saved and Restored); one generic `AccessChanged` instead of three collaborator events (fewer types; consumers must decode what happened).
  - **6c:** (i) ids and small values (chosen); (ii) include the content (no read for a consumer; about 20 KB per event, text in logs and queues); (iii) a class per event type (`instanceof`; seven classes for data that never changes).
  - **6d:** (i) not pulled (chosen); (ii) pulled and discarded (a placeholder line marking where Phase 5 hooks in); (iii) pulled and logged (a log is a kind of consumer; about 200 lines/s at MVP).
- **Tradeoff (confirmed by the architect, 2026-11-19):** Given up:
  1. **Events that always match what was stored.** An event is recorded when the domain accepts an action, before the database write. A save can pass the domain's `version` check and still lose the conditional write to a concurrent save (409), leaving a `DocumentSaved` for a save that never happened; the same applies to any action whose write then fails (for example a storage outage). Harmless in Phase 4 because nothing consumes events.
  2. **Self-contained events.** Events carry ids only, so a Phase 5 consumer that needs the text, the title or an email must read it.
  3. **De-duplication.** Without an event id, two identical events cannot be told apart.
  4. **Code that proves the events reach anyone.** In Phase 4 only unit tests see events; nothing at runtime shows they are emitted.
- **Revisit when (confirmed by the architect, 2026-11-19):**
  - Phase 5 wires consumers: publish only after the commit (for example an outbox written in the same transaction), add event ids, and pull events in the handlers;
  - a consumer needs data an event does not carry, often enough that the read per event costs too much;
  - events must be kept or replayed (audit, or Event Sourcing in Phase 6): they then need ids, a schema version and storage.

## P4-D7a. The domain folder and the second import rule

**Affects:** AC1, AC3, NFR1, NFR2, FR1, P3-D1 (the first import rule), P4-D3, P4-D7c. **Status:** final (choice approved: 7a-1 (i), 7a-2 (i), 7a-3 (i), 7a-4 (i), with two changes; every field explained back and confirmed by the architect, 2026-11-19). Implementation note: the scans read code identifiers and string literals with comments removed, proven by the mutation checks.

- **Choice:**
  - **7a-1. Folder:** `src/domain/`, one file per concept: `document.js`, `access-level.js` (the rights table), `title.js`, `revision.js`, `events.js`, `errors.js` (`DomainError` with a code).
  - **7a-2. The second import rule:** a file in `src/domain/` may require only relative paths that stay inside `src/domain/`. No libraries, no `node:` built-ins, and nothing from outside the folder (not `src/errors.js`, `src/ports/`, `src/log.js` or `src/ids.js`). The rule is one-way: anything may import the domain; the domain imports nothing from outside.
  - **7a-3. Banned globals:** domain code may not use `Date.now`, `new Date()` with no argument, `Math.random`, `process`, `console`, `fetch`, `setTimeout`, `setInterval`, `globalThis`, dynamic `import(`, or `require(` of anything non-relative.
    - **Amendment (2026-11-19, approved by the architect in the 4a review):** four Node globals that need no import are added to the list: `crypto` (for example `crypto.randomUUID()`, randomness), `performance` (`performance.now()`, a clock), `setImmediate` and `queueMicrotask` (scheduling). **Reason:** reviewer finding 2 in sub-phase 4a; same intent as 7a-3 (NFR2: no clock, randomness or scheduling reached through a global). None of them was used in the domain. The scan in `tests/unit/domain-boundary.test.js` checks them, with mutation checks. In the same review the `new Date()` pattern was widened to also catch `new Date;`, `(new Date)` and a bare `Date()` call (reviewer finding 1); that is the rule as written, not a change to it.
  - **7a-4. Tests:** a new file `tests/unit/domain-boundary.test.js` with four checks: (1) the import rule; (2) the banned globals; (3) a self-check that the scan really reads the domain files (it is not passing because it reads nothing); (4) **AC3:** the code in `src/http/` and `src/realtime/` contains no `ownerId` / `owner_id` and no level names. Each check gets a mutation check (break it on purpose, confirm the test fails, restore). No prior test file changes.
  - **Consequence of check (4) for input validation:** because `src/http/` may not contain level names, the share route cannot validate `level` itself; only the domain knows the levels. An unknown level (for example `"admin"`) is therefore a **domain-rule 400**, answered after 404 and 403, not an input-format 400. A non-member sending it gets 404 and an Editor gets 403. Carried to P4-D7c's status table.
- **Why:**
  - **AC1, NFR1:** the Phase 3 scan (`tests/unit/architecture.test.js`, P3-D1) already fails a library required outside `src/adapters/`, so a domain file requiring `pg` already fails; but `../errors`, `../ports/storage` or `node:crypto` pass it. The second rule closes that gap for the domain.
  - **No `node:` built-ins:** time and ids already enter as values (P4-D2, P4-D6), so nothing needs `node:crypto`; allowing built-ins would need a line drawn built-in by built-in, and `node:fs`, `node:net` and `node:crypto` are how I/O and randomness would enter.
  - **Nothing from `src/errors.js`:** the domain has its own `DomainError`; the web layer maps it to HTTP (P4-D7c). This answers the must-cover item "domain errors map to HTTP without the domain importing `src/errors.js`".
  - **NFR2, P4-D6 (7a-3):** NFR1 can be met to the letter ("zero imports") while the domain reads the clock, randomness or the environment through globals that need no import, which breaks plain-value tests. `import(` was the known limit of the Phase 3 scan, and `globalThis` reaches every other global, so both are banned.
  - **FR1 (7a-1):** one file per P4-D1 term, so the folder reads like the ubiquitous language and the rights table has its own file.
  - **7a-4:** a new file changes no prior test. `tests/unit/` is Phase 3 code (not frozen by the AC4 guard, which covers the Phase 1-2 folders), but changing it needs approval; a new file needs none. Today `src/http/` and `src/realtime/` hold 7 owner references, which Phase 4 moves into the domain.
  - **No build change:** the Dockerfile copies all of `src/`, so `src/domain/` needs no new `COPY` (the Phase 3 trap was a new top-level folder).
  - **Votes (A/B/C):** `src/domain/` and relative-only imports 3-0; one file per concept 2-1 (C: two files); a new test file 1-2 (B and C: extend `architecture.test.js`), chosen by the architect; the AC3 text check came from B; the banned globals came from review.
- **Considered:**
  - **7a-1:** (i) one file per concept (chosen); (ii) two files, `document.js` and `errors.js` (fewer files; Document grows to several hundred lines and the rights table hides inside it).
  - **7a-2:** (i) relative imports inside the folder only (chosen); (ii) also `node:` built-ins (NFR1 names "libraries"; opens a door to I/O and randomness); (iii) also `src/errors.js` (reuses HTTP-flavoured errors; ruled out by the must-cover list).
  - **7a-3:** (i) scan for banned globals (chosen); (ii) imports only (simpler; the clock and randomness slip in unseen).
  - **7a-4:** (i) a new test file (chosen); (ii) extend `architecture.test.js` (all import rules in one file; changes a Phase 3 test).
  - **Unknown level:** a domain-rule 400 (chosen, forced by check (4)); an input-format 400 in the route (the route would need the level names, breaking check (4)).
- **Tradeoff (confirmed by the architect, 2026-11-19):** Given up:
  1. **A complete proof.** Both scans read text: a forbidden name built at run time (a computed `require`, a global reached through an alias) is not seen. The limit is written in the test file, as in Phase 3.
  2. **A behavioural AC3 test from the scan.** Check (4) is a heuristic: a permission rule written without the words `ownerId`, `owner_id` or a level name passes it. The real proof of AC3 is the API tests of the P4-D3 status table (P4-D7d).
  3. **Early input checks on `level`.** An unknown level is answered only after the membership and right checks, so a request with both a bad level and no right gets 403 or 404, not 400.
  4. **Convenience inside the domain.** No `node:` helpers (for example `node:assert`), no logging, and no clock; everything comes in as values.
  5. **One file for all import rules.** The library rule stays in `architecture.test.js` and the domain rule is in a new file, so the boundary rules are in two places.
- **Revisit when (confirmed by the architect, 2026-11-19):**
  - the domain needs something only a built-in provides (for example hashing): pass it in as a value or a function first; allow that one built-in only by a recorded decision;
  - Phase 5 adds input validators: `level` format checks may move earlier, with the level list passed to them from the domain;
  - the AC3 heuristic produces false alarms (an innocent word) or misses a rule found in review: refine the word list or replace it with a structural check;
  - another layer gets its own import rule (Phase 5 use cases): merge the rules into one test file.

## P4-D7b. Storage port, schema 005 and existing documents

**Affects:** FR2, FR3, FR4, AC2, AC5, AC7, P3-B, P4-D2, P4-D3, P4-D4, P4-D5, P4-D7d. **Status:** final (choice approved: 7b-1 (i), 7b-2 L1, 7b-3 with user deletion (i), 7b-4 (i), 7b-5 (ii), with four changes; every field explained back and confirmed by the architect, 2026-11-19).

- **Choice:**
  - **7b-1. A plain-data port.** Repositories take and return plain data; they never import the domain. The handler builds the Document with `Document.load(state)` (P4-D2's one construction path) and passes plain values back. Methods (`src/ports/storage.js`, both implementations):
    - `documents.create({ id, title, ownerId, now })`: a new empty document, `version` 1.
    - `documents.load(id)`: the row, its grants and the revision summary (`lastRevisionNumber`, `lastRevisionAt`, `lastRevisionVersion`, `lastSavedBy`) in one query, or null.
    - `documents.saveContent({ id, expectedVersion, content, savedBy, now, revisions })`: the conditional write plus 0-2 revision rows (7b-4); returns the new row, or null when `version` no longer matches or the document is gone.
    - `documents.changeAccess(id, decide)`: runs `decide(state)` (the domain call) under the row lock and writes the grant change it returns (P4-D5 5c).
    - `documents.delete(id)`: deletes the document; grants and revisions go with it (P4-D4 4d).
    - `documents.listForUser(userId)`: summaries (7b-2).
    - `documents.listAccess(id)`: grants with emails, for the owner's access list.
    - `revisions.list(docId)` (no content) and `revisions.get(docId, number)`.
    - `users.findByEmail(email)`.
    - The owner-conditioned `findOne`, `updateWhere`, `deleteWhere` and `list(where)` are **replaced**: the rules move into the domain, so the conditions go. This changes the Phase 3 contract test file `tests/contract/documents.contract.js`, which goes to P4-D7d for approval.
  - **7b-2. The list (L1):** a summary query returning `id`, `title`, `updatedAt` for documents the user owns or holds a grant on, newest first. A contract test on both implementations asserts that the list equals exactly the documents where `canRead` is true.
  - **7b-3. Schema 005** (one migration, one transaction):
    - `document_access`: `document_id` (cascade on document delete), `user_id` (cascade on user delete), `level` (CHECK `editor` / `viewer`), `granted_at`; primary key (document, user) (the database guard for duplicate grants); index on `user_id`.
    - `revisions`: `document_id` (cascade on document delete), `number`, `content`, `saved_by` (SET NULL on user delete), `kind` (CHECK `baseline` / `checkpoint` / `before_restore` / `restore`), `restored_from`, `doc_version`, `created_at`; primary key (document, number).
    - `documents` gains `last_saved_by` (SET NULL on user delete), `last_revision_number`, `last_revision_at`, `last_revision_version`.
    - **The title rule, identical in the domain and the database:** a title is stored trimmed and is 1 to 200 **code points** long. "Trimmed" uses one explicit character set: the characters JavaScript's `trim()` removes (tab, line feed, vertical tab, form feed, carriage return, space, U+00A0, U+1680, U+2000-U+200A, U+2028, U+2029, U+202F, U+205F, U+3000, U+FEFF). The domain counts code points (`[...title].length`, not `.length`, which counts UTF-16 units: an emoji is 2) and trims with that set written as a constant. The database uses `char_length` (code points in a UTF-8 database) and `btrim(title, <the same set>)`. CHECK: `title = btrim(title, <set>) AND char_length(title) BETWEEN 1 AND 200`. The migration first runs the same expression as a pre-check and stops with a clear message if any title fails it, changing nothing. 200 is confirmed in P4-D7c.
    - **Backfill:** every document with `version > 1` gets revision 1, kind `baseline`, holding its current text, saved by its owner, with its `version` and `updated_at` as the time; version-1 documents are empty and get none (P4-D4). `last_saved_by` is set to the owner, and the summary columns to the baseline (or null).
    - **User deletion (i):** the README "Removing a user" runbook keeps deleting the owner's documents first; its text is updated to say that collaborators lose those documents too. Grants cascade and revision authorship becomes null, so deleting a collaborator no longer fails.
    - `scripts/wipe-data.sh` adds `document_access` and `revisions` to its TRUNCATE.
  - **7b-4. Atomic save in one statement:** `saveContent` is one SQL statement: a CTE runs the conditional `UPDATE ... WHERE id = $id AND version = $expected RETURNING`, then inserts the revision rows only from the updated row. A 409 leaves no revision. `RETURNING` gives the **new** values, so the replaced text for a P4-D4 checkpoint comes in as a parameter from the loaded Document; the `version` condition guarantees it is still the stored text (every content change adds 1 to `version`). `changeAccess` uses a real transaction: `BEGIN`, `SELECT ... FOR UPDATE`, load the grants, call `decide`, write, `COMMIT`. The in-memory fake behaves the same; a contract test sends two concurrent shares at 49 collaborators and expects exactly one to succeed.
  - **7b-5. Pool:** 20 connections per replica (40 for two). The README gets the formula `replicas x pool + about 10 reserved (backup, migrations, psql) <= max_connections` (Postgres default 100, unchanged). A new additive gauge `db_pool_waiting` (requests waiting for a connection); its contract details are in P4-D7c.
  - **Tests:** a domain unit test and a Postgres test share one case table for titles (an emoji at the 200 limit, a title of only U+3000 or U+00A0, leading and trailing non-ASCII whitespace) and must agree case by case.
- **Why:**
  - **7b-1:** the adapter, the fake and the contract tests stay plain-value and free of the domain (one-way dependency, P4-D7a); Phase 5's use cases later take over the glue the handler holds. 3-0 in the proposals.
  - **7b-2, FR4:** L1 reads three columns per document and never loads content; a bad row fails only when opened (P4-D2 Tradeoff 1). Its cost is a second copy of the read rule ("owner or has a grant") in SQL; the list-equals-`canRead` contract test catches drift.
  - **7b-3, AC2 and P4-D2:** with one construction path, a stored title that the database accepts but the domain rejects would make that document unloadable. JavaScript and Postgres differ on both counting (UTF-16 units vs code points) and trimming (`trim()` vs `btrim`'s default of spaces only), so the rule is defined once (code points, one explicit set) and written identically in both. The JavaScript `trim()` set is chosen because Phase 2/3 already stored titles trimmed with `trim()`, so existing titles pass. Dev database on 2026-11-19: 1 document, 0 titles over 200.
  - **Cascades (P4-D3 Tradeoff 3):** today only `sessions` cascades from `users`; without the new cascade and SET NULL, deleting a collaborator would fail. Owner documents are still deleted explicitly by the runbook, never by a silent cascade.
  - **7b-4, Performance:** one statement keeps a save at two round trips (load, write) and holds a pooled connection for one statement; an explicit transaction would be four to five round trips on the hottest path. Grant changes are rare, so their transaction costs nothing that matters.
  - **7b-5, P4-D5:** by Little's law at about 2 ms per query (not measured), 10x needs about 16 busy connections: 80% of today's 20, about 40% of 40. `db_pool_waiting` signals P4-D5's "pool runs out" before the 503s from the 2 s connection timeout.
  - **Existing documents:** every one has an owner (`owner_id` NOT NULL since 002), so no ownerless case exists; the migration runner (`scripts/init-schema.js`) wraps each migration in a transaction, so a failed pre-check changes nothing.
- **Considered:**
  - **7b-1:** (i) plain-data port (chosen); (ii) repositories return and accept Documents (thinner handlers; the adapter, fake and contract tests depend on domain classes).
  - **7b-2:** L1 summary query (chosen); L2 build every Document and filter with `canRead` (one read rule; loads all content, one bad row fails the list); L3 as L2 but skip bad rows (hides broken data).
  - **Title rule:** one rule in code points with one explicit set (chosen); JavaScript `.length` and `trim()` with Postgres defaults (the mismatch that can make a document unloadable); ASCII-only trimming (simpler set; titles of only U+00A0 or U+3000 would become valid, unlike Phase 2/3).
  - **User deletion:** (i) keep the runbook rule (chosen); (ii) cascade documents on owner delete (one-line runbook; one `DELETE FROM users` silently erases documents others are working on).
  - **7b-4:** (i) one-statement CTE (chosen); (ii) explicit transaction for saves (four to five round trips, a connection held across them).
  - **7b-5:** (i) keep 10 (enough for MVP, 80% at 10x); (ii) 20 per replica, formula, gauge (chosen); (iii) set from the environment (one more setting nobody needs yet).
- **Tradeoff (confirmed by the architect, 2026-11-19):** Given up:
  1. **One home for the read rule.** The list query holds a second copy of "owner or has a grant"; only the contract test keeps the two in step.
  2. **Thin handlers.** Until Phase 5, handlers carry the glue: load, build the Document, call the domain, write the result.
  3. **Unchanged Phase 3 contract tests.** `tests/contract/documents.contract.js` changes because the old methods are replaced (P4-D7d).
  4. **A simple title rule.** The title rule lives in two places with an explicit character set and code-point counting; changing it means a code change, a migration and the shared test table (adds to P4-D2 Tradeoff 5).
  5. **Shared documents surviving their owner.** Removing an owner still removes the document for every collaborator, and a removed user's revisions lose their author (null).
  6. **Connections.** 40 connections are held open by the app, and every new replica adds 20 against `max_connections`.
  7. **A proven write pattern.** The one-statement save is a SQL pattern not yet tried on this schema; the contract tests must prove that a 409 leaves no revision.
- **Revisit when (confirmed by the architect, 2026-11-19):**
  - the list-equals-`canRead` test catches a drift, or the list needs more than summaries (for example a "shared with me" section): reconsider L2 or a list built from the domain;
  - Phase 5 adds use cases: the glue moves out of the handlers;
  - `db_pool_waiting` is above zero for more than short bursts, or `replicas x pool` approaches `max_connections` (more replicas): resize, or add a connection pooler (for example PgBouncer);
  - the title rule must change (length, characters): change domain, migration and the shared test table together;
  - the market moves to B2B, or users ask to keep shared documents after an owner leaves: ownership transfer instead of deletion;
  - an audit needs the author of revisions after the user is deleted: keep a tombstone instead of null.

## P4-D7c. Routes, contract changes, client rules, sockets and UI

**Affects:** FR2, FR3, FR4, AC3, AC4, AC5, AC7, C1-C15, R1-R6, P4-D2, P4-D3, P4-D4, P4-D5, P4-D7a, P4-D7b. **Status:** final (choice approved: 7c-1 to 7c-9, with 7c-6 (i) for the normal case and option (b) with Redis down, plus three changes; every field explained back and confirmed by the architect, 2026-11-19).

- **Choice:**
  - **7c-1. Existing routes, same shapes, new meaning (contract changes):**
    - `GET /api/docs`: also lists documents shared with the caller (P4-D7b L1); shape unchanged.
    - `GET /api/docs/:id`: any member may read; a non-member still gets 404 (C3).
    - `PUT /api/docs/:id`: Owner and Editor; a Viewer gets **403** `{ "error": "Forbidden" }`; the version/409 rule unchanged.
    - `DELETE /api/docs/:id`: Owner only; other members get **403**.
    - `POST /api/docs`: a title over **200 code points** (P4-D7b's rule) gets **400** `{ "error": "Title is too long" }`; "Title is required" unchanged.
  - **7c-2. New routes:**
    - `GET /api/docs/:id/access/me` -> `{ "level": "owner" | "editor" | "viewer" }`, any member. Forced: the frozen `tests/api/crud.test.js` asserts the exact keys of the document and list shapes, so the caller's level cannot be added to them.
    - `GET /api/docs/:id/access` (owner) -> `[{ userId, email, level, grantedAt }]`.
    - `PUT /api/docs/:id/access` `{ email, level }` (owner): grant or change a level.
    - `DELETE /api/docs/:id/access/:userId` (owner): remove; `DELETE /api/docs/:id/access/me` (members): leave.
    - `GET /api/docs/:id/revisions` (Owner, Editor) -> `[{ number, kind, restoredFrom, docVersion, createdAt, byMe }]`: no emails (P4-D3: collaborators do not see each other's emails); `byMe` says only whether the caller saved it.
    - `GET /api/docs/:id/revisions/:n` -> the same fields plus `content`.
    - `POST /api/docs/:id/revisions/:n/restore` `{ version }` -> the document shape, or 409 when stale (P4-D4 4b). **A restore broadcasts the same `saved { docId, version, hash }` message as a PUT**, so R6b fires in other tabs. *(Amended 2026-11-19, see the amendment note below: a restore's `saved` also carries `restored: true`.)*
    - Sharing to an email with no account: domain-rule **400** `{ "error": "No account with that email" }`, answered only after 404 and 403, so only the document's owner can probe.
  - **7c-3. Domain errors to HTTP:** `route()` passes a `DomainError` through instead of turning it into a 503; `error-mapper.js` maps its code with one table (the web layer imports `src/domain/errors.js`, never the reverse). Existing error texts stay byte-identical. Status table:

    | Code (domain) | Status and body |
    |---|---|
    | not a member | 404, the existing body |
    | no right | 403 `{ "error": "Forbidden" }` |
    | a domain rule (share with the owner, the cap of 50, the owner leaving, unknown level, no account with that email, title too long on create) | 400 with its own message |
    | stale version | 409, the existing body |
    | `limit_reached` | the existing 503, `kind=storage` |
    | `invalid_stored_state` | 500 (7c-4) |

    Order: `401 -> 503 -> 401 -> 400 (input format: id, body types) -> 404 (not a member) -> 403 (member without the right) -> 400 (domain rule) -> 409 -> 503 (version limit)`.
  - **7c-4. A stored row that breaks an invariant:** 500 `{ "error": "Internal error" }`, logged with the document id and counted as `kind="invariant"`. The domain's `load` raises its own code, `invalid_stored_state`, separate from a create-time 400.
  - **7c-5. Email probing:** an nginx rate limit on `PUT /api/docs/*/access`, keyed by the session cookie (about 10 per minute, burst 10), answered with 429. The stack test uses a small burst to stay short.
  - **7c-6. Open sockets (normal case, approved):** one new gateway method, `disconnectFromDoc(docId, userId?)`, in the port and both implementations, sent to every replica through the Redis fan-out (like `disconnectSession`). Without `userId` it disconnects everyone on the document. It is called on: a level change (lowered or raised), a removal, a leave (the leaver's other tabs), and a document delete (every socket on it). The client reconnects and joins again by itself; join decides again (a removed member gets `not_found`, so no real-time; a changed level is stored anew), and the page asks `access/me` again (R9, after this server-initiated disconnect; see the amendment). No new client message.
  - **7c-6. Redis down (option (b)):** the fan-out reaches only the local replica, so on other replicas a removed member's socket keeps **receiving** live typing (a read leak) and a lowered member's socket keeps relaying edits, until it reconnects. The existing session sweep (every `SESSION_SWEEP_MS`, default 60000 ms, `server.js:26`, scheduled at `server.js:92`; one batched lookup per replica) gets a second batched lookup of the current level for every (user, document) pair joined on that replica, and disconnects every connection whose level is gone or different. If the lookup fails, nobody is disconnected (P2-D3c). This needs `localConnections()` to also return each connection's `userId` and joined documents (a port change, both implementations).
  - **7c-7. Client rules (`public/doc.html`):**
    - **R6b:** a tab with no unsaved typing that gets `saved` with an unknown hash re-reads the document (GET).
    - **R7 (403 on save):** banner "You can no longer edit this document", autosave stops, the text stays on screen, the page becomes read-only.
    - **R8 (404 on save):** banner "This document is no longer available to you", autosave stops, the text stays on screen to copy.
    - **R9 (Viewer mode):** on load and after each rejoin the page asks `access/me`; for a Viewer the content is read-only with no autosave, and remote edits still apply (R1). *(Amended 2026-11-19, see below: on load and after a server-initiated disconnect only; if `access/me` fails the page keeps its current mode.)*
  - **Amendment (2026-11-19, approved by the architect in P4-D7d 7d-6, 7d-7 and the R9 fallback).** Reason: two frozen Phase 2 tests conflict with rules approved here.
    - **Contract change (additive, socket message `saved`):** a restore broadcasts `saved { docId, version, hash, restored: true }`; a PUT's `saved` stays exactly `{ docId, version, hash }` (pinned by the frozen `tests/api/realtime.test.js:72`). R6b re-reads only when `restored` is true; R6 is unchanged for a PUT's `saved` (pinned by the frozen `tests/api/ui-realtime.test.js` test (d)). R6b therefore no longer repairs a tab that missed deltas, only a tab that missed a restore.
    - **R9 timing:** the page asks `access/me` on load (before joining) and after a **server-initiated** disconnect only (`reason === 'io server disconnect'`, the path `public/doc.html:507` already takes for logout), which is how `disconnectFromDoc` and the sweep disconnect (7c-6). It does not ask after a network drop: the frozen `tests/api/ui-realtime.test.js` test (e) expects no GET from a dirty tab across a client-side reconnect, and the join ack cannot carry the level (frozen tests assert it equals `{ ok: true }`). A level changed during a network drop is still caught by join (edits dropped) and by R7 on the next save.
    - **R9 fallback (production behaviour):** if `access/me` fails (503 during a database outage, or a network error), the page keeps its current mode (on first load: editable); a 401 still goes to login. Reason: P2-D3c, a database outage must not end editing; acceptable because the server checks the right on every PUT and R7 handles the 403.
  - **7c-8. UI:** two new pages, `public/share.html` (owner: access list, grant, change, remove) and `public/history.html` (Owner and Editor: revision list, view, restore), linked from `doc.html`. `doc.html` gains only R6b, R7-R9 and the links; its new code must tolerate the fake DOM (`getElementById` returning nothing for unknown elements).
  - **7c-9. Metrics (additive, `/metrics/prometheus` only):** `doc_save_conflicts_total{shared="true"|"false"}` (409s; the CRDT trigger, P4-D4) and the gauge `db_pool_waiting` (P4-D7b). The `/metrics` JSON is unchanged: the frozen `tests/api/observability.test.js:87-89` asserts its exact keys (`instance`, `latencyMs`, `requests`, `uptimeSeconds` and their sub-keys), so it cannot take new fields. `app_errors_total` gains the label value `kind="invariant"` (7c-4).
- **Why:**
  - **FR2, AC4:** the shared routes and the Editor's PUT let two users co-edit; the existing channel carries their typing (P4-D4 4e).
  - **FR3, AC5:** the revision routes list, read and restore; restore broadcasts `saved`, so other tabs learn of it through R6b.
  - **FR4, AC3:** every route asks the domain; the only mapping in the web layer is from error code to status (7c-3), which also answers the must-cover "domain errors map to HTTP without the domain importing `src/errors.js`".
  - **The frozen tests decide two shapes:** `crud.test.js` fixes the document and list keys (hence `access/me`), and `observability.test.js` fixes the `/metrics` JSON keys (hence Prometheus only). Checked in the code on 2026-11-19.
  - **7c-4:** a broken stored row is our fault, not the client's, so not 400; 503 would make the client retry a document that will never load; 404 would hide corrupt data.
  - **7c-5 (P4-D3 Tradeoff 1):** the same nginx pattern as the login limit; one shared limit across replicas.
  - **7c-6 normal case:** reuses the reconnect and join path that already exists (`doc.html:486-510`) and the fan-out pattern of `disconnectSession`; one decision point (join) for every access change, including a delete and a leave.
  - **7c-6 Redis down, option (b):** it bounds both leaks to at most 60 s always, whatever the cause of a missed fan-out message (outage, a dropped publish), and needs no "Redis is back" signal. Cost: one extra batched query per replica per minute (2 per minute for two replicas), whose size grows with joined pairs (about 1,000 at MVP, 10,000 at 10x, a primary-key lookup).
  - **7c-7:** today a 403 or 404 on save shows only `alert('Save failed (403)')`; R7 and R8 keep the draft and say why. R9 keeps a Viewer from typing into a page that can never save.
  - **7c-8:** keeps most new UI code out from under the frozen fake DOM; each page has one purpose and one right.
  - **Votes (A/B/C):** shapes unchanged and the error table 3-0; disconnect and rejoin from B; separate pages from B; panels (A, C) not chosen; the read leak with Redis down and the shape constraints were found in review.
- **Considered:**
  - **7c-3:** (i) one mapping table (chosen); (ii) each handler catches and maps (five or more copies; breaks the Phase 3 test that handlers write no error statuses).
  - **7c-4:** (i) 500 with `kind="invariant"` (chosen); (ii) 503 (endless retries); (iii) 404 (hides corrupt data).
  - **7c-5:** (i) nginx limit (chosen); (ii) a counter in the app (a separate limit per replica); (iii) no limit.
  - **7c-6 normal case:** (i) disconnect and rejoin (chosen); (ii) an `access_changed` message and an in-place update (one more message, more client code); (iii) leave the room only (no handling of a lowered level).
  - **7c-6 Redis down:** (a) when Redis comes back, each replica re-checks its sockets once (no steady cost; needs a "fan-out restored" signal from the adapter, a port change, and does not cover a single dropped publish); (b) the 60 s sweep re-checks with one batched lookup per replica (chosen); (c) accept and record (the leak lasts until reconnect, which may be hours).
  - **7c-7:** R7-R9 (chosen); keep the alert (crude, no read-only mode).
  - **7c-8:** (i) two pages (chosen); (ii) panels inside `doc.html` (more code under the frozen fake DOM); (iii) API only (users cannot share in practice).
  - **7c-9:** Prometheus only (chosen); both endpoints (breaks the frozen JSON test); no conflict counter (the CRDT trigger has no data).
- **Tradeoff (confirmed by the architect, 2026-11-19):** Given up:
  1. **The Phase 1-3 meaning of the existing routes.** List and GET now include shared documents, PUT and DELETE can answer 403, and POST can answer "Title is too long"; shapes are kept, behaviour is not.
  2. **One request per page load.** The caller's level needs `access/me` on load and after every rejoin, because the frozen tests fix the document shape.
  3. **Full protection against email probing.** About 10 checks per minute per session remain possible.
  4. **Uninterrupted live editing on access changes.** Every access change briefly disconnects the affected sockets (all of them on a delete); a lowered member with unsaved typing gets 403 on the next save (R7, text kept).
  5. **A strict live revoke with Redis down.** With option (b), a removed member may keep receiving live typing, and a lowered member keep relaying edits, for up to 60 s; the PUT stays guarded, so nothing is stored.
  6. **Who wrote what.** Editors see only "mine" or "not mine" in history, never names or emails.
  7. **A small UI.** Two more pages to keep working, and `doc.html` JavaScript grows under the frozen fake DOM.
  8. **A self-healing document.** A row that breaks an invariant answers 500 until someone repairs it.
  9. **Metrics in one place.** The new metrics are only in Prometheus, not in the `/metrics` JSON.
- **Revisit when (confirmed by the architect, 2026-11-19):**
  - Phase 5 adds DTOs and input validators: the 400 classes and bodies may be reorganised, and `level` checked earlier;
  - the list needs the caller's level or a "shared with me" marker: a new list route, since the frozen shape cannot change;
  - real users hit the 429, or probing is seen despite the limit;
  - the sweep's batched lookup grows slow (many joined pairs), or reconnect bursts after access changes show in the metrics: move to a push-only design with option (a) as the fallback;
  - users ask to see who edited what: reopen the P4-D3 privacy choice;
  - the frozen Phase 1-2 tests are retired or their baseline moves: put the level into the GET response;
  - `doc_save_conflicts_total{shared="true"}` shows collisions are common: P4-D4's CRDT trigger.

## P4-D7d. Prior tests and the AC4 guard

**Affects:** AC7 (and AC1-AC6 through the proof table), P3-C (the AC4 guard), P4-D4 4c, P4-D7c (R6b, R9). **Status:** final (choice approved: 7d-1 (i), 7d-2 (i), 7d-3 (i), 7d-4, 7d-5 (c), 7d-6 (α), 7d-7 (i) and the R9 fallback as production behaviour; every field explained back and confirmed by the architect, 2026-11-19). 7d-6 and 7d-7 amend P4-D4 4c and P4-D7c, each with a dated amendment note.

- **Choice:**
  - **7d-1. Frozen Phase 1-2 files:** none changes. The guard `tests/unit/prior-tests-unchanged.test.js` and its baseline `296990d` stay. Phase 4 stays compatible whenever no grant exists, and its tests live in new files. If the full run shows that a frozen file truly must change, that one file comes to the architect as its own recorded decision; no exception mechanism is built in advance.
  - **7d-2. Phase 3 tests that change** (not frozen, changed with approval), edited in place with a written mapping "old claim -> the test that now proves it", the diff shown per sub-phase; no claim is dropped, only moved:

    | File | Tests | Why it changes |
    |---|---|---|
    | `tests/contract/documents.contract.js` | 10 | its methods are replaced (P4-D7b) |
    | `tests/unit/handlers-docs.test.js` | 8 | handlers call the domain; the 2147483647 answers keep their meaning, the rule moves to domain tests |
    | `tests/unit/realtime-handlers.test.js` | 9 | join asks the domain, edits check the stored right, the sweep also checks access |
    | `tests/fakes/memory-storage.js`, `tests/fakes/memory-realtime.js` | - | test doubles implementing the new port methods |

  - **7d-3. A second guard,** new file `tests/unit/phase3-tests-unchanged.test.js`: the Phase 3 test files are frozen against `d651e63` except an explicit allow-list (the 7d-2 files, each with its reason; the allow-list is part of the approval). A second check fails if any test file contains `.skip`, `{ skip`, `.todo` or `.only`. The Phase 3 guard is not touched.
  - **7d-4. AC proof (all new files):**

    | AC | Proof |
    |---|---|
    | AC1 | `tests/unit/domain-boundary.test.js` (P4-D7a) |
    | AC2 | domain unit tests for every invariant; the shared title table against Postgres (P4-D7b) |
    | AC3 | API tests of the full P4-D3 rights table and the status order; the text check (P4-D7a) |
    | AC4 | a new test: two **different** users (owner and Editor, signed in through the fake WorkOS) co-edit live through nginx across both replicas, including a collision that gets 409 (the frozen tests used two tabs of one user) |
    | AC5 | API tests: list, read, restore (`before_restore`, stale restore 409, other tabs informed) |
    | AC6 | the domain unit suite; NFR3: one assertion that the domain test file runs in under 1 s |
    | AC7 | the full `npm test` passes, both guards pass, no skips |

    New stack tests also cover the share rate limit, disconnect on a level change, leave and delete, and the Redis-down sweep (the test stack sweeps every 2 s, `tests/helpers/compose.js:34`, so no frozen file changes).
  - **7d-5. The runner (option (c)):** (a) **count floors**: `tests/run.js` reads each group's node:test summary (`# tests`, `# pass`, `# fail`, `# skipped`, `# todo`) and fails the run when a group's count is below its floor in a committed file `tests/test-counts.json` (Phase 3 baseline: unit 77, docs 2, api 89, load 3, stack 30), or when any group reports a failure, a skip or a todo; the floors only rise (Phase 4 raises them at its end); (b) **freeze the runner**: `tests/run.js` and the `scripts` of `package.json` are added to the 7d-3 guard against `d651e63`, changed only through the allow-list; (c) **both (chosen)**: (b) makes every runner change visible, (a) catches the effect of an approved change that still drops tests. The Phase 4 change to `tests/run.js` that adds (a) is itself on the allow-list.
  - **7d-6. R6b against the frozen test (option (α)):** the frozen `tests/api/ui-realtime.test.js` test (d) asserts that a clean tab **ignores** `saved` with a hash not in its lineage (it keeps showing "x"), which is R6's Phase 2 rule; R6b as approved in P4-D4 4c (re-read on any unknown hash) makes that test fail. The frozen `tests/api/realtime.test.js:72` also asserts the exact payload of a PUT's `saved` (`{ docId, version, hash }`). Options: (α) a restore broadcasts `saved { docId, version, hash, restored: true }`; a PUT's `saved` is unchanged; R6b re-reads only when `restored` is true, and R6 is unchanged otherwise; (β) change frozen test (d) (its own decision under 7d-1); (γ) a separate `restored` socket message (the option rejected in P4-D4 4c). **(α) is chosen and recorded as an additive contract change to the `saved` socket message** (P4-D7c amendment).
  - **7d-7. R9 timing against the frozen test (option (i)):** the frozen test (e) counts every GET of a dirty tab across a client-side reconnect and expects none; R9 as approved in P4-D7c ("after each rejoin the page asks `access/me`") adds one. The join ack cannot carry the level either: frozen tests assert it equals exactly `{ ok: true }`. Options: (i) the page asks `access/me` on load (before joining) and after a **server-initiated** disconnect only (`reason === 'io server disconnect'`, the path `doc.html:507` already takes for logout), which is exactly how `disconnectFromDoc` and the sweep disconnect; after a network drop it does not ask, and a level changed meanwhile is caught by join (edits dropped) and by R7 on the next save; (ii) change frozen test (e). **(i) is chosen** (P4-D7c amendment).
  - **R9 fallback (point 1 of the architect's review):** if `access/me` fails (503 during a database outage, or a network error), the page keeps its current mode (on first load: editable); a 401 keeps today's go-to-login rule. This is **production behaviour, not needed by the frozen tests**: in those tests `access/me` reaches the real API and succeeds. The reason is P2-D3c: a database outage must not end editing, and saves already keep the draft and retry. It is acceptable because the server enforces the right on every PUT and R7 handles the 403.
- **Why:**
  - **AC7:** no frozen file changes, and the guard is the proof; sharing only changes behaviour when a grant exists, and no frozen test creates one (checked 2026-11-19: ownership, real-time, UI, title and wipe tests). New behaviour gets new files.
  - **Two frozen tests constrain the client rules:** test (d) pins R6 (ignore an unknown hash) and test (e) pins "no GET while dirty"; the join ack and the PUT `saved` payload are pinned to exact shapes. 7d-6 (α) and 7d-7 (i) keep every one of them true without touching the frozen file.
  - **7d-2, 7d-3:** "prior tests change only with approval" becomes a failing test instead of a review habit; the mapping keeps every Phase 3 claim proven somewhere.
  - **7d-5:** the known Phase 3 gap (`phase3-summary.md` section 5): nothing guards the runner, so a change that skips a group or a glob that matches nothing is caught only by review, and Phase 4 touches the runner. Counts are read from node:test's own summary, so a file that crashes before registering tests also lowers the count.
  - **AC4 proof:** the worksheet's AC4 says two different users; the frozen tests prove only two tabs of one user.
  - **Votes (A/B/C):** change no frozen file and keep the baseline 3-0; new files 3-0; the second guard, the runner floors and the two frozen-test conflicts came from review.
- **Considered:**
  - **7d-1:** (i) change none (chosen); (ii) an exception list in the guard now (ready if needed; invites exceptions); (iii) move the baseline (weakens AC7; rejected 3-0).
  - **7d-2:** (i) edit in place with a mapping (chosen); (ii) keep the old port methods so the tests run unchanged (dead code kept for tests).
  - **7d-3:** (i) a second guard with an allow-list and a skip check (chosen); (ii) review only.
  - **7d-5:** (a) count floors (the check lives in the runner it guards); (b) freeze the runner (does not catch an approved change that still drops tests); (c) both (chosen).
  - **7d-6:** (α) a `restored` flag on a restore's `saved` (chosen); (β) change frozen test (d); (γ) a separate `restored` message.
  - **7d-7:** (i) ask `access/me` only on load and after a server-initiated disconnect (chosen); (ii) change frozen test (e).
- **Tradeoff (confirmed by the architect, 2026-11-19):** Given up:
  1. **Freedom in client rules.** Frozen Phase 2 tests pin R6 and "no GET while dirty", so R6b and R9 are narrower than first approved: R6b reacts only to restores, and R9 refreshes the level only on load and after a server-initiated disconnect (a level changed during a network drop is caught by join and R7, not by R9).
  2. **R6b no longer repairs a tab that missed deltas, only a tab that missed a restore.** A tab that silently missed deltas still resyncs at the next mismatched delta (R2), as in Phase 2/3.
  3. **One message shape.** A restore's `saved` carries `restored: true`, which a PUT's does not: an additive change to the socket contract.
  4. **Phase 3 tests as written.** Three Phase 3 test files and two fakes change; only the mapping shows that every claim is still proven.
  5. **Two guards and a floors file to maintain.** Every approved change to a Phase 3 test, `tests/run.js` or the `package.json` scripts means an allow-list entry (including Phase 4's own change that adds the floors), and the floors must be raised at the end of each phase.
  6. **Full-run time.** The new stack tests (an estimated 5-20 s each) likely push `npm test` past 20 minutes; P3-A comes back to the architect with the per-group table when it does.
  7. **A strict R9 on a failing `access/me`.** If the check fails (database outage, network error), the page keeps its current mode, so a just-lowered member may still type locally; the server's 403 and R7 stop the save.
- **Revisit when (confirmed by the architect, 2026-11-19):**
  - the full run shows a frozen file that truly must change: that file comes as its own decision;
  - Phase 5 starts: the Phase 4 tests are frozen in turn (a new baseline commit), and the allow-lists are emptied;
  - the frozen Phase 1-2 tests are retired or re-baselined: R6b and R9 can be widened back (re-read on any unknown hash, refresh after every rejoin);
  - the full run passes 20 minutes: bring P3-A back with the per-group table;
  - a group's count drops without a reason, or the floors become a routine edit: review the runner change behind it.

---

# UI look and design standards (side task between Phase 4 and Phase 5)

**Context.** A visual-only task on the presentation layer (the five pages in `public/`), done after Phase 4 and before Phase 5 starts. It changes no route, API call, socket message, autosave timing, client rule R1-R9 or banner meaning, and nothing in `src/`, `server.js`, `db/` or `nginx/`. The audit (2026-11-20) found five separate inline `<style>` blocks with three page widths (360, 640, 800 px), browser-default controls, a list date colour of 4.48:1 (below WCAG 2.1 AA), a Viewer page that looks editable, R7/R8 banners styled as a mild warning, no save status, and inputs without labels. The rules every page must follow are in `design-standards.md`. Requirements referenced: the task's hard constraints (visual only; keep every id, text and structure tests rely on; no build step, no new dependency, no runtime external resource; WCAG 2.1 AA, visible focus, labelled inputs, announced banners, a clear Viewer mode; 360 px to desktop).

**Approved related changes (2026-11-20), not separate decisions:** (a) a save-status text in `doc.html` ("Saving...", "Saved", "Not saved"), on condition that the new lines only write text and change no control flow in `save()`, every existing UI test passes unchanged, and its new test file gets a mutation check; (b) error vs success styling of `#message` in `share.html` and `history.html` (a class set by `say()`), with a unit test and a mutation check; `aria-label` on the list title input and the editor textarea; a guard test `tests/unit/ui-standards.test.js` and a raised unit floor. **Phase 5 candidate:** level badges (Owner, Editor, Viewer) on the document list need a `level` field in `GET /api/docs`, an API contract change, so they are out of scope here.

## UI-D1. Where styles live

**Affects:** every page in `public/`, `tests/unit/public-collision.test.js`. **Status:** final (approved and explained back by the architect, 2026-11-20).

- **Choice:** one shared stylesheet, `public/app.css`, linked by every page. Colour literals appear only in its `:root` tokens; a page has no colour, font or spacing literal of its own. A guard test (`tests/unit/ui-standards.test.js`) checks that every page links `/app.css` and that no colour literal exists outside `:root` in `app.css`.
- **Why:** the five inline blocks have already drifted apart (three page widths, different colours), and nothing enforces one standard. One file that a test checks is the only way the standard stays true over later phases. `app.css` is not at a route path, so `public-collision` allows it; `express.static` serves it with an ETag, so it is fetched once and revalidated. The Dockerfile already copies all of `public/`.
- **Considered:**
  - Inline `<style>` per page (today): advantages: no new file, each page self-contained; disadvantages: copies drift, nothing to enforce one standard.
  - **One shared `public/app.css` (chosen):** advantages: one source of truth, cached once, enforceable by a test; disadvantages: one more request on the first load, and a CSS change affects every page at once.
  - Shared file plus generated per-page CSS: advantage: the smallest CSS per page; disadvantage: needs a build step, which the task forbids.
- **Tradeoff:** per-page independence: a change to `app.css` changes every page at once, so every page must be checked after a stylesheet change.
- **Revisit when:** pages need truly different looks, or the project adopts a build step.

## UI-D2. Styling approach

**Affects:** `public/app.css`, `design-standards.md`, the guard test. **Status:** final (approved and explained back by the architect, 2026-11-20).

- **Choice:** plain CSS with custom properties as design tokens: colour roles (surface, text, border, primary, focus, and info / warning / error / success / neutral status pairs), a type scale (14, 16, 18, 24, 30 px), a spacing scale (4, 8, 12, 16, 24, 32 px), two radii, one shadow, and two page widths. Components (buttons, inputs, lists, banners, badge, read-only editor, save status, empty states) are written in `app.css` using tokens only. No library.
- **Why:** tokens give every colour, size and space a name, so the guard test can check them, contrast can be checked once per token pair, and dark mode later is a token swap (UI-D4). About 4 KB, no dependency, no build step. A library would bring its own look and class names into our markup; a CDN breaks the no-external-resource rule.
- **Considered:**
  - **Plain CSS with tokens (chosen):** advantages: no dependency, small, every value named and checkable; disadvantage: we write and maintain every component.
  - A classless library (for example Water.css), vendored: advantages: about 2 KB, fast to adopt; disadvantages: its look, not ours; we would override its colours anyway; licence and update tracking.
  - A component library (for example Pico), vendored: advantage: polished components; disadvantages: about 80 KB, its class names spread into our markup, hard to enforce our tokens.
  - Any library from a CDN: advantage: no file to keep; disadvantages: breaks the no-external-resource rule, privacy and availability risk.
- **Tradeoff:** ready-made components: we write and maintain each component ourselves.
- **Revisit when:** the number of components grows so much that maintaining them costs more than adopting a library.

## UI-D3. Fonts and icons

**Affects:** `public/app.css`. **Status:** final (approved and explained back by the architect, 2026-11-20).

- **Choice:** the system font stack (`system-ui, -apple-system, "Segoe UI", Roboto, "Noto Sans", Arial, sans-serif`; a system monospace stack for the editor). No icons for now; every action keeps its text label.
- **Why:** system fonts cost nothing to load, look native on every platform and need no external resource. Every action already has a text label, so icons would add markup without adding meaning.
- **Considered:**
  - **System font stack (chosen):** advantages: zero bytes, no licence, no external resource; disadvantage: no distinct brand look, and the font differs slightly between platforms.
  - A self-hosted web font: advantage: one consistent brand look; disadvantages: about 40-100 KB, licence tracking, a flash of unstyled text.
  - **No icons (chosen):** advantage: nothing to maintain; disadvantage: a plainer look.
  - Inline SVG icons next to the text: advantage: quicker scanning; disadvantage: markup in every page and an accessible name to keep for each.
- **Tradeoff:** a distinct brand look.
- **Revisit when:** branding becomes a requirement (then a self-hosted font and inline SVG icons, with their names).

## UI-D4. Dark mode

**Affects:** `public/app.css`, `design-standards.md`. **Status:** final (approved and explained back by the architect, 2026-11-20).

- **Choice:** later. No dark mode this round; the tokens are structured so dark mode is one block that overrides the colour tokens (`@media (prefers-color-scheme: dark)`).
- **Why:** dark mode now doubles the contrast checks and the screenshots in a visual-only task, for no stated user need. Because every colour is a token (UI-D2), adding it later touches only `:root`.
- **Considered:**
  - Now, through `prefers-color-scheme`: advantage: users get it at once; disadvantages: double the contrast checks and screenshots, more risk in this task.
  - **Later, with tokens ready (chosen):** advantage: no cost now, cheap to add; disadvantage: no dark mode this round.
  - Never: advantage: simplest; disadvantage: rules out a cheap improvement.
- **Tradeoff:** dark mode this round.
- **Revisit when:** a user asks for it, or a Phase 5 item touches the client.

---

## UI-D5. Home page redesign (UI-only side task, 2026-12-03)

**Affects:** `public/index.html`, `public/app.css`, new `public/relative-date.js`, `design-standards.md` (section 8), UI-D3 (icons), `tests/unit/ui-home.test.js`. **Status:** DRAFT until the architect explains it back (the redesign itself was approved 2026-12-03).

- **Choice:** the document list page becomes a card grid with a top bar, search and sort, skeleton, empty and no-result states (spec in `design-standards.md` section 8). Plain CSS on the existing `--color-*` tokens, plus three added tokens (`--color-primary-soft`, `--radius-lg`, `--page-wide`). Every new rule is scoped under `.home`, with font weights 400 and 500 only; the other four pages are untouched. Search and sort run in the browser on the list fetched once. The relative-date text lives in `public/relative-date.js`, a same-origin file that Node can also `require`. Icons are inline SVG (amends UI-D3: icons now allowed, decorative, `aria-hidden`, text labels kept). The header "New document" button is hidden while the list is empty, so one primary button shows at a time.
- **Why:** a visual task that changes no route, API call, auth logic or data shape (C1-C15, the list shape, R1-R9 untouched). The logout handler is byte-identical (a test reads it). Reusing `--color-*` keeps the UI-D1 guard test valid; scoping under `.home` avoids changing the other pages' look.
- **Considered:**
  - **Reuse existing tokens, scope under `.home` (chosen):** advantage: no regression on other pages, guard test unchanged; disadvantage: two weight systems (400/500 here, 600 elsewhere) until the other pages follow.
  - New token set from the spec (`--accent`, ...): advantage: matches the spec literally; disadvantage: two parallel token sets.
  - Helper inline in the page: advantage: no new file; disadvantage: a test has to cut it out of the HTML text.
  - **Helper in `public/relative-date.js` (chosen):** advantage: plain unit test; disadvantage: one more request (cached).
- **Tradeoff:** a visual split between this page and the others until they are redesigned; client-side search sees only titles of the loaded list (no server search, no pagination).
- **Revisit when:** the editor page is redesigned (the same rules apply; then consider moving all pages to the 400/500 weights), or a user has so many documents that one list fetch is too large (then paginate and search on the server).

---

## UI-D6. Editor page redesign (UI-only side task, 2026-12-03)

**Affects:** `public/doc.html`, `public/app.css`, new `public/doc-menu.js`, `design-standards.md` (section 9), UI-D5 (same rules), `tests/unit/ui-doc.test.js`. **Status:** DRAFT until the architect explains it back (the redesign and the plan were approved 2026-12-03).

- **Choice:** the editor page gets a sticky top bar (back link, logo and title, save status; History, Share as the one primary button, a "More actions" menu), a 720 px column with the title above a white editor card, a loading skeleton and an error state. Same rules as UI-D5: existing `--color-*` tokens, every new rule scoped under `.doc`, font weights 400 and 500 only, inline SVG icons (controls the script creates get CSS-mask icons), no new dependency. Share and History pages are not touched (a separate follow-up). Delete moves from the bar into the menu and runs the same `deleteDocument` handler and `confirm()`. Page-script changes are presentation hooks only: the Delete button goes to `#menu-list` (falls back to `#links`, which is what the frozen unit-test page has), `renderStatus` also sets `data-state`, the bar title is set with the title, `data-state` on `#page` marks ready / error, and the links get an `aria-label`. The menu behaviour lives in `public/doc-menu.js` (it also holds an item click for one frame so the menu is painted closed before the blocking `confirm()`). The editor bundle is unchanged (sha-pinned); the card overrides its box from `app.css`.
- **Why:** a visual task: no route, API call, socket message, autosave timing, R1-R9 rule or banner meaning changes. The frozen test helper knows only a few ids, so every new hook is guarded and the Delete fallback keeps `ui-delete` and `ui-editor` valid without edits. A separate file keeps the menu code out of the page script that the tests execute.
- **Considered:**
  - **Hooks plus CSS under `.doc` (chosen):** advantages: tests unchanged, other pages untouched; disadvantage: the CSS overrides the bundle's theme by specificity.
  - Change the bundle theme: advantage: no overrides; disadvantage: rebuilds a sha-pinned file and its checksum test.
  - Menu logic inline in `doc.html`: advantage: one file; disadvantage: it would run inside the unit-test page and need fake-DOM support in a frozen helper.
  - **Menu in `doc-menu.js` (chosen):** advantage: testable alone; disadvantage: one more request (cached).
  - Skeleton until the first sync: advantage: covers the whole load; disadvantage: it could stay up if the bundle fails or editing stops. **Skeleton until the document fetch ends (chosen).**
- **Tradeoff:** the editor page and the Share and History pages look different until the follow-up; the read-only look is now the card's muted background (the dashed border of the bundle theme is removed); the menu toggle is hidden for users who have no menu item (Editor and Viewer), and Duplicate is omitted because no such feature exists.
- **Revisit when:** the Share and History pages are redesigned, a second menu item (for example Duplicate) exists, or the editor bundle theme is rebuilt for another reason (then move the card styling into it).

---

## UI-D7. Dark mode (UI-only side task, 2026-12-03)

**Affects:** `public/app.css`, `design-standards.md` (section 10), UI-D4 (this is its "later"), `tests/unit/ui-standards.test.js` (one edit, allow-listed in `tests-frozen.test.js`), `tests/unit/ui-dark.test.js`. **Status:** DRAFT until the architect explains it back (the plan and the palette were approved 2026-12-03).

- **Choice:** dark mode follows the system setting (`prefers-color-scheme: dark`), with no manual toggle. One `@media (prefers-color-scheme: dark)` block in `app.css` holds a second `:root` that overrides exactly the colour tokens, and the top-level `:root` declares `color-scheme: light dark`. No page, script, component rule or bundle file changes. The palette is in `design-standards.md` section 10. Contrast is a test: text 4.5:1, borders and focus rings 3:1, in both modes.
- **Why:** UI-D2 made every colour a token, so dark mode is a token swap, as UI-D4 predicted. Everything the pages draw (cards, banners, menu, skeletons, icons that use `currentColor`) follows the tokens, and the sha-pinned editor bundle uses only tokens, so it follows too. The test change keeps the UI-D1 rule (colour literals only in `:root`) and makes it stricter about where a `:root` block may be.
- **Considered:**
  - **Dark block in `app.css` (chosen):** advantages: tokens side by side, no extra request, no cascade tricks; disadvantage: the frozen colour-literal test needed one approved edit (strip every allowed `:root` block, require at least two, and fail on a `:root` that is neither top-level nor inside the dark media query).
  - A separate `dark.css` linked from every page: advantage: no frozen test edit; disadvantage: five page heads change, and the tokens are split in two files.
  - `@import` of a dark file inside `app.css`: advantage: no page or test edit; disadvantage: an extra serial request, and the imported rules come before `app.css`'s own `:root`, so the dark file needs a specificity hack.
  - A manual toggle (stored in the browser): advantage: the user chooses; disadvantage: JavaScript, storage and a flash on load; out of scope here.
- **Tradeoff:** no manual toggle, so a user cannot pick dark in a light OS (or the reverse); the light and dark palettes must be kept in step by hand (a test checks the token sets match); `--color-border-strong` on the page background is 2.92:1 in light mode (pre-existing, not changed).
- **Revisit when:** a user asks for a manual toggle, a new colour token is added, or the Share, History and login pages are redesigned (check them again in both modes).

---

## UI-D8. Sign-in page redesign (UI-only side task, 2026-12-03)

**Affects:** `public/login.html` (markup only), `public/app.css`, `design-standards.md` (section 11), `tests/unit/ui-login.test.js`, `tests/unit/ui-doc.test.js` (its CSS slice ends at the new block). **Status:** DRAFT until the architect explains it back (the plan was approved 2026-12-03).

- **Choice:** the sign-in page becomes one centred card (logo mark, "Welcome to CollabDocs", tagline, the error message, the two buttons with an "or" divider, and a three-row feature list). Same rules as UI-D5 and UI-D6: existing tokens only (so dark mode from UI-D7 works), every new rule under `.login` with weights 400 and 500, inline SVG icons, no new dependency. The inline page script stays byte-identical (pinned by sha256). Both links keep their ids, hrefs and `<a>` elements; `#message` keeps its id and role and moves above the buttons. No Google logo: the project has no official asset.
- **Why:** a visual task: no auth logic, route, redirect or fetch changes. The only tests that read the page (`tests/api/ui-login.test.js`) run its script in a fake DOM and read the ids, so a pinned script plus unchanged ids keeps them valid. New `login-*` classes avoid changing `.page-narrow`, `.actions` and `.button`, which are shared rules.
- **Considered:**
  - **New `login-*` classes under `body.login` (chosen):** advantage: no shared rule changes, nothing to regress on other pages; disadvantage: the old rules become dead code for now.
  - Restyle `.page-narrow` and `.actions` in place: advantage: no dead rules; disadvantage: a shared rule change that the other pages would have to be checked against.
  - Feature row "Share a document with a link": advantage: the wording of the spec; disadvantage: untrue, because sharing is by email address with a level. **"Share a document with people you choose" (chosen).**
  - A hand-drawn or font-based Google "G": advantage: a familiar look; disadvantage: it breaks Google's branding rules. **No icon (chosen).**
- **Tradeoff:** the feature list is marketing text in the page that must be kept true by hand when features change; the card is 380 px (a plain value) while `--narrow-width` is 400 px.
- **Revisit when:** the sign-in flow changes (for example more providers), or an official Google asset is added. **Cleanup follow-up (not done here):** the `.page-narrow` and `.actions` rules in `app.css` (and the old `.page-narrow #message` rule) are now unused. Remove them in a separate step after checking that no page uses them.

---

# Side task: source tree by layer (between Phase 4 and Phase 5)

**Context.** A structure-only task on `src/`, done after the UI look side task and before Phase 5 starts. The architect asked for a folder tree that shows the layers built in the course phases (Platform, Generic infrastructure, Domain). It changes no route, contract (C1-C15, the document shape, the auth status order, R1-R9, socket messages, metrics), image behaviour or deploy file; only module paths inside `src/` and the tests that name them. Analysis and options: `restructure-plan.md`.

## SRC-D1. Source tree grouped by layer (amends P3-D6)

**Affects:** P3-D6 (module layout), P3-D1 (the library import rule), P4-D7a (the domain import rule), P4-D7d 7d-1 and 7d-2 (the test guards), the stability list (`phase4-summary.md` section 6). **Status:** final (Option 2 and its four sub-choices approved by the Software Architect, 2026-11-22).

- **Choice:**
  - `src/` is grouped by layer: `src/domain/` (unchanged); `src/infrastructure/` with `ports/`, `adapters/`, `errors.js`, `log.js` (Generic infrastructure: the Phase 3 abstraction over the Phase 2 off-the-shelf capabilities); `src/web/` with `app.js`, `http/`, `realtime/`, `ids.js`, a fourth folder of its own (not under infrastructure).
  - The Platform layer is the root deploy folders, which stay where they are: `Dockerfile`, `docker-compose.yml`, `nginx/`, `db/`, `scripts/`, `monitoring/`. `server.js` (composition root), `public/` (presentation), `tests/` (still grouped by test type) and every `*.md` file stay at the root.
  - A third import rule, checked by a new test `tests/unit/layer-rules.test.js`: `src/infrastructure/` imports nothing from `src/web/` or `src/domain/`. The unit count floor rises by 1.
  - Every move is a `git mv`. Each Phase 3 test file that names a moved path changes paths only, with an allow-list entry in `tests/unit/phase3-tests-unchanged.test.js` ("path-only change after src/ restructure by layer, claim unchanged").
- **Why:**
  - The tree shows the layers of the diagram (the course's emphasis on SW layers), as P3-D6's first "Revisit when" asked once Phase 4 added a domain layer.
  - The typed errors move out of the web layer, so an adapter no longer depends on it: `src/infrastructure/adapters/postgres.js` requires `../errors`, now a sibling inside infrastructure. The new rule turns "ports and adapters never import the domain" (P4-D7a, P4-D7b 7b-1) from a claim into a test.
  - **AC7 is kept:** no frozen Phase 1-2 test requires anything under `src/`. The paths those tests pin (`server.js`, `public/`, `scripts/backup.sh`, `scripts/workos-hash.js`, `monitoring/`, `docker-compose.yml`, `README.md`, `architecture-decisions.md`) do not move, so `296990d` still proves them unchanged and no 7d-1 decision is needed.
  - The image is unchanged: the `Dockerfile` copies all of `src/`.
  - `src/web/` stays its own folder because it is the layer that calls the domain, and Phase 5 use cases will sit between them; the ports sit with the adapters because both are the abstraction over off-the-shelf capabilities.
  - Timing: now, before the Phase 5 test baseline, so the next baseline already holds the new paths.
- **Considered:**
  - **Map only, no move.** Advantages: zero risk, no test touched. Disadvantages: the layers show only in the documents, not in the tree.
  - **`src/` by layer (chosen).** Advantages: layers visible in the tree; no frozen Phase 1-2 file and no deploy file touched; the image is unchanged. Disadvantages: 13 Phase 3 test files change paths with allow-list entries; the Platform layer is several root folders.
  - **Three top-level folders including the deploy files.** Advantages: matches the request literally at the root. Disadvantages: changes at least 9 frozen Phase 1-2 tests (each its own 7d-1 decision, ending the "unchanged since 296990d" proof), the `Dockerfile`, Compose volumes and the README deploy block; `docker-compose.yml` cannot really leave the root.
  - **npm workspaces.** Advantages: package dependencies enforce the boundaries. Disadvantages: a multi-package image and lockfile, the frozen `package.json` scripts, far more structure than one small app needs.
  - Sub-choices: `src/web/` as a fourth folder (chosen) vs under `src/infrastructure/` as a driving adapter; ports in `src/infrastructure/ports/` (chosen) vs a separate `src/abstraction/`; the layer-rules test now (chosen) vs left to Phase 5.
- **Tradeoff:** Given up:
  1. **One Platform folder.** The Platform layer is several root folders, because frozen tests and the operator's `docker compose` commands pin them.
  2. **Exactly three groups.** A fourth group (`src/web/`) exists beside the three requested.
  3. **Phase 3 tests as written.** 13 Phase 3 test files change (paths only), and the allow-list grows; five Phase 3 test files still name the old paths in comments, because editing a comment would also need an allow-list entry.
  4. **The old wording of the layering rule.** "Libraries only in `src/adapters/`" becomes "libraries only in `src/infrastructure/adapters/`"; older documents keep the Phase 3 paths as history.
  5. **One file for the import rules.** The rules now live in three test files (`architecture.test.js`, `domain-boundary.test.js`, `layer-rules.test.js`).
- **Revisit when:**
  - the frozen Phase 1-2 tests are retired or re-baselined: then one top-level `platform/` folder becomes possible;
  - Phase 5 adds `src/application/` (use cases): add its rule, and merge the import rules into one test file (P4-D7a's "Revisit when");
  - the project moves to TypeScript or to workspaces;
  - a folder ends up holding one small file: merge it.
- **As built (2026-11-22):** 21 files moved with `git mv` (`src/domain/` unchanged); requires changed in `server.js` and 6 files of `src/web/`; path comments in `src/` updated. Tests: 13 Phase 3 files (path-only, allow-listed), 3 Phase 4 files (`domain-boundary.test.js` check (4) now scans `src/web/http/` and `src/web/realtime/`, the same files as before; `metrics-phase4.test.js`; `postgres-lock.run.js`), the allow-list, the new `layer-rules.test.js`, unit floor 145 -> 146. Mutation checks (6, all caught): a library in a web file fails `architecture.test.js`; a level name in `src/web/http/routes/docs.js` fails check (4); an empty and a missing `src/web/realtime/` each fail check (4); an adapter requiring `src/web/` and `errors.js` requiring `src/domain/` each fail `layer-rules.test.js`.

---

# Side task: delete a document from the UI (between Phase 4 and Phase 5)

**Context.** The architect noticed that the UI has no way to delete a document. `DELETE /api/docs/:id` (contract C4, owner only, 204; 404 for another user's or a missing document) and the domain rule `doc.delete(...)` already exist, so this is presentation only: no route, contract, socket message, server file or locked Phase 1-3 test changes. What the server already does on delete: it removes the document with its grants and revisions, then `realtime.disconnectFromDoc(id)` closes every socket on it (P4-D7c 7c-6); an open page's rejoin gets `not_found` (no real-time, no banner), an editor's next save gets 404 and the R8 "gone" banner with "Copy my text", and a Viewer learns it only on reload.

## DEL-1. Where the Delete button lives

**Affects:** `public/doc.html`, `design-standards.md` sections 3 and 4, C4 (used as it is), R8. **Status:** final (Option A, with Considered, Tradeoff and Revisit when, approved by the Software Architect, 2026-11-22).

- **Choice:** a secondary "Delete document" button in the `doc.html` top bar, after Share and History, created by the page script only when `GET /api/docs/:id/access/me` answers `owner` (the same check that shows Share). A click asks the browser's `confirm()` ("Delete "<title>" for everyone? This cannot be undone."); on yes it sends `DELETE /api/docs/:id`: 204 -> this tab's draft is removed and the page goes to `/`; 401 -> login; 404 -> the R8 "gone" banner; anything else or a network error -> an alert, the page stays.
- **Why:** only `doc.html` already knows the caller's level, so owner-only needs no new API field; C4 still enforces owner-only on the server, the button only hides an action that would fail. `confirm()` is accessible and adds no component. Other open pages need nothing new: the server already disconnects them and R8 covers their next save.
- **Considered:**
  - **A: `doc.html` top bar, owner only (chosen).** Advantages: page script only, uses the level the page already asks for; disadvantage: the owner must open a document to delete it.
  - B: a button on each row of the list page. Advantage: delete without opening; disadvantages: `GET /api/docs` has no owner field, so it needs a `level` field (a contract change, the Phase 5 candidate from the UI look task) or one `/access/me` call per row.
  - C: A now and B in Phase 5 with the `level` field. Advantage: both places in the end; disadvantage: B waits for a Phase 5 decision.
- **Tradeoff:** delete from the list, and an immediate notice to other open pages (they learn of the delete only on their next save or reload; a real-time "deleted" message would be a contract change).
- **Revisit when:** Phase 5 adds a `level` field to `GET /api/docs` (then the list can offer Delete, option C), or users report losing work because a collaborator kept typing into a deleted document.
- **As built (2026-11-22):** `public/doc.html` (`refreshMode()` adds the button, `deleteDocument()`), `design-standards.md` sections 3 and 4, new `tests/unit/ui-delete.test.js` (4 tests: owner sees it and editor/viewer do not; cancel sends nothing; confirm sends DELETE and goes to `/`; 404 shows "gone"), unit floor 146 -> 150. Mutation checks (3, all caught): the button shown to every level; the confirm skipped; no navigation after 204. The `ui-standards` guard does not see the button (it reads static markup only, and the button is script-created with a text name).

---

# Phase 5: Application layer (use cases, DTOs, error mapping, consuming domain events)

**Status: Phase 5 complete (2026-11-23):** plan `761d394`, 5a `3113e16`, 5b `e554fdf`, 5c `49e6145`, 5d `78c0100`, 5e `ca42573` (verification and documents). Summary for Phase 6: `phase5-summary.md`. **Originally:** Phase 5 plan approved (2026-11-22). Plan, audit and option analysis: `phase5-plan.md` (the D1 audit of every handler, three independent perspectives: strict DDD, smallest diff, testability). Decision order approved 2026-11-22: P5-D1 use case boundaries, P5-D2 DTOs, P5-D3 error mapping, P5-D4 side-effect coordination (including phantom events / outbox and the P4-D5 5a exception), P5-D5 `src/application/` and the merged import-rule test, P5-D6 freezing the Phase 4 test files (after P5-D5), P5-D7 P3-A revisit.
- Fields marked **DRAFT** are not final until the architect confirms they can explain them.
- In Phase 5 documents, FRn/NFRn/ACn mean Phase 5 ids; earlier ids carry their prefix (P2-, P3-, P4-).

## Context

### Requirements referenced
| Id | Requirement |
|---|---|
| FR1 | Every business operation goes through a use case (plain input, plain output, load -> domain -> save -> side effects in between). Operations that do not touch the domain (auth flows, system metrics) go through infrastructure services instead. |
| FR2 | Route handlers are thin: parse the HTTP request, call a use case (or infrastructure service), return the response. No domain calls, no repository access, no manual side effects. |
| FR3 | The API never exposes domain objects directly; Request and Response DTOs define what crosses the boundary. |
| FR4 | Errors map consistently from type to HTTP status and a uniform envelope; the mapping lives in one place. |
| FR5 | Domain events emitted in Phase 4 are consumed; side effects happen because of the event, not because a handler remembered to call them. |
| NFR1 | Framework-independent use cases: use case files import nothing from the web framework. |
| NFR2 | Domain-API isolation: renaming or adding a field on a domain entity does not automatically change the API response. |
| NFR3 | Use case unit tests run with in-memory repositories and an in-memory real-time service; no HTTP, database or real-time server. |

| AC | Acceptance criterion |
|---|---|
| AC1 | Every route handler: parse -> call exactly one use case (or infrastructure service for auth/metrics flows) -> return the response DTO; nothing else. |
| AC2 | No domain object is returned from any API endpoint; Response DTOs at every boundary. |
| AC3 | Use case files have zero imports from the web framework. |
| AC4 | Every domain error type maps to the same HTTP status across endpoints; the error envelope is uniform. |
| AC5 | Domain events are consumed; side effects happen because of event consumption, not a manual call in a route handler. |
| AC6 | All Phase 1-4 tests still pass; Phase 5 is observable-behaviour-stable; a prior test that legitimately changes is updated, not skipped. |

Out of scope (worksheet constraints): CQRS and Event Sourcing (Phase 6, analysis only); microservices extraction (Phase 6, analysis only); the rate-limiting / CORS middleware deferred in Phase 3 stays deferred unless a use case needs it.
Quality-attribute ranking: Performance > Resilience > Scalability > Consistency > Maintainability.

## P5-D1. Use case boundaries

**Affects:** FR1, FR2, NFR1, NFR3, AC1; drives P5-D2 to P5-D5. **Status:** final (choice approved with (a3) and (b2), and every field explained back and confirmed by the architect, 2026-11-22).

- **Choice:**
  - **Rule:** a use case is one operation whose result depends on a domain decision, started by a client (a route or socket message) or by the system (the access sweep). It takes a plain input, loads, asks the domain, saves, pulls the events, and returns a DTO or nothing, never an Express or domain object.
  - **Classification test:** does the operation ask the domain (the `Document` aggregate or the `AccessLevel` rights table) to decide anything? Yes -> use case; no -> infrastructure service. Input-format checks are not a domain decision and stay in the web layer.
  - **Granularity:** one use case per operation. Secondary reads (`listAccess`, `revisions.get`, `findByEmail`), the reload after a lost write, the mappers and the events-to-effects step are steps inside a use case, never use cases of their own.
  - **The 15 use cases** (handler ids from the audit, `phase5-plan.md` section 2):

    | # | Use case | Covers | Output | Events pulled |
    |---|---|---|---|---|
    | U1 | ListDocuments | `GET /api/docs` | `[{ id, title, updatedAt }]` | - |
    | U2 | CreateDocument | `POST /api/docs` | document DTO | DocumentCreated |
    | U3 | GetDocument | `GET /api/docs/:id` | document DTO | - |
    | U4 | SaveDocument | `PUT /api/docs/:id` | document DTO; a conflict error carrying `{ shared }` | DocumentSaved |
    | U5 | DeleteDocument | `DELETE /api/docs/:id` | nothing | DocumentDeleted |
    | U6 | GetMyAccess | `GET .../access/me` | `{ level }` | - |
    | U7 | ListAccess | `GET .../access` | `[{ userId, email, level, grantedAt }]` | - |
    | U8 | ShareDocument | `PUT .../access` | `{ userId, email, level, grantedAt }` | CollaboratorAdded / CollaboratorLevelChanged / none |
    | U9 | LeaveDocument | `DELETE .../access/me` | nothing | CollaboratorRemoved (self) |
    | U10 | RemoveCollaborator | `DELETE .../access/:userId` | nothing | CollaboratorRemoved (owner) / none |
    | U11 | ListRevisions | `GET .../revisions` | `[{ number, kind, restoredFrom, docVersion, createdAt, byMe }]` | - |
    | U12 | GetRevision | `GET .../revisions/:n` | summary + `content` | - |
    | U13 | RestoreRevision | `POST .../revisions/:n/restore` | document DTO | DocumentRestored |
    | U14 | JoinDocument | socket `join` | `{ canEdit }`, internal only (the gateway stores it; the join ack stays exactly `{ ok: true }`), or `not_found` / `unavailable` | - |
    | U15 | CheckLiveAccess | the access part of the sweep timer | nothing (it disconnects) | - |
  - **(a3) Infrastructure services:** one AuthService for login, callback, logout and `/api/auth/me`. The ops routes `/healthz`, `/metrics`, `/metrics/prometheus` stay as they are: each already makes one call to an existing infrastructure object (`storage.ping`, `stats`, `metrics`).
  - **(b2) CheckLiveAccess** gets the real-time port injected (`localConnections`, `disconnectLocal`), checks the rights with one batched `levelsFor` lookup and disconnects. The session part of the sweep (no domain decision) stays an infrastructure step on the same timer, before it.
  - **Outside the use cases:** the socket handshake (infrastructure) and the edit relay, which stays a pure relay with no load.
- **Why:**
  - FR1 and the classification test give one use case per operation that asks the domain; nothing else is a use case.
  - FR2: no handler keeps repository access, which is why U1 and U6 are use cases too, and why `/api/auth/me` (`users.findById`) moves into AuthService.
  - AC1 is the completeness check: every route maps to exactly one use case or infrastructure service, and the audit found no handler that needs two.
  - (a3): the login state is created in login and verified in the callback, so one AuthService keeps that security rule in one place; the ops routes already make exactly one infrastructure call each, which AC1 allows, so a wrapper would add code and nothing else.
  - (b2): the disconnect is a side effect, and FR2/AC1 keep side effects out of the handler and the timer; NFR3 names the test setup (an in-memory real-time service) and `tests/fakes/memory-realtime.js` already implements both methods. Same single batched lookup per replica as today (Performance unchanged).
  - The edit relay stays outside so it keeps working when the database is down (P2-D3c, Resilience); it is also the hot path (Performance).
- **Considered:**
  - **Per operation (chosen).** Advantages: one use case per handler matches AC1 one-to-one; each use case has only the ports it needs, so unit tests stay small (NFR3). Disadvantage: 15 units and more wiring.
  - **Coarse: one service per aggregate** (a `DocumentService` with 13 methods). Advantage: fewer files. Disadvantages: every method shares one dependency set, so every unit test builds all of it; the service grows with each operation.
  - **Fine: one use case per domain method** (for example a separate authorize step). Advantage: very small units. Disadvantage: they do not map to handlers, so a handler would call several and break AC1.
  - (a): **a1** a service for every route including ops (one uniform rule; wrappers that only forward); **a2** services only where a route orchestrates (least code; splits the login state check between a handler and a service; AC1 needs an exception list); **a3** chosen.
  - (b): **b1** connections in, ids out (pure; the disconnect stays in the web layer, against FR2); **b2** chosen; **b3** (docId, userId) pairs in, stale pairs out (the matching that decides who loses access moves into the adapter).
- **Tradeoff:** more small files and more wiring in `server.js`; U1 and U6 are use cases although they change nothing, because FR2 forbids repository access in handlers; the ops routes are a documented exception (they call one infrastructure object directly); the edit relay is not a use case; CheckLiveAccess depends on per-replica connection state.
- **Revisit when:** a route needs two use cases; a second entry point (a CLI or a queue consumer) appears and does not fit the per-operation input; an ops route starts orchestrating beyond one call; the edit relay needs a stored-state check (that would change the P2-D3c outage behaviour); the sweep moves to a central worker.
- **Amendment (2026-11-22, approved by the Software Architect):** U14 throws `ApplicationError` / `DomainError`, and the join handler maps the error to the ack, as recorded in P5-D3. The U14 row above is kept as written.
- **Amendment (2026-11-23, approved by the Software Architect in the 5d plan, D2a): U15 returns the count.** U15 CheckLiveAccess returns `{ disconnected }` and throws on a storage error (amends the U15 row's "Output: nothing"). The timer in `src/web/realtime/handlers.js` writes the same log lines as Phase 4: `access sweep` with the count, or `access sweep skipped` with the real storage cause (`storageCause`, kind `storage`), which the application layer cannot reach (it imports nothing from `src/infrastructure/`). Considered: U15 logs through an injected `log` (its error line would carry the 503 wrapper's message instead of the cause). U15 takes the live-session connections from the session sweep as input and runs only when that lookup succeeded, as in Phase 4. Two consequences, accepted with the 5d review: the gateway passed to `sweep(gateway)` must be the one the application was built with (the session disconnects go through the argument, U15's through the application's; `server.js` and the test app pass the same object); and a throw from `disconnectLocal` during the access check is now caught by the timer and logged as `access sweep skipped` (kind `storage`) instead of escaping `setInterval` as an unhandled rejection, which by default ends the Node process.

## P5-D2. DTO design

**Affects:** FR3, NFR1, NFR2, AC2, AC6. **Status:** final (Option A without D approved, with the characterization-first addition, and every field explained back and confirmed by the architect, 2026-11-22).

- **Choice:**
  - **Requests:** a plain input object per use case (for example `{ userId, docId, content, version }`), described by a JSDoc typedef in the use case file. Input-format checks stay in the web layer (P5-D1).
  - **Responses:** six free mapper functions in the application layer, one per view, each naming its output fields explicitly, dates as ISO strings:

    | Mapper | Shape | Used by |
    |---|---|---|
    | `toDocument` | `{ id, title, content, version, createdAt, updatedAt }` | U2, U3, U4, U13 |
    | `toListItem` | `{ id, title, updatedAt }` | U1 |
    | `toMyAccess` | `{ level }` | U6 |
    | `toAccessEntry` | `{ userId, email, level, grantedAt }` | U7, U8 |
    | `toRevisionSummary` | `{ number, kind, restoredFrom, docVersion, createdAt, byMe }` | U11 |
    | `toRevisionDetail` | summary + `content` | U12 |
  - Use cases never return domain objects. This moves today's inline mapping (`toDoc`, `revisionSummary`, the inline maps in the handlers) out of the handlers; it does not redesign it. The socket `saved` payload is built from events and belongs to P5-D4.
  - **No `level` field on `GET /api/docs`** (option D): it stays DEL-1's revisit trigger.
  - **Proof, in this order:**
    1. **Characterization tests first, against the current Phase 4 code, seen passing before any code moves:** golden tests that pin each shape's exact `JSON.stringify` output (key order included; no test pins order today), and new key pins for the two unpinned shapes (the `PUT .../access` answer and the revision detail). Written after the move, they would only pin whatever the new code produces.
    2. The existing shape tests pass unchanged: `tests/api/crud.test.js:24,54` (Phase 1-2 freeze), `tests/unit/handlers-docs.test.js:26,35` (Phase 3 freeze), `tests/api/revisions.test.js:35,52`, `tests/api/sharing-rights.test.js:51,54,109`, `tests/api/ui-phase4.test.js:157`.
    3. An NFR2 test: a mapper given an input with extra fields (for example `ownerId`, a new field) returns the same output.
    4. An AC2 check in the use case unit tests: every output is plain data (prototype `Object.prototype`, or an array of such), never a `Document` or `Revision`.
- **Why:**
  - FR3 and NFR2: each mapper names its fields, so a new or renamed domain field never reaches the API by accident.
  - AC2: use cases return mapper output only; the AC2 check and the P5-D5 import rule (handlers do not import `src/domain/`) prove it.
  - NFR1: inputs and outputs are plain data, so use cases need no web-framework type.
  - AC6: the six shapes are exactly today's; the characterization tests, written before the move, prove the move changed no byte.
  - Least code for the same proof (Performance and Maintainability: no class layer).
- **Considered:**
  - **A: plain inputs, free mapper functions, one shape per view (chosen).** Advantages: least code; a move, not a redesign. Disadvantage: no compile-time types; a mapper mistake is caught only by tests.
  - **B: request and response DTO classes** (validating constructors, static `from`). Advantage: the boundary is visible as named types. Disadvantages: the same JSON with more code; double validation (format checks already live in the web layer); `instanceof` coupling across layers.
  - **C: one shape per resource** (for example the full document in the list). Advantage: one mapper per resource. Disadvantages: breaks the frozen list shape (`crud.test.js:54`) and sends every document's content in the list (Performance).
  - **D: a `level` field on `GET /api/docs` (contract change).** Advantages: list badges and DEL-1 option C (Delete from the list) without a per-row `/access/me`. Disadvantages: breaks the frozen Phase 1-2 test `crud.test.js:54` (no exceptions, P3-C) and the Phase 3 pin `handlers-docs.test.js:35`; changes the storage port (`listForUser`, the contract file and both implementations), the SQL and `index.html`; against AC6.
- **Tradeoff:** no type safety beyond tests and JSDoc; six mappers to keep in step with the routes; the list still has no level, so no badges and no Delete from the list; the golden tests fail on any key reorder, even a harmless one (on purpose).
- **Revisit when:** the project moves to TypeScript; a second client (mobile, public API) needs different shapes; the architect approves list badges or Delete from the list (reopens D as its own contract change); a mapper starts holding logic beyond picking and formatting fields.

## P5-D3. Error mapping

**Affects:** FR4, NFR1, AC1, AC4, AC6. **Status:** final (Option B with M1, without D, approved with the socket-mapping addition, and every field explained back and confirmed by the architect, 2026-11-22).

- **Choice:**
  - **Bodies stay byte-identical**: every status and body of `phase4-summary.md` section 6, the 401/503/413/415 bodies and the nginx 429 unchanged; no `code`, no field-level details.
  - **Who raises what** (no inner layer knows HTTP):

    | Category | HTTP answer | Raised by | Type |
    |---|---|---|---|
    | Not signed in | 401 "Authentication required" | web (session middleware) | `UnauthenticatedError` |
    | Storage down | 503 "Storage unavailable" | infrastructure (adapters); `route()` for an unknown rejection | `StorageUnavailableError` |
    | Input format (the validation category) | 400 (existing texts); 413; 415 | web (`check*`, body parser, `require-json`) | `ValidationError` / `AppError` |
    | Not found | 404 "Document not found" / "Revision not found" | application (`not_found`, `revision_not_found`); domain (`not_member`) | `ApplicationError` / `DomainError` |
    | No right | 403 "Forbidden" | domain (`forbidden`) | `DomainError` |
    | Domain rule | 400, the domain's message | domain | `DomainError` |
    | Conflict | 409 `{ error, currentVersion }` | application (`conflict`, both stale paths of U4, and U13); domain (`stale_version`) | `ApplicationError` / `DomainError` |
    | Version limit | 503 | domain (`limit_reached`) | `DomainError` |
    | Broken stored row | 500 "Internal error", `kind="invariant"` | domain (`invalid_stored_state`) | `DomainError` |
    | Unknown | 500 "Internal error", `kind="unhandled"` | the error mapper | - |
  - **New `ApplicationError(code, message, details)`** in the application layer, shaped like `DomainError`, with no status. Codes: `not_found`, `revision_not_found`, `conflict` (`details: { currentVersion, shared? }`). Web and infrastructure keep their existing types.
  - **HTTP mapping: one table, in `errorMapper`** (`src/web/http/middleware/error-mapper.js`, the last pipeline step), from every `DomainError` and `ApplicationError` code to status and body. `route()` is unchanged.
  - **Socket mapping: one documented mapping, in `src/web/realtime/handlers.js`** (the join handler), for U14. U14 throws, and the handler maps:
    - `not_found`, `not_member` and a missing or expired session -> ack `{ error: "not_found" }`;
    - `invalid_stored_state` -> `{ error: "not_found" }`, logged `kind="invariant"` (as P4-D7c 7c-4);
    - anything else (storage) -> `{ error: "unavailable" }`.

    The join is the only socket path that can fail with these errors: the edit relay has no load, and the sweep answers nobody. This refines P5-D1's U14 row (U14 throws instead of returning `not_found` / `unavailable`); P5-D1 is amended only with the architect's approval.
  - **Status order** 401 -> 503 -> 401 -> 400 (input format) -> 404 -> 403 -> 400 (domain rule) -> 409 -> 503 (version limit) comes from two orders:
    - the pipeline order (session, storage, session, web format checks), unchanged;
    - the order of steps inside each use case: load -> 404 -> `assertCan` 403 -> domain rule -> 409 -> version limit; restore keeps `assertCan('restore')` before fetching the revision (4a finding 7).
  - **Conflict metric (M1):** U4 throws `ApplicationError('conflict', { currentVersion, shared })` on both stale paths (it rethrows the domain's `stale_version`; the lost-write path throws it directly). U13 throws it without `shared`, so a restore is not counted. When `shared` is present, the error mapper sets `res.locals.saveConflict = { shared }`; `access-log.js` and `prometheus.js` are unchanged.
  - **Proof:**
    - unchanged: `tests/api/sharing-rights.test.js` (rights table x every route: 400 -> 404 -> 403 -> 400 -> 409), `revisions.test.js`, the Phase 2 tests for 401 -> 503 -> 401 (`auth-required.test.js`, `tests/stack/auth.test.js`), `tests/stack/health.test.js`; the conflict metric tests (`unit/metrics-phase4.test.js`, the stack 7c-9 test);
    - new: a mapper table test (each code -> one status and body on every route: AC4); use-case unit tests asserting the error code each step throws; a socket mapping test (every code U14 can throw -> its ack, invariant logged);
    - unchanged socket tests: `tests/unit/realtime-handlers.test.js`, `realtime-phase4.test.js` (invariant -> `not_found`), `tests/api/realtime-auth.test.js` (`not_found`), `tests/stack/auth.test.js:51` (`unavailable`).
- **Why:**
  - FR4 and AC4: each code maps to one status and body in one HTTP table; the one socket mapping covers the only other transport, and both are tested by enumerating the codes.
  - NFR1: the application and domain layers carry codes, never statuses or bodies; HTTP stays in the web layer.
  - AC6: bodies are byte-identical, so no client and no frozen test changes.
  - AC1: the conflict metric is set by the mapper, so the PUT handler stays parse -> call -> return.
- **Considered:**
  - **A: the existing HTTP-carrying types thrown from use cases.** Advantage: no new type, smallest diff. Disadvantages: HTTP statuses in the application layer; the mapping split between the mapper's table and the error classes (against FR4); the metric has no clean place.
  - **B: `ApplicationError` with codes, one table (chosen).** Advantages: one place, no HTTP in inner layers, AC4 testable by a table test. Disadvantages: one more type; more lines touched in the move.
  - **C: new `DomainError` codes for the application cases.** Advantage: one business error type. Disadvantage: storage races and missing rows become domain vocabulary; the domain's pinned `CODES` list changes for an application concern.
  - **D: the `{ code, message, requestId }` envelope (separate).** Advantage: a machine-readable code. Disadvantages: breaks the clients that read `error` (`public/index.html:70`, `share.html:60`, `history.html:54`) and the nginx 429 body; even an additive `{ error, code, requestId }` breaks 74 exact-body assertions (Phase 1-2 freeze 19, Phase 3 freeze 35, Phase 4 tests 20; `phase5-plan.md` 6.1); `requestId` repeats the C15 header.
  - Socket mapping: a shared code table with HTTP and socket columns (one file, but the HTTP mapper changes shape for three socket outcomes) vs one documented socket mapping in the join handler (chosen, smaller).
  - Conflict metric: **M1** the error carries `shared` and the mapper sets it (chosen); **M2** the handler copies it (breaks AC1); **M3** the use case calls a metrics port (changes a port, `prometheus.js` and the access-log path).
- **Tradeoff:**
  - no machine-readable `code` and no field-level details in error bodies;
  - one more error type;
  - two documented mappings (HTTP table, socket join), not one;
  - conflicts are counted only on the HTTP path;
  - the mapper is the single point every HTTP error goes through, so a table mistake hits every route (the table test guards it).
- **Revisit when:**
  - a client needs to branch on error codes, or a public or second client appears (reopens D as a versioned contract change);
  - a non-HTTP entry point saves documents (reopens M3);
  - the UI asks for field-level errors;
  - a second socket message can fail with these errors (then consider the shared code table).
- **Amendment (2026-11-22, approved by the Software Architect in the 5c plan, B1): `route()` lets `ApplicationError` through.** The text above says "`route()` is unchanged"; that missed that `route()` turns every rejection that is not an `AppError` or `DomainError` into `StorageUnavailableError` (503). Without the change every 404 and 409 a use case throws would answer 503. `route()` now passes `AppError`, `DomainError` and `ApplicationError` unchanged; its signature and every other path stay as they were (`tests/unit/middleware.test.js` unchanged). Proof: `tests/unit/error-table.test.js` (each application code through `route()` and the mapper), with a mutation check (the pass-through removed: the test fails).

## P5-D4. Side-effect coordination

**Affects:** FR5, NFR1, NFR3, AC5, AC6; P4-D5 (5a), P4-D6. **Status:** final (C2 with h1, no outbox now, 5a kept, approved with the effect-error correction, and every field explained back and confirmed by the architect, 2026-11-22).

- **Choice:**
  - **Coordination (C2): one in-process dispatcher** in the application layer, `dispatch(events, context)`, with one map from event type to effect. It is injected into the use cases as a function; a use case calls it once, after its write committed. It runs synchronously and is not awaited (fire-and-forget, as today). Its handlers get the real-time port; use cases never see it.
  - **The map:**

    | Event | Effect |
    |---|---|
    | DocumentCreated | none |
    | DocumentSaved | broadcast `saved { docId, version, hash }` |
    | DocumentRestored | broadcast `saved { docId, version, hash, restored: true }` |
    | CollaboratorAdded | none (a new member has no sockets on the document yet) |
    | CollaboratorLevelChanged | `disconnectFromDoc(docId, userId)` |
    | CollaboratorRemoved | `disconnectFromDoc(docId, userId)` |
    | DocumentDeleted | `disconnectFromDoc(docId)` (everyone) |

    Effects with no event behind them, staying that way:
    - the conflict metric (from an error, P5-D3 M1);
    - the session sweep and CheckLiveAccess disconnects (a periodic correction, U15);
    - logout's `disconnectSession` (AuthService);
    - the HTTP and error metrics (the access log).
  - **The `saved` hash (h1):** the use case passes the write result as `context` (`{ saved }`); the `saved` handler computes `sha256(saved.content)` and uses `saved.version`. Events stay ids-only (P4-D6). The application layer uses `node:crypto` (a Node built-in, not a framework); P5-D5's import rule allows it.
  - **No phantom events:** domain methods push events onto the in-memory aggregate before the write. A use case pulls and dispatches only after the awaited write resolved successfully; if the write throws or returns null, the aggregate is dropped with its events.
    - U2: after `documents.create`.
    - U4, U13: after `saveContent` returns the row (null -> the lost-write `conflict`, no pull).
    - U5: after `documents.delete` returns true.
    - U8, U9, U10: the use case keeps the aggregate built inside `decide` in an outer variable and pulls after `changeAccess` resolved (after COMMIT). A throw in `decide` rolls back and passes through; null means `decide` was never called; `decide` runs exactly once.
  - **Deliberate behaviour change: an effect error never turns a committed write into an error answer.** The dispatcher catches and logs each handler's error. Today `broadcastToDoc` and `disconnectFromDoc` are synchronous with no try/catch, so a synchronous throw after the commit reaches `route()` and a committed save answers 503; with the catch it answers 200 (the write did happen, and a 503 would make the client believe it did not).
  - **No outbox now.** Every effect is a best-effort live notification with a repair: a missed `saved` -> the client resyncs on its next mismatched delta (R2) or reload; a missed disconnect -> CheckLiveAccess within one sweep interval. Same guarantee as today.
  - **P4-D5 5a kept:** one port call is the transaction boundary (`saveContent` writes content and revisions in one statement; `changeAccess` holds its transaction around `decide`). Use cases never open transactions.
  - **Proof:**
    - AC5: a use case run with a dispatcher that drops events gives zero broadcasts and zero disconnects on `tests/fakes/memory-realtime.js`; with the real dispatcher the effects appear; one test per map entry.
    - Phantoms: use-case unit tests with a repository that returns null, one that throws, and one whose `decide` throws: the dispatcher records zero events. Mutation check: pull before the write, and these tests must fail.
    - Effect error: a dispatcher handler that throws still gives 200 and logs the error. Mutation check: remove the catch, and that test must fail.
    - Unchanged: the frozen real-time payload tests (`tests/api/realtime.test.js`, the PUT `saved` exactly `{ docId, version, hash }`), `tests/api/revisions.test.js` (`restored: true`), `tests/stack/access-live-phase4.test.js` (disconnects across replicas).
  - **Performance:** an in-process loop over 0-2 events and one map lookup per write; no extra I/O; one hash as today. Measured at the end of Phase 5 with same-session paired runs (P4-D5 method): A = `91fe0fd`, B = the Phase 5 as-built, 3 + 3 alternating, the frozen load test at 100 and 400 writes/s, medians compared; trigger P4-D5's "roughly doubles". This measures all of Phase 5 together; the dispatcher's share cannot be isolated.
- **Why:**
  - FR5 and AC5: every effect happens because of an event, through one map that one set of tests checks.
  - NFR3: use cases get the dispatcher as a function; tests use a recording dispatcher or the real one with the in-memory real-time fake.
  - NFR1 and P4-D6: events stay ids-only; the hash comes from the write result.
  - Resilience: no phantom effects for failed writes, and a failing effect cannot misreport a committed write.
  - Performance: no outbox write on the hot path; no extra I/O in dispatch.
  - P4 FR3: keeping 5a means a revision can never be lost between two writes.
- **Considered:**
  - **C1: direct calls after commit in each use case.** Advantage: simplest, explicit. Disadvantages: the event-to-effect mapping repeated in 6 use cases; every use case depends on the real-time port; no single place to test AC5.
  - **C2: in-process dispatcher (chosen).** Advantages: one map, one test point, use cases free of the real-time port. Disadvantage: one indirection.
  - **C3: a publisher port with an adapter.** Advantage: ready for out-of-process delivery. Disadvantages: a port, contract and adapter for one implementation; out-of-process delivery also needs an outbox.
  - **h1: hash in the `saved` handler from the write result (chosen); h2: a port method `broadcastSaved(...)` hashing in the adapter** (changes the port, the contract and both implementations); **h3: hash in the event** (breaks P4-D6; the domain cannot hash, `crypto` is banned by P4-D7a).
  - **Outbox now:** a reliable effect after a crash, at the cost of a write in every save transaction and a relay process; not needed while every effect is best-effort with a repair.
  - **Instead of 5a:** a unit-of-work port (use cases own transactions; a pooled connection held across application code); a revision insert from a `DocumentSaved` handler (history lost on a crash between the writes unless there is an outbox; two statements per save).
- **Switch condition:**
  - C2 -> C3 with an outbox when the first durable consumer appears (notification emails, an audit log, a search index), or when an effect becomes slow enough to delay the request or needs a retry.
  - Split the map by module when it passes about 10 handlers or a separate team must add handlers without touching the application layer.
- **Tradeoff:** effects stay best-effort and are lost if the process crashes after the commit (repaired by R2 and the sweep, not retried); one more indirection; `node:crypto` in the application layer; 5a stays an exception to "one aggregate per transaction"; DocumentCreated and CollaboratorAdded are dispatched to no handler; effects are local to the process.
- **Revisit when:** the first durable consumer appears (emails, audit, search); an effect becomes slow or needs a retry; the map passes about 10 handlers or a separate team owns handlers; write p95 roughly doubles in the paired runs; CQRS or event sourcing is adopted (Phase 6 analysis).
- **Amendment (2026-11-22, approved by the Software Architect after 5b): a failed effect is counted.** The dispatcher logs a failed effect with `log.error(..., 'unhandled')`, so it counts in `app_errors_total` with the existing kind `unhandled`. **Reason:** in Phase 4 a synchronous throw after the commit reached `route()` and was counted (as `storage`, with a 503); the deliberate change to a 200 answer must not also make the failure invisible to alerting. No new metric label, so no metric contract change. Proof: `tests/unit/effect-error.test.js` (a save whose broadcast throws answers 200, one log line, `errorKinds() == ['unhandled']`, the write stored; the same for a delete whose disconnect throws, 204), with mutation checks (the kind dropped; the catch removed).
- **Note (2026-11-23, accepted by the Software Architect after the 5c review):** an effect-error log line carries no `requestId`: the dispatcher logs with the application's `log`, not the request's (the Phase 4 503 path logged with the request ID). Accepted, because passing the request log would add a field to every use-case input, for effects that run after the answer anyway.
- **Measurement (2026-11-23, accepted by the Software Architect in 5e):** paired write p95, one session, alternating A/B three times each (A = `91fe0fd`, Phase 4 as built; B = `78c0100`, Phase 5 as built; the frozen load test, 60 s `writeLatencyMs.p95`): 100 writes/s A 9.4, 9.6, 9.5 ms / B 9.3, 9.7, 9.3 ms, medians 9.5 -> 9.3 ms (**0.98x**); 400 writes/s A 10.2, 11.0, 10.5 ms / B 10.6, 11.3, 10.0 ms, medians 10.5 -> 10.6 ms (**1.01x**). All runs passed with no 5xx and no failed request. The difference is within run-to-run noise; P4-D5's "roughly doubles" trigger is far away. This measures all of Phase 5 together; the dispatcher's share cannot be isolated.

## P5-D5. `src/application/` and the import rule

**Affects:** NFR1, AC3, FR2; SRC-D1 and P4-D7a (their "Revisit when": Phase 5 adds `src/application/` and merges the import-rule tests); the stability items "`server.js` the only composition root" and "`createApp(deps)`". **Status:** final (L2 with AuthService in `src/infrastructure/`, N3b, W1 and the merged test with 12 mutation checks approved, and every field explained back and confirmed by the architect, 2026-11-22).

- **Choice:**
  - **Layout (L2): one flat `src/application/` with seven files.**
    - `documents.js` holds U1-U5 and the shared private steps (load, lost write);
    - `sharing.js` U6-U10, `revisions.js` U11-U13, `realtime.js` U14-U15;
    - `mappers.js` (P5-D2), `errors.js` (`ApplicationError`, P5-D3), `dispatcher.js` (P5-D4).

    Each use case is still its own exported function with its own dependencies (P5-D1); a file groups them like the routes, it does not merge them.
  - **AuthService** (an infrastructure service, P5-D1 (a3)) lives in `src/infrastructure/auth-service.js`, flat beside `errors.js` and `log.js`; cookies and redirects stay in `src/web/http/routes/auth.js`.
  - **Import matrix:**

    | A file in | may import | must not import |
    |---|---|---|
    | `src/domain/` | relative paths inside `src/domain/` only (P4-D7a, unchanged; banned globals unchanged) | everything else, `node:` built-ins included |
    | `src/application/` | `src/application/`, `src/domain/`, the built-in `node:crypto` | `src/web/`, `src/infrastructure/` at runtime (ports and adapters are injected; JSDoc type references live in comments), any library (so no Express or Socket.IO: AC3) |
    | `src/infrastructure/` | `src/infrastructure/`; libraries only in `adapters/`, one site each | `src/web/`, `src/domain/`, `src/application/` |
    | `src/web/` | `src/web/`, `src/application/`, `src/infrastructure/errors.js` and `log.js`, **and from the domain only `src/domain/errors.js` (N3b: the error mapper must recognise `DomainError`)**; Express only in `app.js` | `src/infrastructure/adapters/` and `ports/`; any other domain file |
    | `server.js` | anything under `src/`; the only importer of `src/infrastructure/adapters/` | any library |
  - **Wiring (W1):**
    - `server.js` calls `createApplication({ documents, revisions, users, realtime, now, log })`, which returns the use cases and the dispatcher; it also builds AuthService;
    - it passes them in `createApp(deps)` (the name is kept; `deps` gains `application` and `auth`) and to the real-time handlers;
    - handlers never hold a repository.

    `tests/fakes/test-app.js` mirrors `server.js` with the in-memory ports; `tests/unit/public-collision.test.js` adjusts its `createApp` call.
  - **One test file, `tests/unit/layers.test.js`**, replacing `tests/unit/architecture.test.js` (Phase 3, frozen, allow-listed: deleted), `tests/unit/domain-boundary.test.js` (4a: deleted) and `tests/unit/layer-rules.test.js` (SRC-D1: deleted). Every old check stays a `test()` of its own under its old name (9), plus 3 new ones (12 at least; the unit floor only rises):

    | Check | Meaning |
    |---|---|
    | architecture self-check | unchanged; also reads `src/application/` |
    | architecture AC1 | libraries only in `adapters/`, Express only in `app.js`, `server.js` no library; now also over `src/application/` |
    | architecture AC5 | one import site per library; `fetch` only in the WorkOS adapter (unchanged) |
    | architecture AC2 | route files do not log, write error statuses or catch around `await` (`/healthz` exception) (unchanged) |
    | domain-boundary (1) | domain imports only inside `src/domain/` (unchanged) |
    | domain-boundary (2) | the 16 banned globals (unchanged) |
    | domain-boundary (3) | self-check with planted violations (unchanged) |
    | domain-boundary (4) | no owner field or level name in `src/web/http/`, `src/web/realtime/`, **and now `src/application/`** (the rights table lives only in the domain) |
    | layer-rules | infrastructure imports nothing from web, domain **or application** |
    | new: application rule | `src/application/` imports only `application`, `domain`, `node:crypto` (NFR1, AC3) |
    | new: web rule | `src/web/` imports no adapters or ports, and from the domain only `errors.js` (N3b) |
    | new: composition rule | only `server.js` imports `src/infrastructure/adapters/` |
  - **Allow-list (`tests/unit/phase3-tests-unchanged.test.js`), reason texts updated:**
    - `architecture.test.js`: "...; then merged into `tests/unit/layers.test.js`, claims unchanged (P5-D5)";
    - `tests/fakes/test-app.js`: "...; then builds the application and passes it in `createApp(deps)`, as `server.js` does (P5-D5 W1)";
    - `tests/unit/public-collision.test.js`: "...; then its `createApp` call gets the `deps` of P5-D5 W1, claim unchanged".

    An allow-listed file is excluded from the guard entirely, so any change to it passes: **P5-D6 must say how the allow-list is emptied** (the allow-listed files re-frozen at the new baseline) so that nothing stays unguarded.
  - **Mutation checks (12, one per rule):**
    1. a use case requires `express` (application rule, AC1);
    2. a use case requires `../web/ids` (application rule);
    3. a use case requires an adapter (application and composition rules);
    4. a use case requires `node:fs` (application rule);
    5. a route file requires `src/domain/document` (web rule);
    6. a route file requires a port (web rule);
    7. an infrastructure file requires `src/application/errors` (infrastructure rule);
    8. `src/web/app.js` requires an adapter (composition rule);
    9. `'viewer'` in `src/application/sharing.js` (check (4));
    10. `Date.now()` in a domain file (check (2));
    11. an empty `src/application/` (self-check);
    12. a second `require('pg')` outside the adapter (AC1, AC5).
- **Why:**
  - NFR1 and AC3: the application layer can reach no library and nothing in `src/web/`, so no web-framework type can enter a use case; the rule is a test, not a convention.
  - FR2: with W1 the handlers receive use cases only; they hold no repository to call.
  - `server.js` stays the only composition root (stability item), now also enforced by a test.
  - N3b: the domain error type is part of the contract the web maps (P5-D3); entities and value objects are not (NFR2, AC2). An explicit exception is more honest than a re-export.
  - L2 keeps per-operation use cases (P5-D1) without one-file boilerplate, within SRC-D1's flat-folder rule.
  - One test file gives one place for every layer rule, as SRC-D1 and P4-D7a planned.
- **Considered:**
  - **L1: one file per use case** (18 files and a subfolder; mostly boilerplate); **L2 (chosen)**; **L3: one big file** (about 350 lines mixing use cases, mappers, errors and the dispatcher).
  - **AuthService in `src/application/`** (beside the use cases, but it asks the domain nothing) vs **`src/infrastructure/`** (chosen, matches P5-D1's classification).
  - **N3a: re-export `DomainError` through the application** (one rule, but it hides the dependency) vs **N3b** (chosen).
  - **W2: build the application inside `createApp`** (no test file changes, but two composition roots and repositories held by the web layer) vs **W1** (chosen).
  - Keeping three test files vs one merged file (chosen).
- **Tradeoff:**
  - a file holds several use cases;
  - one named exception for the domain error type;
  - `node:crypto` in the application layer;
  - two allow-listed Phase 3 files change (`test-app.js`, `public-collision.test.js`), and one frozen Phase 3 test file is deleted with its claims moved, not dropped;
  - the scans still see only literal `require` calls (computed requires and dynamic imports are left to review).
- **Revisit when:** a resource file passes about 300 lines or a use case needs its own collaborators (split as in L1); a second entry point appears (it gets its own composition root); the project moves to ES modules or TypeScript (replace the scans, for example with a dependency checker); the web layer needs another domain file; the application layer needs another built-in.
- **Amendment (2026-11-22, approved by the Software Architect in 5a): the web rule starts with a ratchet list.** On the Phase 4 code `src/web/` still imports four domain files (`routes/docs.js` -> `document`, `revision`; `realtime/handlers.js` -> `document`, `access-level`), which go away only in 5c and 5d, while 5a must pass on that code. `tests/unit/layers.test.js` lists exactly these four imports; any other domain import in `src/web/` fails from 5a on, and each listed entry must still exist (a stale entry fails too), so it is deleted when its import is removed. **5d ends with an empty list.** Mutation check 5 uses `routes/auth.js` (which imports no domain file), and an extra check removes a listed import and sees the stale entry fail. Mutation check 11 (an empty `src/application/` fails the self-check) cannot run before the folder exists; it moves to 5d, where the self-check starts requiring the application files.
- **Amendment (2026-11-22, approved by the Software Architect in the 5c plan, A1): `createApplication` lives in `src/application/index.js`.** `server.js` and `tests/fakes/test-app.js` call this one function, so the list of use cases exists once; it returns the 13 use cases (15 after 5d) and the dispatcher only, so the shared steps that `documents.js` exports stay internal (`tests/unit/route-shape.test.js` checks the exported keys). **Tradeoff:** an eighth file in L2 (a ninth with `realtime.js` in 5d). Considered: `server.js` building each use case (the list repeated in `test-app.js`, where the two can drift); inside `dispatcher.js` or `documents.js` (two concerns in one file).
- **Amendment (2026-11-22, approved by the Software Architect in the 5c plan, C1): AuthService creates the session row.** The callback route makes one AuthService call (AC1): `completeLogin` checks the state, exchanges the code, maps the user, creates OUR session row and returns `{ token, maxAgeSeconds, nextPath }` (or a failure outcome); the web layer only sets the cookie (`setSessionCookie(res, token, maxAgeSeconds)` in `src/web/http/middleware/session.js`, which no longer writes storage). This keeps the storage write in the service and the cookie in the web layer. The max age travels with the token because the web rule forbids `src/web/` to import `auth-service.js`. Considered: two calls in the callback (the exchange, then `startSession`) with the callback as a named AC1 exception.
- **Amendment (2026-11-23, approved by the Software Architect in the 5d plan, D1a): the socket handshake and the session sweep stay in the real-time handlers.** They make no domain decision (P5-D1), so they stay in `src/web/realtime/handlers.js` with the session repository, as `requireUser` stays in the HTTP session middleware; only the join decision moved to U14 and the access check to U15 (`src/application/realtime.js`). `createRealtimeHandlers({ sessions, application, log })`. Considered: a new `src/infrastructure/realtime-sessions.js` service (no repository in the web layer at all, but one more file and one more moved flow for steps with no domain decision). **With 5d the web rule's ratchet list ended empty and its code was removed:** `src/web/` imports from the domain only `errors.js`, with no exception. The layers self-check now requires the eight `src/application/` files (P5-D5 mutation check 11 ran in 5d: an empty folder fails it).

## P5-D6. Freezing the Phase 4 test files

**Affects:** AC6; the stability item "prior tests change only with the architect's approval"; P4-D7d (the Phase 3 guard); P5-D5 (its allow-list changes). **Status:** final (Option A approved, and every field explained back and confirmed by the architect, 2026-11-22).

- **Choice:**
  - **Freeze now, at `91fe0fd`** (the DEL-1 side-task commit, the last commit before Phase 5), in sub-phase 5a, before any handler moves.
  - **A new guard `tests/unit/phase4-tests-unchanged.test.js` replaces `tests/unit/phase3-tests-unchanged.test.js`:**
    - every file in `tests/` that existed at `91fe0fd` must stay byte-identical to it;
    - the `package.json` scripts must be unchanged since `91fe0fd`;
    - no test file may skip, mark todo or run only some tests (one named exception, `tests/workos/staging.test.js`, as before). These two checks move over from the old guard.
  - **The Phase 3 allow-list is emptied** by this baseline: the files it had opened are re-frozen in their `91fe0fd` state, and the list goes away with its file.
  - **The new allow-list names the kind of change allowed:**
    - **deleted** (the guard checks the file is absent): `tests/unit/architecture.test.js`, `tests/unit/domain-boundary.test.js`, `tests/unit/layer-rules.test.js` (merged into `tests/unit/layers.test.js`, P5-D5), `tests/unit/phase3-tests-unchanged.test.js` (replaced);
    - **modified** (excluded from the byte check, each with its reason): `tests/fakes/test-app.js` and `tests/unit/public-collision.test.js` (the wiring of P5-D5 W1);
    - **floors**: `tests/test-counts.json`, where each floor may only rise against `91fe0fd`.
  - **The Phase 1-2 guard** (`tests/unit/prior-tests-unchanged.test.js`, `296990d`) stays as it is and separate: it is frozen with no exceptions (P3-C), and merging it would itself be an exception.
  - Mutation checks (5a): a changed frozen Phase 4 file; a changed re-frozen Phase 3 file (for example `tests/unit/handlers-docs.test.js`); a "deleted" file restored; a floor lowered; a planted skip.
- **Why:**
  - AC6: Phase 5 rewrites the handlers, and the Phase 1-4 tests are what prove the observable behaviour did not change; they are guarded during exactly that work.
  - The P5-D5 requirement: nothing stays unguarded except the two named "modified" files; a "deleted" entry is checked as absent, not excluded.
  - Same pattern as Phase 4 (frozen against the previous phase's last commit at the start of the phase).
- **Considered:**
  - **A: freeze now at `91fe0fd` (chosen).** Advantage: Phase 4 tests guarded during the move; the Phase 3 allow-list disappears. Disadvantage: an allow-list carried through Phase 5.
  - **B: freeze at the end of Phase 5.** Advantage: an empty allow-list at the freeze. Disadvantages: the Phase 4 tests are unguarded while the handlers move; the Phase 3 allow-list keeps growing.
  - Merging the Phase 1-2 guard into the new one: one guard file, but it would change a file frozen with no exceptions.
- **Tradeoff:** an allow-list of two modified files during Phase 5; two guard files (Phase 1-2, Phase 4) instead of one.
- **Revisit when:** Phase 6 starts (re-baseline at the last Phase 5 commit); a Phase 5 sub-phase must change another prior test file (a new decision).
- **Revisit note (2026-11-24, Phase 6):** the trigger "Phase 6 starts" fired; the re-baseline was replaced by a second check, and the guard stays at `91fe0fd` (P6-D1). The pinned files (`tests/unit/golden-shapes.test.js`, `tests/unit/key-pins.test.js`) are not re-baselined: they stay pinned by sha256, and since they exist at `ca42573` the P6-D1 check covers them too.
- **Amendment (2026-11-22, approved by the Software Architect in the 5a review): the 5a characterization files are pinned by content hash.** The guard holds a second list, `pinned`: `tests/unit/golden-shapes.test.js` and `tests/unit/key-pins.test.js`, each with its sha256; any change to either fails the guard. **Reason:** the P5-D2 characterization tests are the proof that the move changed no byte, but they did not exist at `91fe0fd`, so the byte check alone does not cover them; a later sub-phase could edit the proof together with the code. **Effect:** a sixth guard check and a sixth mutation check (edit a golden test, the guard fails). Changing a pinned file needs a new decision, like any other frozen file; the list is re-baselined with the rest at the start of Phase 6.

## P5-D7. P3-A revisit (suite speed)

**Affects:** P3-A; the test runs at the end of each sub-phase. **Status:** final (Option A approved, and every field explained back and confirmed by the architect, 2026-11-22).

- **Choice:** keep `npm test` as it is, with a new trigger (replacing the trigger of the 2026-11-19 revisit).
- **Why:**
  - Last full run (DEL-1, 2026-11-22): unit 0.7 s, docs 0.1 s, api 71.7 s, load 348.9 s, stack 989.5 s; about 1411 s (23.5 min). Stack and load are 95% of it.
  - Speeding them up means touching timing-sensitive tests (failover, monitoring, the 61 s P4-D4 wait) in the phase that must keep them stable (AC6).
  - Phase 5 adds mostly unit tests (well under 1 s) and a few api tests.
- **Considered:**
  - **A: keep, new trigger (chosen).** Advantage: no prior test touched. Disadvantage: about 24 min per full run.
  - **B: shorten now** (stack files in parallel test projects, or the P4-D4 floor injected in tests). Advantage: a faster run. Disadvantages: flaky timing on one machine, or a changed Phase 4 test and domain constant.
- **Tradeoff:** about 24 minutes for the full run before each commit.
- **Revisit when:** a full run passes 30 minutes; the stack group passes 20 minutes; Phase 6 starts; CI becomes the bottleneck.
- **Revisit note (2026-11-24, Phase 6):** the trigger "Phase 6 starts" fired; `npm test` is kept as it is, with one full run at the end of Phase 6 (P6-D2).
- **Amendment (2026-12-03, approved by the architect): split the test run into a fast set and a full set (option 3 of the 2f-5 trigger).** The trigger "a full run passes 30 minutes" fired: the 2f-5 full run measured 1,815 s (30.3 min: unit 3.1 s, docs 0.1 s, api 77.3 s, load 454.4 s, stack 1,255.5 s).
  - **Choice:** the **fast set** is the unit, docs and api groups; it runs before each commit. The **full set** is the whole of `npm test` (the fast set plus load and stack); it runs at the end of each sub-phase and at the end of a phase. After every commit the clean-checkout and clone-mode deploy tests still run. This replaces "keep `npm test` as it is" for the commit gate; `npm test` itself is unchanged, and no script was added (the architect updates the testing rule in `HowToWork.md` himself).
  - **Why:** load and stack are about 95% of the run (454.4 s + 1,255.5 s of 1,815 s), and a full run before every commit is what pushed it over 30 minutes; the fast set takes about 1.5 minutes. NFR2 and the stack's AC tests are still run in full at every sub-phase end.
  - **Considered:** (1) keep as it is: no prior test touched, a 30-minute gate on every commit; (2) stack files in parallel on separate test projects: faster, but touches timing-sensitive tests on one machine; (4) shorten the long fixed waits: edits frozen tests. Option 3 touches no test.
  - **Tradeoff** (DRAFT until the architect confirms he can explain it): a stack-level regression is found at the sub-phase end, not at the commit that caused it.
  - **Revisit when** (DRAFT, proposed by the assistant): a stack-level regression found at a sub-phase end costs more than the commits it was hidden behind; the full run passes 45 minutes; CI exists and can run the full set on every commit.

---

# Phase 6: Capstone analysis (ADR portfolio, scaling roadmap, pattern and architecture analyses)

**Status: Phase 6 complete (2026-11-24):** plan `68bf059`, `850211e`, `e8859f5` (`phase6-plan.md`); W1 `ef63206` (T.1, T.2, `adrs/README.md`), W2 `607d369` (`scaling-roadmap.md`, P6-D5 amendment), W3 `a5a3d89` (`phase6-analysis.md`, P6-D6 amendment), W4 the full `DEPLOY_SOURCE=worktree npm test` on `a5a3d89` (exit 0, every group at its floor, about 1,406 s), W5 the commit that adds this line, the diagram note and `phase6-summary.md` (the summary for the next phase). Phase 6 is analysis only: it changes no code the server runs. Deliverables (worksheet): `adrs/NNNN-slug.md` (a view of this log, past decisions only), `scaling-roadmap.md`, `phase6-analysis.md`, and an optional PoC on a branch cut from `CollabDoc` and never merged into it. The Phase 6 verdicts (CQRS, Event Sourcing, microservices, pick-one / pick-never) are recorded in `phase6-analysis.md` and in this log, not as new ADRs.
- Fields marked **DRAFT** are not final until the architect confirms they can explain them.
- In Phase 6 documents, ACn means a Phase 6 id; earlier ids carry their prefix (P2-, P3-, P4-, P5-).

## Context

### Requirements referenced
| AC | Acceptance criterion |
|---|---|
| AC1 | The ADR portfolio covers the material decisions of Phases 1-5; each ADR has Context / Decision / Alternatives Considered / Consequences with substantive content; alternatives are real options with honest tradeoffs. |
| AC2 | The scaling roadmap has progressive stages with concrete break points, architectural changes and rough cost per stage. |
| AC3 | The analysis document covers all five analyses, grounded in this codebase (file and class names, phase decisions). |
| AC4 | (Only if the PoC is attempted) the PoC branch exists, the prototype runs, and a one-page write-up compares what was learned with what the analysis predicted. |
| AC5 | All Phase 1-5 tests still pass; no regression. |

Worksheet constraints: no major architectural rewrites (the optional PoC, on its own branch, is the only code change the worksheet permits); ADRs reflect decisions actually made; all previous tests still pass.
Automated checks (architect, 2026-11-24): AC1-AC3 are checked for structure only (ADR file names, the four headings, every file path cited in `phase6-analysis.md` exists in the repo); content quality is judged by a fresh reviewer, not a test.

## P6-D1. Test baseline (P5-D6 revisit)

**Affects:** AC5; P5-D6 ("Revisit when: Phase 6 starts"); the worksheet constraint "the PoC is the only code change". **Status:** final (Option A approved, and every field explained back and confirmed by the architect, 2026-11-24).

- **Choice:**
  - The P5-D6 guard `tests/unit/phase4-tests-unchanged.test.js` stays as it is, at `91fe0fd`; it is not edited.
  - Phase 6 adds only new test files, in `tests/docs/`; the only existing test file that changes is `tests/test-counts.json` (the docs floor rises).
  - A new Phase 6 check (see P6-D2) asserts that no test file that existed at `ca42573` (the last Phase 5 commit) is modified, deleted or renamed, except `tests/test-counts.json`, whose floors may only rise.
- **Why:**
  - The worksheet's constraint 1 is read literally: the PoC is the only code change permitted, so every test file added is a deliberate, recorded exception, and the smallest one is chosen.
  - Adding files needs no change to a guarded file: the P5-D6 guard checks only files that existed at `91fe0fd` (status D, M, R, T), and the `tests/docs/*.test.js` glob already picks up new files, so the guarded `package.json` scripts stay unchanged.
  - Without the second check, the test files Phase 5 added (`layers.test.js`, `route-shape`, `error-table`, `effect-error`, `socket-mapping`, the `application-*` tests, `helpers/application.js`, the guard itself) and the two allow-listed files (`tests/fakes/test-app.js`, `tests/unit/public-collision.test.js`) would be unguarded; the check closes that gap without editing the guard.
- **Considered:**
  - **A: only new `tests/docs/` checks, the guard kept at `91fe0fd`, extended by the Phase 6 check (chosen).** Advantage: no existing test file edited except the floors; the smallest exception to constraint 1. Disadvantage: P5-D6's planned re-baseline is not done; protection comes from a second check.
  - **B: A plus the re-baseline of the guard at `ca42573`.** Advantage: one guard, the allow-list closed, as P5-D6 planned. Disadvantage: edits an existing test file, a larger exception to constraint 1, and the guard needs its mutation checks again.
  - **C: no code at all.** Advantage: constraint 1 followed to the letter. Disadvantage: AC1-AC5 have no automated test (against the working rules); "no runtime change" proven by review only.
- **Tradeoff:** P5-D6's planned re-baseline is not done; protection of the prior test files comes from a second check, not from the guard; adding test files is a recorded exception to the worksheet's "only the PoC changes code".
- **Revisit when:** a later phase changes runtime code or prior tests again; then a real re-baseline is needed.

## P6-D2. Proving no runtime change, and the suite-speed revisit (P3-A / P5-D7)

**Affects:** AC5; P3-A and P5-D7 ("Revisit when: Phase 6 starts"); the test-run rule. **Status:** final (Option B approved, and every field explained back and confirmed by the architect, 2026-11-24).

- **Choice:**
  - A new check `tests/docs/phase6-no-runtime-change.test.js`, run with every docs run (before each commit, and in the fresh clone by `tests/stack/clean-checkout.test.js` after it):
    - `git diff --name-only ca42573` and the untracked files (`git ls-files --others`) over `src/`, `public/`, `server.js`, `scripts/`, `db/`, `nginx/`, `monitoring/`, `docker-compose.yml`, `Dockerfile`, `.dockerignore`, `.env.example`, `package.json`, `package-lock.json` are both empty;
    - the P6-D1 assertion on the prior test files.
  - Mutation checks (five): a `src/` file changed; `tests/fakes/test-app.js` changed; a new untracked file in `src/`; a prior test file deleted; a floor lowered in `tests/test-counts.json`. Each must fail the check; all restored.
  - While the check passes, the test-run rule applies: `npm run test:unit` and `npm run test:docs` before each commit, the clean-checkout and clone-mode deploy tests after it.
  - **One full `DEPLOY_SOURCE=worktree npm test` at the end of Phase 6**, before the summary commit.
  - **P3-A / P5-D7: keep `npm test` as it is** (the trigger "Phase 6 starts" fired; the answer is unchanged).
- **Why:**
  - AC5: if no runtime file and no prior test file changed since `ca42573`, the code under test is the code that last passed.
  - The last full run was at the end of 5d, before the 5d review fixes (those were re-run as unit, api and the five real-time stack tests, 109/109), so `ca42573` itself never had one complete `npm test`; the one final run closes that gap and also catches drift from the floating image tags (`node:22-alpine`, `postgres:16-alpine`, `redis:7-alpine`, `nginx:1.27-alpine`).
  - Splitting or shortening the suite would change the runner, the guarded `package.json` scripts and timing-sensitive tests, against constraint 1 and AC5.
- **Considered:**
  - **A: the diff check only, no full run.** Advantage: no 24-minute runs. Disadvantage: `ca42573` never proven by a complete run.
  - **B: the diff check plus one full run at the end (chosen).** Advantage: AC5 proven on the final commit; environment drift caught. Disadvantage: one 24-minute run; a failure may come from the environment.
  - **C: split or speed up `npm test` now.** Advantage: a faster suite. Disadvantage: changes the runner, the guarded scripts and timing-sensitive tests; against constraint 1. Rejected.
- **Tradeoff:** one 24-minute run; a failure there may come from floating image tags, not from Phase 6. The check needs the git history that contains `ca42573` (a shallow clone fails with a clear message), and it fails on the PoC branch by design.
- **Revisit when:** a full run passes 30 minutes; the stack group passes 20 minutes; CI becomes the bottleneck; the next phase that changes runtime code.

## P6-D3. ADRs as a view of the decision log

**Affects:** AC1; `adrs/`. **Status:** final (approved, and every field explained back and confirmed by the architect, 2026-11-24).

- **Choice:** the ADRs in `adrs/0001`-`0013` are a view of this log, covering past decisions only (Phases 0-5 and the side tasks). Each ADR names its source decision ids; Context = the real context plus Why, Decision = Choice, Alternatives Considered = Considered, Consequences = Tradeoff plus Revisit when. Phase 6 verdicts live in `phase6-analysis.md` and this log, not as new ADRs.
- **Why:** HowToWork makes this log the single source of truth; the worksheet asks for ADRs in a 4-field shape. A view keeps one record and still satisfies AC1.
- **Considered:** ADRs as a second, independent record (each written fresh from the code); advantage: reads like a real ADR history; disadvantage: two records drift and nobody knows which one is true. Phase 6 verdicts as ADRs too; advantage: one place for every decision; disadvantage: mixes analysis of options not taken with decisions actually made and built.
- **Tradeoff:** no second independent record: if the log and an ADR disagree, the log wins; T.1 (`phase6-plan.md`) checks that the ADRs cite ids that exist in the log and that every log decision is mapped or listed as left out.
- **Revisit when:** the team adopts ADRs as the primary record (then the log becomes the view, or is retired).

## P6-D4. The code-level diagram comes from the import matrix

**Affects:** AC3 (Analysis 1, item 1.5); `phase6-analysis.md`. **Status:** final (approved, and every field explained back and confirmed by the architect, 2026-11-24).

- **Choice:** the code-level diagram in `phase6-analysis.md` is generated from the import matrix in `tests/unit/layers.test.js` (layers, allowed dependencies, the composition root), so it shows exactly what the test enforces. It sits next to the cumulative deployment diagram, not inside it.
- **Why:** a diagram drawn from the enforced rule cannot claim a boundary the code does not keep; the worksheet asks for layers, boundaries and dependencies.
- **Considered:** reuse the cumulative diagram; advantage: no new drawing; disadvantage: it is a deployment view and does not show code boundaries. A hand-drawn class diagram; advantage: can show calls through ports; disadvantage: nothing checks it against the code, so it can lie.
- **Tradeoff:** the diagram shows allowed imports, not runtime calls through injected ports.
- **Revisit when:** `tests/unit/layers.test.js` changes, or a module rule (P6-D7) is added.

## P6-D5. Scaling roadmap inputs (stage unit, cost method, storage figures)

**Affects:** AC2; `scaling-roadmap.md`. **Status:** final (answers S1-S3 approved, and every field explained back and confirmed by the architect, 2026-11-24). The roadmap itself is not written yet.

- **Choice:**
  - **S1, stage unit: concurrent users.** Stages MVP 1,000 (P1 sizing), 10K (NFR4 10x), 100K (year-1 target), 1M (extrapolated; an assumption). Registered users, writes/s, ingress and sockets follow from the P1 and Phase 2 sizing tables in this log.
  - **S2, cost method C (hybrid):** a dollar figure only where a source exists (WorkOS pricing as recorded in Phase 2; one page of AWS EC2 on-demand pricing, one instance type, fetched with URL and date); every other cost is expressed in units of that one instance price, and nothing else is priced. Every cost figure states its source or is marked as an assumption.
  - **S3, history storage:** the 4a storage math in P4-D4 is the sourced upper bound (about 0.2 TB/year at MVP with the time rule, 0.4 TB/year with the change-of-saver rule; 2 and 4 TB/year at 10x). A second figure is shown next to it and marked as an assumption: 8 active hours a day instead of 24 (about 70 GB/year at MVP with the time rule). The roadmap must not contradict the log.
  - **10K break point:** the DB pool (2 replicas x 20 = 40 connections) against Little's law, 4,000 writes/s x 10.6 ms is about 42 writes in flight. The 10.6 ms was measured at 400 writes/s; at 4,000 the service time is likely longer, so the pool limit is reached earlier than this estimate.
- **Why:** AC2 asks for concrete break points and rough cost per stage; using the log's own units and figures keeps the roadmap consistent with the decisions it extends, and the hybrid method avoids invented prices.
- **Considered:**
  - S1 registered users as the stage unit. Advantage: matches marketing figures. Disadvantage: every number shifts down 10x and no longer matches the P1 sizing.
  - S2 A, list prices for everything. Advantage: one currency throughout. Disadvantage: many prices to fetch and keep current, and false precision for stages that are far from measured.
  - S2 B, relative units only. Advantage: no outdated prices. Disadvantage: AC2's "rough cost" stays abstract; the WorkOS cliff at 1M MAU is invisible.
  - S3 only the 8-hour estimate. Advantage: a more realistic number. Disadvantage: contradicts the sourced 4a figure in the log.
- **Tradeoff:** the roadmap numbers are estimates, not measurements: everything comes from the Phase 1 sizing assumptions; the 1M stage and every cost in units are order-of-magnitude only; the fetched price ages; the history figure is an upper bound (24-hour typing, no retention policy), and the 8-hour figure is only an assumption.
- **Revisit when:** real traffic or load measurements replace the P1 assumptions; a retention policy for revisions is decided; a real hosting provider is chosen (its prices replace the reference page).
- **Amendment (2026-11-24, approved by the Software Architect after the W2 review, finding H2): the 10K break point is revision history plus backups, not the pool.** The "10K break point" bullet above is replaced by this; the rest of P6-D5 is unchanged. Every field was explained back and confirmed by the architect (2026-11-24).
  - **Choice:**
    - **First 10K break point: revision history plus backups.** P4-D4's storage trigger (the revisions table passes 100 GB, or the hourly dump no longer finishes within its hour, or backups pass 70% of the disk) fires in about 9-18 days at 10K: 100 GB at 2-4 TB/year (the P4-D4 4a upper bound at 10x). Every one of the 31 dumps holds all history, so 100 GB of revisions is about 3 TB of dumps (raw upper bound; `pg_dump -Fc` compression not measured).
    - **Second: write load on one Postgres primary.** 4,000 writes/s of 20 KB full text (about 80 MB/s of row rewrites plus WAL) is not the "several thousand small-row writes per second" D2 counts on for one node.
    - **The pool is a tuning note, not a break point:** between about 16 busy connections (P4-D7b 7b-5, about 2 ms per query, not measured) and about 42 (Little's law with the 10.6 ms write p95, the original P6-D5 figure) out of 40. The upper figure overstates it (a p95 instead of the mean, end-to-end time including nginx and Node); a PUT also takes three separate pool checkouts (session lookup, load, save), not one connection held for the whole request. Fixed by config (`max: 20` in `src/infrastructure/adapters/postgres.js`, a pooler), not by architecture.
  - **Why:** the pool is a config value, and P4-D7b already estimated it at about 40% use at 10x. What breaks is storage: every save that records a revision keeps a full 20 KB copy (P4-D4 4a), the revisions table passes the 100 GB trigger within weeks at 10K, and every backup dump holds all of it. The W2 fresh reviewer also found that the only measurement saves compressible `'x'` text and never records a revision (`tests/load/load.test.js` lines 168-170, 60 s runs against a 10-minute time rule), so it cannot speak for real storage or write cost.
  - **Considered:**
    - **Keep the pool as the 10K break point (the original P6-D5 bullet).** Advantage: one Little's-law line, easy to present. Disadvantage: it is a config value, it contradicts P4-D7b's estimate, and it uses a p95 end-to-end time where Little's law needs the mean hold time.
    - **Write load on one primary first.** Advantage: an architectural limit, not a config one. Disadvantage: D2 places one node at several thousand writes/s, and nothing measures 20 KB writes at 4,000/s, while the storage trigger is a dated certainty from the log's own math.
    - **History plus backups first (chosen).** Advantage: follows from the log's own P4-D4 trigger and arithmetic; it is architectural (retention, compression, delta storage, history outside the dumps). Disadvantage: it is an upper bound (24-hour typing, no retention); with the 8-hour assumption it takes about 3 times longer (about 4-7 weeks), still weeks.
  - **Tradeoff:** we give up the simpler pool story; the 10K break point now depends on the history upper bound, not on a measured latency.
  - **Revisit when:** a retention policy for revisions is decided; or a real load test with realistic content measures the pool.

## P6-D6. Verdicts: CQRS, Event Sourcing, microservices (analyses 5.2-5.4 and 5.6 of the worksheet)

**Affects:** AC3; ADR 0011 ("Revisit when: events must be kept or replayed"), ADR 0003, ADR 0005, ADR 0012; P5-D4. **Status:** final (approved, and every field explained back and confirmed by the architect, 2026-11-24). Method: three independent perspectives (A operations and cost, B domain and DDD, C interviewer), compared in a vote table in `phase6-analysis.md`.

- **Choice:**
  - **CQRS: not now; later, for the list and search side only.** The document body, the version, join, access and `/api/auth/me` stay strongly consistent on the write model. First step when triggered: a projection updated in the same transaction, before any asynchronous read model.
  - **Event Sourcing: do not adopt.** Snapshots (ADR 0010) and ids-only events (ADR 0011) stay.
  - **Microservices: at most three services** (documents including revisions, real-time, identity), extracted in the order **real-time first, identity last**; documents and revisions are never split. Prerequisites before the first extraction: an outbox in the save transaction, event ids, a broker, and request tracing across services. Cross-service flow example: remove collaborator -> outbox row -> broker -> idempotent real-time consumer disconnects the user; the access sweep stays as the backstop.
- **Why:**
  - CQRS: reads and writes are the same small rows today (20 KB documents, write p95 9-11 ms measured); the only read that grows with users is the document list. Read p95 < 200 ms is asserted only at 100 writes/s; the 400 writes/s run is report-only (`tests/load/load.test.js`), so that report is the first place the trigger would show.
  - Event Sourcing: live `edit` deltas are unordered and not authoritative (ADR 0006, last write wins with 409), so they cannot be the event stream; storing every save as an event is about 346 GB/day at the MVP average of 200 saves/s x 20 KB (assumption: full-text events, MVP load from the Phase 1 sizing). A CRDT or OT move would bring its own operation log, which is the point to reopen.
  - Microservices: one team of one, one host, one database; the benefit (independent deploy and scale) has no user yet. Microservices mainly solve team contention; load is solved first inside the monolith (more replicas, a bigger Redis). Real-time is first because it loads no data, its effects are already best-effort (ADR 0011), and it already has a separate scaling profile (4,000 msg/s of deltas at MVP vs 400 writes/s), no database writes in the relay, and Redis as its only shared dependency. Identity is last because every request depends on it.
  - Conway: one stream-aligned team per service plus a platform team and a client/UX team; with one developer the law argues for one deployable.
- **Considered:**
  - CQRS on all reads now. Advantage: one pattern everywhere. Disadvantage: stale reads of the body and version break the 409 model (R1-R9) and access checks.
  - Event Sourcing for revisions only. Advantage: an exact history. Disadvantage: the 10-minute snapshot rule already answers the history FRs; replay and schema versioning cost with no reader.
  - Five or more services (a separate revisions or sharing service). Advantage: smaller units. Disadvantage: the save and its revision are one transaction today (P4-D5 5a); splitting them needs a saga for every save.
  - Identity first. Advantage: the cleanest boundary (AuthService). Disadvantage: every request then crosses the network; the most risk for the least gain.
- **Tradeoff:** later, CQRS means accepting a list that lags the write (never the body, version, join or access/me: a stale access read is a security bug); no keystroke-level audit or replay, and history is the nearest snapshot ("3 pm last Tuesday" is not the exact state); no independent deploys per team; no read scaling beyond Postgres until triggered; one deploy unit, so one bad deploy takes down documents, live editing and sign-in together; one shared database stays the single point of failure.
- **Revisit when:**
  - CQRS: read p95 near 200 ms in the 400 writes/s load report; Postgres CPU dominated by list or search reads; or the first durable consumer (search index) appears (ADR 0011 trigger).
  - Event Sourcing: the 409 metric forces a move to CRDT or OT (an operation log comes with it); or a contract or audit requirement needs save-exact history.
  - Microservices, **primary trigger: team and deploy contention**, for example more than one team blocked on the same deploy, or deploys queueing behind the full test run (assumption: at the measured 1,409 s full run, about 2.5 full runs per hour on one machine is the ceiling). **Secondary trigger: load**, real-time traffic needing a different number of instances than the API (assumption: around 10,000 concurrent users, from perspective C, not measured).
- **Amendment (2026-11-24, approved by the Software Architect after the W3 review, findings H1 and H2): why real-time goes first, and the CQRS trigger.** The verdicts above are unchanged. Two statements above are replaced: in Why, "real-time ... loads no data" and "Redis as its only shared dependency"; in Revisit when, the CQRS trigger "read p95 near 200 ms in the 400 writes/s load report" and "Postgres CPU dominated by list or search reads". Every field was explained back and confirmed by the architect (2026-11-24).
  - **Choice:**
    - **H1, the reason for real-time first:** real-time does read data: the socket handshake and U14 join read the session (`sessions.findLive`), U14 loads the document (`documents.load`), and the 60 s sweeps read sessions (`liveTokenHashes`) and levels (`levelsFor`). It is still the first extraction because it **writes no data and owns no table**, its effects are already best-effort with a repair (ADR 0011), and it scales differently (sockets and messages, not rows). The order (real-time first, identity last) is unchanged.
    - **H2, the CQRS trigger:** the p95 of `http_request_duration_seconds{method="GET",route="/api/docs"}` (the list: the method label separates it from `POST /api/docs`, which has the same route label; already collected per replica by `src/infrastructure/adapters/prometheus.js`) near 200 ms. "Postgres CPU dominated by list or search reads" stays only as "once a Postgres exporter is deployed". The first durable consumer (search index, ADR 0011) stays a trigger.
  - **Why:**
    - H1: the old wording was false in the code (`src/application/realtime.js`, `src/web/realtime/handlers.js`); the reasons that hold are that real-time writes nothing, owns no table, has best-effort effects and a different scaling profile.
    - H2: the old CQRS trigger could not fire: the load test never calls the list (`tests/load/load.test.js` reads only `GET /api/docs/:id`), and no Postgres CPU metric is collected (no Postgres exporter; `monitoring/prometheus.yml` scrapes only the app). The route histogram measures the list today.
  - **Considered:**
    - H1: keep the old wording. Advantage: a simpler story. Disadvantage: false in the code, the first thing an interviewer would check. Change the order (identity or documents first). Advantage: none found; identity is on every request, documents is the core. Disadvantage: more risk for less gain, as before.
    - H2: add the list to the load test. Advantage: the trigger shows in the existing report. Disadvantage: edits a frozen prior test file (P6-D1). Deploy a Postgres exporter now. Advantage: a real CPU metric. Disadvantage: a runtime and monitoring change in an analysis-only phase (P6-D2).
  - **Tradeoff:** H1: we give up the simpler "no data" story; after extraction real-time needs a few synchronous lookups to identity and documents, or a cache of them. H2: nothing given up.
  - **Revisit when:** H1: those synchronous lookups turn out to dominate real-time's latency. H2: the route label of `http_request_duration_seconds` changes.
- **Note (2026-12-01, trigger checked; P6-D6 not reopened; architect's instruction):** the Event Sourcing "Revisit when" names a move to a CRDT or OT, because it would bring an operation log. P2-F1 moves the editor to a CRDT (Yjs), so the trigger was checked. It does not apply:
  - P2-F1 part a stores a **merged state snapshot** (`documents.ydoc`) with `content` as its projection, not an update log; the update-log option (A2) was considered and not chosen. No ordered operation log and no event stream exists after 2f.
  - The move was not forced by the 409 metric (`doc_save_conflicts_total`); it was triggered by P2-D3b's own "Revisit when" (Phase 4 sharing created multiple editors).
  - Revisions stay text snapshots (P2-F1 part d, D1), so history is still the nearest snapshot, and the domain events stay ids-only (ADR 0011).
  - So "Event Sourcing: do not adopt" stands. The statements above about live `edit` deltas and the 409 model (R1-R9) describe the system before 2f. If an update log (A2) is ever adopted, this note no longer holds and the trigger is checked again.

## P6-D7. Modular monolith, and the pick-one / pick-never close (analysis 5.5 of the worksheet)

**Affects:** AC3, AC4; ADR 0008 (layers), P5-D5. **Status:** final (approved, and every field explained back and confirmed by the architect, 2026-11-24).

- **Choice:**
  - **Modular monolith: yes, as the step before any service extraction**, with three modules: **documents** (documents, sharing, revisions), **live** (real-time join, relay, sweep), **identity** (AuthService, sessions). Enforcement, when built: a cross-module import rule in `tests/unit/layers.test.js` (modules talk only through the application API and events). Not built in Phase 6.
  - **Pick-never: Event Sourcing** (the P6-D6 verdict). **No PoC branch;** AC4 does not apply.
- **Why:**
  - The three modules follow the three microservice candidates of P6-D6, so the module rule is the cheap rehearsal of the service boundaries; the layer rule already proves this kind of check works (P5-D5, 54 edges).
  - History stays inside documents because the save and its revision are one transaction (P4-D5 5a).
  - Pick-never is the honest close: the analysis shows Event Sourcing does not fit the conflict model, and a PoC would cost time with no decision behind it.
- **Considered:**
  - Two modules (documents, live; identity stays shared). Advantage: fewer rules. Disadvantage: identity's boundary, already clean as AuthService, is not enforced.
  - Four modules (revisions separate). Advantage: finer ownership. Disadvantage: breaks the one-transaction save.
  - Pick-one: the modular monolith as a PoC (a `live` module on a branch). Advantage: a working artifact for AC4. Disadvantage: code on a branch with no merge, and the rule can be proven without it.
- **Tradeoff:** no separate history module, because the save and its revision row are one atomic statement (P4-D5 5a); the module boundaries exist only on paper until someone builds the rule; no PoC, so the analysis has no measured result to compare against.
- **Revisit when:** a module boundary that the layers test cannot keep (split further or merge); a second developer or team joins; the microservices trigger of P6-D6 fires (build the module rule first); or a change touches two modules in one commit often enough to blur the line.

## Known gaps found in Phase 6

- **U15 reads the access rule directly.** `src/application/realtime.js` (U15 `checkLiveAccess`) calls `AccessLevel.allows`, while the comment in `src/domain/access-level.js` says `Document.can()` is the only reader. The rule has a third reader that the comment does not mention. Recorded only; no code change in Phase 6 (architect, 2026-11-24). Fix when runtime code next changes: route U15 through `Document.can()` or correct the comment.
