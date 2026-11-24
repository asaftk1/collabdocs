# ADR 0001: Node + Express backend, vanilla browser client

- **Status:** accepted (Phase 0); partly superseded: the single backend file by ADR 0008 (P3-D6, SRC-D1), the inline CSS by UI-D1. The runtime, Express and the vanilla client are still in place.
- **Date of the decision:** Phase 0. This record was written in Phase 6 (2026-11-24) from the decision log.
- **Source in the log (`architecture-decisions.md`):** P0-1, P0-4, P0-8, P0-9. Original text: `phase0.md` section 7; the stack itself: `phase0-spec.md` section 1.

## Context
- **The architect chose a familiar stack, and the Phase 0 spec recorded it.** `phase0-spec.md` section 1 prescribes "Node.js + Express (the only runtime dependency)" and a frontend of "vanilla HTML/JS, no framework, no bundler, served statically by Express". The stack was not weighed against other runtimes: the architect already knew it, so the effort could go into the architecture rather than into tooling.
- Phase 0 was a single-process prototype with four routes, no users and no real time: a list of documents, an editor for plain text, autosave. The spec also forbade abstractions in Phase 0.
- Reasons recorded at the time (P0-1, P0-4, P0-8, P0-9):
  - one runtime and one dependency (`express`), no build step, `npm run dev` as the only start command;
  - reopening a document is a normal URL (`doc.html?id=<uuid>`), so refresh and bookmarks work without a client router;
  - rich text would need an editor library;
  - the spec forbids abstractions in Phase 0.

## Decision
- **Backend:** Node.js with Express, the only runtime dependency in Phase 0. Today it runs on Node 22 (`Dockerfile`: `node:22-alpine`), and Express is imported in exactly one file, `src/web/app.js` (P5-D5).
- **Client:** vanilla HTML and JavaScript, with no frontend framework, no bundler and no build step, served as static files by `express.static` from `public/`.
- **Pages, not a single-page app:** separate static pages linked by plain URLs. There were two in Phase 0 (`index.html`, `doc.html`); today there are five (`login.html`, `index.html`, `doc.html`, `share.html`, `history.html`).
- **Plain text only:** the content is the value of a `<textarea>`.
- **Phase 0 only:** inline script and CSS in each page, and the whole backend in `server.js`.

## Alternatives Considered
Because the stack was chosen for familiarity, the backend runtime was not weighed in Phase 0. The options below are the ones recorded in the log for the client and the code shape.

Confirmed by the architect on 2026-11-24 (P0-1, P0-4, P0-8, P0-9):
- **A frontend framework with a build step** (for example a component framework and a bundler). Advantages: component structure, an ecosystem, shared client state. Disadvantages: a toolchain and a build step that Phase 0 did not need, and more to learn; also excluded by the spec ("no framework, no bundler").
- **A single-page app with a client router.** Advantages: smoother navigation, shared state between list and editor. Disadvantages: a router, and usually a framework.
- **A rich-text editor library.** Advantages: formatting. Disadvantages: a dependency, its own document model, and harder conflict handling.
- **Separate files and modules from the start.** Advantages: cleaner, testable parts. Disadvantages: contradicts the Phase 0 spec.

## Consequences
Confirmed by the architect on 2026-11-24 (P0-1, P0-4, P0-8, P0-9):
- **Given up:** frontend structure and framework tooling, so the vanilla pages are harder to grow. Each page has its own inline script with hand-written DOM code, and the client rules R1-R9 live in `doc.html` (ADR 0006). There is no single-page experience and no shared client state between pages. There is no formatting.
- **What it made possible later:** plain text keeps storage, the 409 conflict model and the live relay simple (ADR 0006: an edit is applied only on its exact base text). Rich text would change the conflict-resolution options.
- **Superseded parts (recorded in the log):** the single backend file was split into layers in Phase 3 (P3-D6) and regrouped by layer in SRC-D1 (`src/web/`, `src/application/`, `src/domain/`, `src/infrastructure/`). The inline CSS moved to one shared `public/app.css` with design tokens (UI-D1, UI-D2). The page scripts are still inline.
- **Revisit when:**
  - the UI needs shared components or state across pages, for example presence;
  - a second developer joins and needs enforced structure;
  - page loads become a visible performance problem (P0-4);
  - a requirement for formatted text appears (this also reopens ADR 0006).
