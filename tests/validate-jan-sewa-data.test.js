const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const {
  BASELINE_REASON,
  migrateDatabaseV2,
  parseJsonText,
  readDatabase,
  validateDatabase
} = require("../scripts/validate-jan-sewa-data");

const dataDir = path.join(__dirname, "..", "data");
const currentDatabase = readDatabase(dataDir);
const ntaSource = currentDatabase.sources.sources.find(source => source.id === "nta");

// This real NTA archive item and its direct PDF URL were checked on 2026-12-09.
const verifiedNtaNotice = {
  id: "nta-ugcnet-dec-2026-admit-card",
  category: "admit-cards",
  title: "Release of Admit Card for UGC-NET December 2026-reg.",
  summary: null,
  department: "National Testing Agency",
  sourceId: "nta",
  sourceName: "National Testing Agency",
  officialUrl: "https://nta.ac.in/",
  notificationUrl: "https://nta.ac.in/Download/Notice/Notice_20261208114953.pdf",
  applyUrl: null,
  publishedAt: "2026-12-08",
  startDate: null,
  lastDate: null,
  verificationStatus: "approved",
  verifiedAt: "2026-12-09",
  updatedAt: "2026-12-09",
  lifecycleStatus: "active",
  status: "published",
  revision: 1,
  hasCorrections: false
};

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function databaseWith({ published = [], pending = [] } = {}) {
  const historyEvents = published.map(notice => ({
    eventId: `approved:${notice.id}`,
    noticeId: notice.id,
    revision: 1,
    action: "approved",
    effectiveAt: notice.verifiedAt,
    reason: "Human-reviewed and approved from the official notice.",
    evidenceUrl: notice.notificationUrl,
    pullRequestNumber: 1,
    before: null,
    after: notice
  }));
  return {
    published: { schemaVersion: 3, lastReviewed: null, notices: published },
    history: { schemaVersion: 1, events: historyEvents },
    pending: { schemaVersion: 1, pending },
    sources: clone(currentDatabase.sources)
  };
}

test("the checked-in notification database is valid and pending notices remain private", () => {
  assert.equal(currentDatabase.published.notices.length, 2);
  currentDatabase.pending.pending.forEach(notice => {
    assert.equal(notice.status, "pending");
    assert.equal(notice.verificationStatus, "pending");
    assert.equal(notice.verifiedAt, null);
  });
  assert.deepEqual(validateDatabase(currentDatabase), []);
});

test("an official published notice with approved verification is valid", () => {
  assert.ok(ntaSource);
  assert.deepEqual(validateDatabase(databaseWith({ published: [verifiedNtaNotice] })), []);
});

test("pending notices stay in the pending collection and are not public", () => {
  const pendingNotice = {
    ...verifiedNtaNotice,
    status: "pending",
    verificationStatus: "pending",
    verifiedAt: null
  };
  const database = databaseWith({ pending: [pendingNotice] });

  assert.deepEqual(validateDatabase(database), []);
  assert.equal(database.published.notices.length, 0);
});

test("a pending record cannot pass public database validation", () => {
  const pendingNotice = {
    ...verifiedNtaNotice,
    status: "pending",
    verificationStatus: "pending",
    verifiedAt: null
  };
  const errors = validateDatabase(databaseWith({ published: [pendingNotice] }));

  assert.ok(errors.some(error => error.includes('status must be "published"')));
  assert.ok(errors.some(error => error.includes('verificationStatus must be "approved"')));
});

test("invalid URL schemes are rejected", () => {
  const notice = { ...verifiedNtaNotice, notificationUrl: "javascript:alert(1)" };
  const errors = validateDatabase(databaseWith({ published: [notice] }));

  assert.ok(errors.some(error => error.includes("notificationUrl must be an absolute HTTP(S) URL")));
});

test("duplicate direct notification URLs are rejected across records", () => {
  const duplicate = {
    ...verifiedNtaNotice,
    id: `${verifiedNtaNotice.id}-duplicate`
  };
  const errors = validateDatabase(databaseWith({ published: [verifiedNtaNotice, duplicate] }));

  assert.ok(errors.some(error => error.includes("notificationUrl duplicates another notification URL")));
});

test("duplicate notification IDs are rejected", () => {
  const duplicate = { ...verifiedNtaNotice };
  const errors = validateDatabase(databaseWith({ published: [verifiedNtaNotice, duplicate] }));

  assert.ok(errors.some(error => error.includes("duplicates notification ID")));
});

