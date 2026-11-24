# ADR 0009: The Document aggregate and its permission model (Owner, Editor, Viewer)

- **Status:** accepted (Phase 4). In place today; since Phase 5 the use cases, not the handlers, load the Document and call it (ADR 0012).
- **Date of the decision:** Phase 4 (P4-D1, P4-D2, P4-D3, P4-D5, P4-D7b, P4-D7c, 2026-11-19). This record was written in Phase 6 (2026-11-24) from the decision log.
- **Source in the log (`architecture-decisions.md`):** P4-D1, P4-D2, P4-D3, P4-D5 (boundary, 5b, 5c, socket path), P4-D7b (plain-data port, list query, schema 005, pool), P4-D7c (routes, status order, error table). All fields were confirmed by the architect when they were made; nothing here is DRAFT. History and revisions are ADR 0010; domain events ADR 0011; the import rule for `src/domain/` ADR 0008.

## Context
- **Real context, as recorded:** a course requirement first. The Phase 4 worksheet asked for a domain layer: business rules in pure domain objects, not in route handlers (P4-FR1); sharing with access levels enforced by the domain (P4-FR2); version history (P4-FR3); one place that answers every permission question (P4-FR4); domain events (P4-FR5); domain code with no library and testable with plain values (P4-NFR1, P4-NFR2). The shape of the model was chosen for technical and product reasons.
- **Before Phase 4,** the only rule was "owner equals user", built as a storage condition in five handlers (ADR 0003, P3-B). Sharing cannot be written as an equality condition.
- **Product (B2C, ADR 0002):** individuals sharing a draft with a few people. Read-only sharing ("let a friend read my draft") is a real need; comments, teams and ownership transfer are not.
- **Constraints carried in:** the document and list shapes, the 409 mechanism, the client rules and the frozen Phase 1-2 tests could not change (P4-AC7). That forced, for example, a separate `GET .../access/me` route instead of a level field on the document.

## Decision
- **Ubiquitous language (P4-D1):** eight business terms (Document, Owner, Collaborator, Access level, Share, Save, Revision, Restore). Naming rule: `version` always means the save counter that detects two racing saves; "Revision" always means history.
- **The model (P4-D2), in `src/domain/`:**
  - `Document` (`document.js`) is the entity and aggregate root, rich-aggregate style: each rule lives in the method that guards it (`create`, `load`, `save`, `restore`, `share`, `unshare`, `leave`, `delete`, `pullEvents`).
  - **One construction path** for create and load: every invariant is checked every time (a valid title, an owner, `version` 1 to 2147483647, the owner not a collaborator, each user at most once, at most 50 collaborators). A stored row that breaks one cannot be loaded (`invalid_stored_state`, answered 500).
  - Value objects: `Title` (1 to 200 code points after one explicit trim set, the same rule as the database CHECK) and `AccessLevel` (`access-level.js`, the closed list with its rights table); a Collaborator is a user with a level, and changing the level replaces the grant.
  - Time and ids come in as values; the domain reads no clock (ADR 0008).
- **The permission model (P4-D3):** levels Owner, Editor, Viewer; one rights table read only through `Document.can(userId, action)` and its shortcuts (`canRead`, `canEdit`, `canShare`, `canRestore`, `canDelete`):

  | Operation | Owner | Editor | Viewer | Not a member |
  |---|---|---|---|---|
  | Read, list, join live | yes | yes | yes | 404 |
  | Edit (PUT, live `edit`) | yes | yes | 403 (socket edits dropped) | 404 |
  | History, restore | yes | yes | 403 | 404 |
  | Share, see the access list | yes | 403 | 403 | 404 |
  | Leave | 400 (the owner deletes instead) | yes | yes | 404 |
  | Delete | yes | 403 | 403 | 404 |

  Only the owner grants, only Editor or Viewer, only to an existing account found by email; re-granting replaces the level; at most 50 collaborators.
