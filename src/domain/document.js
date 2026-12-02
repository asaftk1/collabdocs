// Document: entity and aggregate root, rich-aggregate style (P4-D2, P4-D5). Inside: title, content,
// version, owner, collaborators (at most 50) and the revision summary. One construction path for create
// and load, so every invariant is checked every time; a stored row that breaks one cannot be loaded
// (invalid_stored_state, 500). Time comes in as a value (`now`, a Date); the domain reads no clock.
const { DomainError } = require('./errors');
const { Title } = require('./title');
const { AccessLevel } = require('./access-level');
const { Revision, MAX_VERSION } = require('./revision');
const events = require('./events');

const MAX_COLLABORATORS = 50; // P4-D3
// 2f-4: the largest text a live (collaborative) document may persist, in UTF-8 bytes; the same 100 KB as the PUT body limit.
const MAX_CONTENT_BYTES = 102400;
// P4-D4 4a option 2b: fixed constants, not configuration.
const CHECKPOINT_INTERVAL_MS = 10 * 60 * 1000;
const SAVER_CHANGE_FLOOR_MS = 60 * 1000;

const isWhole = (n, min, max) => Number.isInteger(n) && n >= min && n <= max;
const isTime = (t) => t instanceof Date && !Number.isNaN(t.getTime());
const isId = (id) => typeof id === 'string' && id.length > 0;
const copyTime = (t) => new Date(t.getTime());

function check(ok, what) {
  if (!ok) {
    throw new DomainError('invalid_stored_state', 'Invalid document: ' + what);
  }
}

// Arguments the caller (a handler) always controls; a wrong one is a bug, not a business answer.
function arg(ok, what) {
  if (!ok) {
    throw new TypeError('Invalid argument: ' + what);
  }
}

const collaborator = (userId, level, grantedAt) => Object.freeze({ userId, level, grantedAt: copyTime(grantedAt) });

class Document {
  #s;
  #events = [];