test("categories outside the six allowed slugs are rejected", () => {
  const notice = { ...verifiedNtaNotice, category: "scholarships" };
  const errors = validateDatabase(databaseWith({ published: [notice] }));

  assert.ok(errors.some(error => error.includes("category must be one of:")));
});

test("missing official source information is rejected", () => {
  const notice = { ...verifiedNtaNotice, sourceName: "", officialUrl: "" };
  const errors = validateDatabase(databaseWith({ published: [notice] }));

  assert.ok(errors.some(error => error.includes("sourceName must match source registry entry")));
  assert.ok(errors.some(error => error.includes("officialUrl must be an absolute HTTP(S) URL")));
});

test("invalid calendar dates are rejected", () => {
  const notice = { ...verifiedNtaNotice, publishedAt: "2026-02-30" };
  const errors = validateDatabase(databaseWith({ published: [notice] }));

  assert.ok(errors.some(error => error.includes("publishedAt must be null or a valid YYYY-MM-DD date")));
});

test("malformed JSON reports the source file label", () => {
  assert.throws(
    () => parseJsonText('{"notices":', "malformed fixture"),
    /Invalid JSON in malformed fixture/
  );
});

test("legacy v2 data remains valid without a history file", () => {
  const legacyNotice = Object.fromEntries(
    Object.entries(verifiedNtaNotice).filter(([field]) => (
      field !== "revision" && field !== "hasCorrections"
    ))
  );
  const legacy = databaseWith({ published: [legacyNotice] });
  legacy.published.schemaVersion = 2;
  delete legacy.history;

  assert.deepEqual(validateDatabase(legacy), []);
});

test("v2 baseline migration preserves original fields without claiming a new review", () => {
  const legacyNotice = Object.fromEntries(
    Object.entries(verifiedNtaNotice).filter(([field]) => (
      field !== "revision" && field !== "hasCorrections"
    ))
  );
  const migrated = migrateDatabaseV2({
    ...databaseWith(),
    published: { schemaVersion: 2, lastReviewed: null, notices: [legacyNotice] },
    history: { schemaVersion: 1, events: [] }
  }, 92);
  const migratedNotice = migrated.published.notices[0];
  const preserved = Object.fromEntries(
    Object.keys(legacyNotice).map(field => [field, migratedNotice[field]])
  );

  assert.deepEqual(preserved, legacyNotice);
  assert.equal(migrated.published.schemaVersion, 3);
  assert.equal(migratedNotice.revision, 1);
  assert.equal(migratedNotice.hasCorrections, false);
  assert.equal(migrated.history.events[0].action, "baseline");
  assert.equal(migrated.history.events[0].effectiveAt, null);
  assert.equal(migrated.history.events[0].reason, BASELINE_REASON);
  assert.equal(migrated.history.events[0].after.verifiedAt, legacyNotice.verifiedAt);
});

test("duplicate history event IDs are rejected", () => {
  const database = databaseWith({ published: [verifiedNtaNotice] });
  database.history.events.push({ ...database.history.events[0] });

  assert.ok(validateDatabase(database).some(error => error.includes("duplicates event ID")));
});

test("revision gaps and mismatched before snapshots are rejected", () => {
  const database = databaseWith({ published: [verifiedNtaNotice] });
  const before = database.history.events[0].after;
  const after = {
    ...before,
    summary: "A verified factual correction.",
    verifiedAt: "2026-12-10",
    updatedAt: "2026-12-10",
    revision: 3,
    hasCorrections: true
  };
  database.history.events.push({
    eventId: "correction-gap",
    noticeId: before.id,
    revision: 3,
    action: "corrected",
    effectiveAt: "2026-12-10",
    reason: "Correcting a detail based on the official source.",
    evidenceUrl: before.notificationUrl,
    pullRequestNumber: 92,
    before: { ...before, title: "Tampered prior snapshot" },
    after
  });
  database.published.notices = [after];

  const errors = validateDatabase(database);
  assert.ok(errors.some(error => error.includes("revision must immediately follow")));
  assert.ok(errors.some(error => error.includes("before does not match")));
});