- **Status order (P4-D7c):** `401 -> 503 -> 401 -> 400 (input format) -> 404 (not a member) -> 403 (no right) -> 400 (domain rule) -> 409 -> 503 (version limit)`. A non-member never learns that a document exists.
- **Aggregate boundary (P4-D5):** inside the Document: title, content, `version`, owner, collaborators and the revision summary. Users and revisions are outside, referenced by id. A PUT loads the full Document (5b-1). Grant changes lock the document row (`SELECT ... FOR UPDATE`) and re-check the rules under the lock; saves take no lock, the `version` condition guards them (5c). A socket stores the edit right at join, and the relay loads nothing.
- **A plain-data port (P4-D7b):** repositories take and return plain data and never import the domain; the caller builds the Document with `Document.load(state)`. Methods include `documents.load`, `saveContent`, `changeAccess(id, decide)` (runs the domain call under the row lock), `delete`, `listForUser`, `listAccess`. The list is a summary query ("owner or has a grant"), checked by a contract test to equal exactly the documents where `canRead` is true. Schema 005 adds `document_access`, `revisions` and the summary columns.
- **Routes (P4-D7c):** the existing routes keep their shapes with the new meaning; new routes for access (`/access/me`, `/access`, grant, remove, leave) and revisions; `share.html` and `history.html`; a share-route rate limit in nginx (about 10 per minute per session) against email probing.

## Alternatives Considered
All confirmed by the architect when the decisions were made.
- **An anemic Document plus a permission service,** or **plain functions over rows** (P4-D2). Rules apart from the data; or nothing stops an invalid state and no `new Document` to test.
- **Load without the strict checks for stored rows** (a second construction path), **grandfather old long titles,** or **no title limit** (P4-D2). A hole in the invariants, or two rules forever.
- **Revision as a value object** (the majority view in the plan) and **Collaborator as an entity** (P4-D2). Fails the sorting test; or an identity nothing uses.
- **Owner + Editor only, or a Commenter level** (P4-D3). No read-only sharing; or a level for comments that do not exist.
- **Editors may share up to their level; every member sees the access list; 404 for every refusal; 403 also for non-members** (P4-D3). Viral re-sharing; every email exposed; a confusing "not found" for an Editor's Delete; reveals that a document exists.
- **Grants as their own aggregate; all revisions inside the Document** (P4-D5). The cap and the owner rule span both, so the single place is lost; or an unbounded load.
- **Load less on a PUT** (grants and summary only, 5b-2; or only the saver's grant, 5b-3). A second, partial Document shape; or the cap and uniqueness cannot be checked.
- **An `access_rev` counter in every write instead of a row lock** (P4-D5 5c ii). Closes both race windows without locks, but adds a reload-and-retry path to every save.
- **Repositories that accept and return Documents** (P4-D7b 7b-1 ii); **build every Document to filter the list** (L2, L3). The adapter, fake and contract tests would depend on domain classes; or the list loads all content and one bad row fails it.
- **Each handler maps its own errors** (P4-D7c 7c-3 ii); **503 or 404 for a corrupt row** (7c-4). Five or more copies; endless retries, or hidden corrupt data.

## Consequences
All confirmed by the architect when the decisions were made.
- **Strictness over tolerance:** a stored row that breaks an invariant cannot be loaded until someone repairs it; the title rule lives in the domain and in a database CHECK, so changing it needs code, a migration and the shared test table.
- **The read rule has a second copy** in the list query; only the contract test keeps it in step with `canRead`.
- **Every save is a load plus a conditional write:** twice the queries of Phase 3 (800/s at MVP peak, 8,000/s at 10x), about 9 MB/s of extra reads; measured write p95 still about 9-11 ms.
- **A save is two aggregates in one transaction** (the Document and, sometimes, a Revision): a deliberate exception (ADR 0010).
- **Revoke is not strict:** a save already checked can land about one round trip after a revoke; grant changes take a row lock.
- **Privacy limits:** any signed-in user can learn whether an email has an account (about 10 checks per minute per session); Editors see all history, including text from before they were invited, but only "mine" or "not mine", never names.
- **Product limits:** no comments, no ownership transfer, no invitations, no rename; removing an owner removes the document for every collaborator; a level change briefly disconnects the affected sockets; the caller's level needs an extra request (`access/me`).
- **A storage number in the domain:** the 2147483647 version limit, answered with the Phase 2 503.

**Revisit when** (confirmed when the decisions were made):
- the market moves to B2B: admin roles, Editors who share, ownership transfer, a grant audit trail (then Collaborator becomes an entity);
- comments (a Commenter level), rename (reopen P0-7), invitations (email delivery), or a product concept the eight terms cannot express;
- write p95 roughly doubles against Phase 3, database CPU or the pool becomes the bottleneck (load less, 5b-2), or real sharing comes close to 50;
- grant changes become frequent (lock waits) or a strict revoke is required (`access_rev`);
- the list needs the caller's level or a "shared with me" marker, or the list-equals-`canRead` test catches a drift;
- the frozen Phase 1-2 tests are retired (then the level can go into the GET response);
- abuse of the share route for email checks is seen.