  // Plain state as the storage port returns it (P4-D7b 7b-1).
  constructor(state) {
    check(state !== null && typeof state === 'object', 'state');
    const { id, title, ownerId, content, version, createdAt, updatedAt, collaborators } = state;
    const { lastRevisionNumber, lastRevisionAt, lastRevisionVersion, lastSavedBy } = state;
    check(isId(id), 'id');
    const storedTitle = Title.fromStored(title).value;
    check(isId(ownerId), 'owner');
    check(typeof content === 'string', 'content');
    check(isWhole(version, 1, MAX_VERSION), 'version');
    check(isTime(createdAt) && isTime(updatedAt), 'timestamps');
    check(Array.isArray(collaborators), 'collaborators');
    check(collaborators.length <= MAX_COLLABORATORS, 'more than ' + MAX_COLLABORATORS + ' collaborators');
    const seen = new Set();
    for (const c of collaborators) {
      check(c !== null && typeof c === 'object' && isId(c.userId), 'collaborator user');
      check(c.userId !== ownerId, 'owner is a collaborator');
      check(!seen.has(c.userId), 'duplicate collaborator');
      check(c.level === AccessLevel.EDITOR || c.level === AccessLevel.VIEWER, 'collaborator level');
      check(isTime(c.grantedAt), 'grantedAt');
      seen.add(c.userId);
    }
    if (lastRevisionNumber === null) {
      check(lastRevisionAt === null && lastRevisionVersion === null, 'revision summary');
    } else {
      check(isWhole(lastRevisionNumber, 1, MAX_VERSION), 'lastRevisionNumber');
      check(isTime(lastRevisionAt), 'lastRevisionAt');
      check(isWhole(lastRevisionVersion, 1, version), 'lastRevisionVersion');
    }
    check(lastSavedBy === null || isId(lastSavedBy), 'lastSavedBy');
    this.#s = {
      id,
      title: storedTitle,
      ownerId,
      content,
      version,
      createdAt: copyTime(createdAt),
      updatedAt: copyTime(updatedAt),
      collaborators: collaborators.map((c) => collaborator(c.userId, c.level, c.grantedAt)),
      lastRevisionNumber,
      lastRevisionAt: lastRevisionAt === null ? null : copyTime(lastRevisionAt),
      lastRevisionVersion,
      lastSavedBy
    };
  }

  // Whoever creates a document becomes its owner (P4-D1). The parameter is named for the creator, so the web
  // layer never names the owner field (check (4) of domain-boundary; approved in the 4c review).
  static create({ id, title, creatorId, now }) {
    arg(isTime(now), 'now');
    const ownerId = creatorId;
    const doc = new Document({
      id,
      title: Title.of(title).value,
      ownerId,
      content: '',
      version: 1,
      createdAt: now,
      updatedAt: now,
      collaborators: [],
      lastRevisionNumber: null,
      lastRevisionAt: null,
      lastRevisionVersion: null,
      lastSavedBy: ownerId
    });
    doc.#events.push(events.documentCreated(id, ownerId, now));
    return doc;
  }

  static load(state) {
    return new Document(state);
  }

  get id() { return this.#s.id; }
  get title() { return this.#s.title; }
  get ownerId() { return this.#s.ownerId; }
  get content() { return this.#s.content; }
  get version() { return this.#s.version; }
  get createdAt() { return copyTime(this.#s.createdAt); }
  get updatedAt() { return copyTime(this.#s.updatedAt); }
  get collaborators() { return Object.freeze([...this.#s.collaborators]); }
  get lastRevisionNumber() { return this.#s.lastRevisionNumber; }
  get lastRevisionAt() { return this.#s.lastRevisionAt === null ? null : copyTime(this.#s.lastRevisionAt); }
  get lastRevisionVersion() { return this.#s.lastRevisionVersion; }
  get lastSavedBy() { return this.#s.lastSavedBy; }

  // The aggregate's own fields as plain data, for the storage port (approved in the 4c review): the handler
  // passes it on, so src/web/http/ never names the owner field (check (4) of domain-boundary).
  toRecord() {
    const s = this.#s;
    return { id: s.id, title: s.title, ownerId: s.ownerId, content: s.content, version: s.version, createdAt: copyTime(s.createdAt), updatedAt: copyTime(s.updatedAt) };
  }

  // 'owner' | 'editor' | 'viewer', or null for a non-member.
  levelOf(userId) {
    if (userId === this.#s.ownerId) return AccessLevel.OWNER;
    const grant = this.#s.collaborators.find((c) => c.userId === userId);
    return grant ? grant.level : null;
  }

  // The one answer to "can this user do X to this document" (FR4).
  can(userId, action) {
    return AccessLevel.allows(this.levelOf(userId), action);
  }

  canRead(userId) { return this.can(userId, 'read'); }
  canEdit(userId) { return this.can(userId, 'edit'); }
  canShare(userId) { return this.can(userId, 'share'); }
  canRestore(userId) { return this.can(userId, 'restore'); }
  canDelete(userId) { return this.can(userId, 'delete'); }

  // Not a member: 404 (existence never revealed, C3); a member without the right: 403 (P4-D3).
  assertCan(userId, action) {
    const level = this.levelOf(userId);
    if (level === null) {
      throw new DomainError('not_member', 'Document not found');
    }
    if (!AccessLevel.allows(level, action)) {
      throw new DomainError('forbidden', 'Forbidden');
    }
  }

  // Order (P4-D2): access, edit right, stale version, version limit. Returns the 0-1 revisions to write
  // in the same statement (P4-D7b 7b-4).
  save(userId, content, baseVersion, now) {
    arg(typeof content === 'string', 'content');
    arg(isTime(now), 'now');
    this.assertCan(userId, 'edit');
    this.#checkWritable(baseVersion);
    const s = this.#s;
    const revisions = [];
    if (this.#checkpointDue(userId, now)) {
      // P4-D4 4a: the revision holds the text this save replaces, saved by whoever saved that text.
      revisions.push(new Revision({
        docId: s.id,
        number: (s.lastRevisionNumber || 0) + 1,
        content: s.content,
        savedBy: s.lastSavedBy,
        kind: 'checkpoint',
        restoredFrom: null,
        docVersion: s.version,
        createdAt: now
      }));
    }
    this.#apply(userId, content, now, revisions);
    this.#events.push(events.documentSaved(s.id, userId, now, {
      version: s.version,
      revisionNumber: revisions.length ? revisions[0].number : null
    }));
    return revisions;
  }

  // 2f-4 (P2-F1 U18): the persist of a live document. No rights check, because the right was checked when each update
  // arrived (PL-3) and by the sweep, so only U18 calls this; no version argument, because the live state is merged and
  // written by compare-and-set in storage. Every other invariant holds: arguments, the version limit, the size limit,
  // and the revision rules of save().
  persistLive(userId, content, now) {
    arg(typeof content === 'string', 'content');
    arg(isId(userId), 'userId');
    arg(isTime(now), 'now');
    if (this.#s.version === MAX_VERSION) {
      throw new DomainError('limit_reached', 'Storage unavailable');
    }
    if (Buffer.byteLength(content, 'utf8') > MAX_CONTENT_BYTES) {
      // limit_reached with a reason: a new code would need an HTTP error-table entry (error-table.test.js), and this path has no HTTP answer.
      throw new DomainError('limit_reached', 'The text is over ' + MAX_CONTENT_BYTES + ' bytes', { reason: 'content_too_large' });
    }
    const s = this.#s;
    const revisions = [];
    if (this.#checkpointDue(userId, now)) {
      revisions.push(new Revision({
        docId: s.id,
        number: (s.lastRevisionNumber || 0) + 1,
        content: s.content,
        savedBy: s.lastSavedBy,
        kind: 'checkpoint',
        restoredFrom: null,
        docVersion: s.version,
        createdAt: now
      }));
    }
    this.#apply(userId, content, now, revisions);
    this.#events.push(events.documentSaved(s.id, userId, now, {
      version: s.version,
      revisionNumber: revisions.length ? revisions[0].number : null
    }));
    return revisions;
  }

  // P4-D4 4b: Owner and Editor; carries the client's version (409 when stale). Records the current text
  // first (before_restore) unless the last revision already holds it, then the restore itself. Returns
  // the 1-2 revisions to write.
  restore(userId, revision, baseVersion, now) {
    arg(revision instanceof Revision && revision.docId === this.#s.id, 'revision');
    arg(isTime(now), 'now');
    this.assertCan(userId, 'restore');
    this.#checkWritable(baseVersion);
    const s = this.#s;
    let next = (s.lastRevisionNumber || 0) + 1;
    arg(revision.number < next, 'revision number');
    const revisions = [];
    if (s.lastRevisionVersion !== s.version) {
      revisions.push(new Revision({
        docId: s.id,
        number: next++,
        content: s.content,
        savedBy: s.lastSavedBy,
        kind: 'before_restore',
        restoredFrom: null,
        docVersion: s.version,
        createdAt: now
      }));
    }
    revisions.push(new Revision({
      docId: s.id,
      number: next,
      content: revision.content,
      savedBy: userId,
      kind: 'restore',
      restoredFrom: revision.number,
      docVersion: s.version + 1,
      createdAt: now
    }));
    this.#apply(userId, revision.content, now, revisions);
    this.#events.push(events.documentRestored(s.id, userId, now, {
      restoredFrom: revision.number,
      revisionNumbers: revisions.map((r) => r.number),
      version: s.version
    }));
    return revisions;
  }

  // P4-D3 grant rules. targetUserId is null when no account has that email (4a point F), so the 404 and
  // 403 answers still come first. Returns the grant to write, or null for a same-level re-grant (no-op).
  share(actorId, targetUserId, level, now) {
    arg(isTime(now), 'now');
    this.assertCan(actorId, 'share');
    if (targetUserId === null) {
      throw new DomainError('no_account', 'No account with that email');
    }
    arg(isId(targetUserId), 'targetUserId');
    AccessLevel.grantable(level);
    const s = this.#s;
    if (targetUserId === s.ownerId) {
      throw new DomainError('share_with_owner', 'The owner already has full access');
    }
    const index = s.collaborators.findIndex((c) => c.userId === targetUserId);
    if (index >= 0 && s.collaborators[index].level === level) {
      return null;
    }
    const grant = collaborator(targetUserId, level, now);
    if (index >= 0) {
      const from = s.collaborators[index].level;
      // Re-granting replaces the grant, so grantedAt resets (P4-D2 Tradeoff 2).
      s.collaborators = s.collaborators.map((c, i) => (i === index ? grant : c));
      this.#events.push(events.collaboratorLevelChanged(s.id, actorId, now, { userId: targetUserId, from, to: level }));
    } else {
      if (s.collaborators.length >= MAX_COLLABORATORS) {
        throw new DomainError('collaborator_cap', 'A document can have at most ' + MAX_COLLABORATORS + ' collaborators');
      }
      s.collaborators = [...s.collaborators, grant];
      this.#events.push(events.collaboratorAdded(s.id, actorId, now, { userId: targetUserId, level }));
    }
    return grant;
  }

  // Owner removes someone else's access. Returns true when a grant was removed; a user without a grant is
  // a no-op with no event (4a point C); the owner cannot be removed (4a point D).
  unshare(actorId, targetUserId, now) {
    arg(isTime(now), 'now');
    this.assertCan(actorId, 'share');
    if (targetUserId === this.#s.ownerId) {
      throw new DomainError('cannot_remove_owner', 'The owner cannot be removed');
    }
    return this.#remove(actorId, targetUserId, now, 'owner');
  }

  // A collaborator removes their own access. The owner cannot leave: a document needs its owner (P4-D3).
  leave(userId, now) {
    arg(isTime(now), 'now');
    const level = this.levelOf(userId);
    if (level === null) {
      throw new DomainError('not_member', 'Document not found');
    }
    if (level === AccessLevel.OWNER) {
      throw new DomainError('owner_cannot_leave', 'The owner cannot leave the document; delete it instead');
    }
    return this.#remove(userId, userId, now, 'self');
  }

  // Owner only; storage deletes the grants and revisions with it (P4-D4 4d).
  delete(userId, now) {
    arg(isTime(now), 'now');
    this.assertCan(userId, 'delete');
    this.#events.push(events.documentDeleted(this.#s.id, userId, now));
  }

  // P4-D6 6a: returns the collected events and clears the list.
  pullEvents() {
    const pulled = this.#events;
    this.#events = [];
    return pulled;
  }

  #checkWritable(baseVersion) {
    if (baseVersion !== this.#s.version) {
      throw new DomainError('stale_version', 'Version conflict', { currentVersion: this.#s.version });
    }
    // The next version cannot be stored (Postgres integer); the Phase 2 answer is kept (P4-D2 option c).
    if (this.#s.version === MAX_VERSION) {
      throw new DomainError('limit_reached', 'Storage unavailable');
    }
  }

  // P4-D4 4a option 2b. Never version 1 (the empty starting text), never a version the last revision
  // already holds; otherwise on time (10 min) or on a change of saver (1 min floor). The age is measured
  // from the last revision, or from the creation if there is none.
  #checkpointDue(userId, now) {
    const s = this.#s;
    if (s.version === 1 || s.lastRevisionVersion === s.version) {
      return false;
    }
    const since = s.lastRevisionAt === null ? s.createdAt : s.lastRevisionAt;
    const age = now.getTime() - since.getTime();
    return age >= CHECKPOINT_INTERVAL_MS || (userId !== s.lastSavedBy && age >= SAVER_CHANGE_FLOOR_MS);
  }

  #apply(userId, content, now, revisions) {
    const s = this.#s;
    s.content = content;
    s.version += 1;
    s.updatedAt = copyTime(now);
    s.lastSavedBy = userId;
    if (revisions.length) {
      const last = revisions[revisions.length - 1];
      s.lastRevisionNumber = last.number;
      s.lastRevisionAt = copyTime(last.createdAt);
      s.lastRevisionVersion = last.docVersion;
    }
  }

  #remove(actorId, userId, now, removedBy) {
    const s = this.#s;
    if (!s.collaborators.some((c) => c.userId === userId)) {
      return false;
    }
    s.collaborators = s.collaborators.filter((c) => c.userId !== userId);
    this.#events.push(events.collaboratorRemoved(s.id, actorId, now, { userId, removedBy }));
    return true;
  }
}

module.exports = { Document, MAX_COLLABORATORS, MAX_CONTENT_BYTES, CHECKPOINT_INTERVAL_MS, SAVER_CHANGE_FLOOR_MS };