test("one lifecycle event cannot combine a correction with expiry", () => {
  const database = databaseWith({ published: [verifiedNtaNotice] });
  const before = database.history.events[0].after;
  const after = {
    ...before,
    summary: "A changed detail bundled into an expiry action.",
    lifecycleStatus: "expired",
    updatedAt: "2026-12-10",
    revision: 2
  };
  database.history.events.push({
    eventId: "combined-action",
    noticeId: before.id,
    revision: 2,
    action: "expired",
    effectiveAt: "2026-12-10",
    reason: "Expiry action.",
    evidenceUrl: before.notificationUrl,
    pullRequestNumber: 92,
    before,
    after
  });
  database.published.notices = [after];

  assert.ok(validateDatabase(database).some(error => error.includes("cannot include content corrections")));
});

test("correction with no meaningful content change is rejected", () => {
  const database = databaseWith({ published: [verifiedNtaNotice] });
  const before = database.history.events[0].after;
  const after = {
    ...before,
    revision: 2,
    hasCorrections: true,
    verifiedAt: "2026-12-10",
    updatedAt: "2026-12-10"
  };
  database.history.events.push({
    eventId: "no-content-correction",
    noticeId: before.id,
    revision: 2,
    action: "corrected",
    effectiveAt: "2026-12-10",
    reason: "No actual notice detail changed.",
    evidenceUrl: before.notificationUrl,
    pullRequestNumber: 92,
    before,
    after
  });
  database.published.notices = [after];

  assert.ok(validateDatabase(database).some(error => (
    error.includes("correction must change at least one notice content field")
  )));
});

test("lifecycle event with missing reason is rejected", () => {
  const database = databaseWith({ published: [verifiedNtaNotice] });
  const before = database.history.events[0].after;
  const after = {
    ...before,
    lifecycleStatus: "expired",
    revision: 2,
    updatedAt: "2026-12-10"
  };
  const event = {
    eventId: "missing-reason",
    noticeId: before.id,
    revision: 2,
    action: "expired",
    effectiveAt: "2026-12-10",
    reason: "",
    evidenceUrl: before.notificationUrl,
    pullRequestNumber: 92,
    before,
    after
  };
  database.history.events.push(event);
  database.published.notices = [after];

  assert.ok(validateDatabase(database).some(error => error.includes("reason must be a non-empty string")));
});

test("lifecycle event with missing evidence URL is rejected", () => {
  const database = databaseWith({ published: [verifiedNtaNotice] });
  const before = database.history.events[0].after;
  const after = {
    ...before,
    lifecycleStatus: "withdrawn",
    revision: 2,
    updatedAt: "2026-12-10"
  };
  database.history.events.push({
    eventId: "missing-evidence",
    noticeId: before.id,
    revision: 2,
    action: "withdrawn",
    effectiveAt: "2026-12-10",
    reason: "Official authority withdrew the notice.",
    evidenceUrl: null,
    pullRequestNumber: 92,
    before,
    after
  });
  database.published.notices = [after];

  assert.ok(validateDatabase(database).some(error => (
    error.includes("require a valid effectiveAt and official evidenceUrl")
  )));
});

test("invalid or missing pull request numbers are rejected", () => {
  for (const pullRequestNumber of [0, -1, 1.5, null]) {
    const database = databaseWith({ published: [verifiedNtaNotice] });
    const before = database.history.events[0].after;
    const after = {
      ...before,
      lifecycleStatus: "expired",
      revision: 2,
      updatedAt: "2026-12-10"
    };
    database.history.events.push({
      eventId: `invalid-pr-${String(pullRequestNumber)}`,
      noticeId: before.id,
      revision: 2,
      action: "expired",
      effectiveAt: "2026-12-10",
      reason: "The notice expired.",
      evidenceUrl: before.notificationUrl,
      pullRequestNumber,
      before,
      after
    });
    database.published.notices = [after];
    assert.ok(validateDatabase(database).some(error => (
      error.includes("pullRequestNumber must be a positive integer")
    )));
  }

  const database = databaseWith({ published: [verifiedNtaNotice] });
  const before = database.history.events[0].after;
  const after = {
    ...before,
    lifecycleStatus: "expired",
    revision: 2,
    updatedAt: "2026-12-10"
  };
  const event = {
    eventId: "missing-pr",
    noticeId: before.id,
    revision: 2,
    action: "expired",
    effectiveAt: "2026-12-10",
    reason: "The notice expired.",
    evidenceUrl: before.notificationUrl,
    before,
    after
  };
  delete event.pullRequestNumber;
  database.history.events.push(event);
  database.published.notices = [after];
  assert.ok(validateDatabase(database).some(error => (
    error.includes("pullRequestNumber must be a positive integer")
  )));
});

