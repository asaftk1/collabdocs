# CollabDocs Phase 0 Spec

Phase 0 is the starter kit: the simplest working version. Messy is fine. Later phases fix what this one leaves out.
Content is plain text in a `<textarea>`.

## 1. Stack
- Node.js + Express (the only runtime dependency).
- Storage: one JSON file per document on local disk.
- Frontend: vanilla HTML/JS, no framework, no bundler, served statically by Express.
- Start: `npm run dev` (runs `node server.js`; `npm start` is the same). App at `http://localhost:3000` (`PORT` env var is the only override).

## 2. API (REST/JSON)
| Endpoint | Request body | Response |
|---|---|---|
| `GET /api/docs` | none | `200` `[{ "id", "title", "updatedAt" }]`, newest `updatedAt` first, no content |
| `POST /api/docs` | `{ "title": "My doc" }` | `201` `{ "id", "title", "content": "", "createdAt", "updatedAt" }`; `400` if title empty |
| `GET /api/docs/:id` | none | `200` full doc; `404` if missing |
| `PUT /api/docs/:id` | `{ "content": "..." }` | `200` updated full doc; `404` if missing |

- `PUT` changes `content` only; the title is fixed after creation.
- Errors are `{ "error": "message" }` with the status code.
- `:id` must match a UUID regex before any file access; an invalid `:id` returns `400`. A valid but unknown `:id` returns `404`.

## 3. Frontend layout
```
CollabDocs/
  package.json
  server.js          (Express app and all 4 routes)
  public/
    index.html       (document list + create form)
    doc.html         (editor: title + textarea), opened as doc.html?id=<uuid>
  data/              (JSON files; created at startup if missing; gitignored)
```
- Two static pages with plain links. `doc.html` has a "← All documents" link to `/`.
- Inline `<script>` and minimal inline CSS in each page.
- Editor autosaves: debounced (~1s after the last keystroke) `PUT`. Failure shows a plain `alert`/console error. There is no status indicator and no retry.
- On `beforeunload`, any pending (unsent) autosave is flushed immediately. The flush uses `fetch(..., { method: "PUT", keepalive: true })`, because `sendBeacon` can only send `POST`.
- Changes in one tab do not appear in another until refresh.

## 4. Storage layout
- One file per document: `data/<uuid>.json`, with `id = crypto.randomUUID()`.
- Shape:
  ```json
  { "id": "uuid", "title": "My doc", "content": "plain text",
    "createdAt": "ISO-8601", "updatedAt": "ISO-8601" }
  ```
- Handlers use sync `fs` directly (`readFileSync`, `writeFileSync`, `readdirSync`). `data/` is created with `mkdirSync(..., { recursive: true })` at startup.
- The list endpoint reads every file in `data/` on each request.
- No atomic writes and no locking.

## 5. Conventions
- `camelCase` for variables and JSON fields. Lowercase file names. Plural-noun routes.
- Modern JS, CommonJS `require`, 2-space indent, semicolons. No linter or formatter config.
- All backend code in `server.js`. All frontend code inline in the two HTML files. No shared modules.
- Dependencies: exactly one, `express`. No dev dependencies (no nodemon, TypeScript, eslint or prettier).
- Config: port 3000 hardcoded, `process.env.PORT` override only. No config files.
- Comments only where non-obvious. Mark shortcuts with `// Phase 0:` so later phases can find them.

## 6. Out of scope (do NOT introduce)
- Database or ORM (Phase 1)
- Tests, test runners, CI (Phase 1)
- Docker, deployment config, process managers (Phase 1)
- Authentication, users, ownership, permissions (Phase 2)
- Real-time sync (WebSockets, polling, SSE), cross-tab updates, conflict handling (Phase 2)
- Repository or service layers, storage interfaces, multiple backend files (Phase 3)
- Rich text, markdown rendering, formatting toolbar
- Rename, delete or search documents, pagination
- Versioning or history, undo beyond the browser's native undo
- Frontend framework, bundler, TypeScript, CSS framework
- Atomic writes, locking, sanitization beyond the UUID check
- Save-status indicator, retry on failed autosave
- Linting, formatting config, nodemon

## Acceptance criteria (manual)
1. `npm run dev` brings the app up at `http://localhost:3000`.
2. Create, edit, list and reopen work end to end.
3. Edits persist across a page refresh.
4. After killing the process and restarting, all documents and content are present and editable.
