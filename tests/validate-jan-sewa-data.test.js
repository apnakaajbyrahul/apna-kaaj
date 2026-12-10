const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { parseJsonText, readDatabase, validateDatabase } = require("../scripts/validate-jan-sewa-data");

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
  status: "published"
};

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function databaseWith({ published = [], pending = [] } = {}) {
  return {
    published: { schemaVersion: 2, lastReviewed: null, notices: published },
    pending: { schemaVersion: 1, pending },
    sources: clone(currentDatabase.sources)
  };
}

test("the checked-in notification database is valid and empty", () => {
  assert.equal(currentDatabase.published.notices.length, 0);
  assert.equal(currentDatabase.pending.pending.length, 0);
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