test("duplicate notice/revision pairs are rejected", () => {
  const database = databaseWith({ published: [verifiedNtaNotice] });
  const duplicate = {
    ...database.history.events[0],
    eventId: "different-event-id-same-revision"
  };
  database.history.events.push(duplicate);

  assert.ok(validateDatabase(database).some(error => (
    error.includes("duplicates notice/revision pair")
  )));
});

test("no-op lifecycle transition is rejected", () => {
  const database = databaseWith({ published: [verifiedNtaNotice] });
  const before = database.history.events[0].after;
  const after = {
    ...before,
    revision: 2,
    updatedAt: "2026-12-10"
  };
  database.history.events.push({
    eventId: "expired-no-op",
    noticeId: before.id,
    revision: 2,
    action: "expired",
    effectiveAt: "2026-12-10",
    reason: "The notice was reported as expired.",
    evidenceUrl: before.notificationUrl,
    pullRequestNumber: 92,
    before,
    after
  });
  database.published.notices = [after];

  assert.ok(validateDatabase(database).some(error => (
    error.includes("no-op lifecycle transition")
  )));
});

test("changed direct notice URL requires the replacement URL as official evidence", () => {
  const database = databaseWith({ published: [verifiedNtaNotice] });
  const before = database.history.events[0].after;
  const after = {
    ...before,
    notificationUrl: "https://nta.ac.in/Download/Notice/replacement.pdf",
    revision: 2,
    hasCorrections: true,
    verifiedAt: "2026-12-10",
    updatedAt: "2026-12-10"
  };
  database.history.events.push({
    eventId: "changed-direct-url",
    noticeId: before.id,
    revision: 2,
    action: "corrected",
    effectiveAt: "2026-12-10",
    reason: "The official notice URL was replaced.",
    evidenceUrl: before.notificationUrl,
    pullRequestNumber: 92,
    before,
    after
  });
  database.published.notices = [after];

  assert.ok(validateDatabase(database).some(error => (
    error.includes("changing notificationUrl requires evidenceUrl")
  )));
});

test("changed application URL rejects unrelated evidence on the official domain", () => {
  const database = databaseWith({ published: [verifiedNtaNotice] });
  const before = database.history.events[0].after;
  const replacementApplyUrl = "https://nta.ac.in/Apply/ugcnet-dec-2026";
  const after = {
    ...before,
    applyUrl: replacementApplyUrl,
    revision: 2,
    hasCorrections: true,
    verifiedAt: "2026-12-10",
    updatedAt: "2026-12-10"
  };
  database.history.events.push({
    eventId: "changed-apply-url",
    noticeId: before.id,
    revision: 2,
    action: "corrected",
    effectiveAt: "2026-12-10",
    reason: "The official application URL was replaced.",
    evidenceUrl: "https://nta.ac.in/Download/Notice/unrelated.pdf",
    pullRequestNumber: 92,
    before,
    after
  });
  database.published.notices = [after];

  assert.ok(validateDatabase(database).some(error => (
    error.includes("changing applyUrl requires evidenceUrl to identify the replacement application URL")
  )));
});

test("changed application URL is accepted when official evidence identifies the replacement", () => {
  const database = databaseWith({ published: [verifiedNtaNotice] });
  const before = database.history.events[0].after;
  const replacementApplyUrl = "https://nta.ac.in/Apply/ugcnet-dec-2026";
  const after = {
    ...before,
    applyUrl: replacementApplyUrl,
    revision: 2,
    hasCorrections: true,
    verifiedAt: "2026-12-10",
    updatedAt: "2026-12-10"
  };
  database.history.events.push({
    eventId: "changed-apply-url-supported",
    noticeId: before.id,
    revision: 2,
    action: "corrected",
    effectiveAt: "2026-12-10",
    reason: "The official application URL was replaced.",
    evidenceUrl: replacementApplyUrl,
    pullRequestNumber: 92,
    before,
    after
  });
  database.published.notices = [after];

  assert.deepEqual(validateDatabase(database), []);
});
