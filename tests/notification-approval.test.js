const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");
const test = require("node:test");
const {
  migrateDatabaseV2,
  readDatabase,
  validateDatabase
} = require("../scripts/validate-jan-sewa-data");
const { loadBaseNotificationData } = require("../scripts/load-jan-sewa-review-base");
const { prepareReviewPullRequest } = require("../scripts/prepare-jan-sewa-review-pr");
const {
  pullRequestNumberFromEnvironment,
  validateReviewChanges
} = require("../scripts/validate-jan-sewa-review");

const sourceDatabase = readDatabase();
const ntaSource = sourceDatabase.sources.sources.find(source => source.id === "nta");

function pendingCandidate() {
  return {
    id: "nta-test-pending-candidate",
    category: "admit-cards",
    title: "Test-only admit card notice",
    summary: null,
    department: ntaSource.organizationName,
    sourceId: ntaSource.id,
    sourceName: ntaSource.organizationName,
    officialUrl: ntaSource.officialUrl,
    notificationUrl: "https://nta.ac.in/Download/Notice/test-candidate.pdf",
    applyUrl: null,
    publishedAt: null,
    startDate: null,
    lastDate: null,
    verificationStatus: "pending",
    verifiedAt: null,
    updatedAt: "2026-12-09",
    lifecycleStatus: "active",
    status: "pending"
  };
}

function originalUpscPendingCandidates() {
  return [
    {
      id: "upsc-nda-na-i-2027",
      category: "latest-jobs",
      title: "UPSC National Defence Academy and Naval Academy Examination (I), 2027",
      summary: "The examination is scheduled for 11 April 2027. Applications must be submitted by 22 December 2026, 6 PM.",
      department: "Union Public Service Commission",
      sourceId: "upsc",
      sourceName: "Union Public Service Commission",
      officialUrl: "https://www.upsc.gov.in/",
      notificationUrl: "https://upsc.gov.in/uploads/2026/09/Notif-NDANA-I-27-Engl-02122027.pdf",
      applyUrl: "https://upsconline.nic.in/",
      publishedAt: "2026-12-02",
      startDate: "2026-12-02",
      lastDate: "2026-12-22",
      verificationStatus: "pending",
      verifiedAt: null,
      updatedAt: "2026-12-13",
      lifecycleStatus: "active",
      status: "pending"
    },
    {
      id: "upsc-cds-i-2027",
      category: "latest-jobs",
      title: "UPSC Combined Defence Services Examination (I), 2027",
      summary: "The examination is scheduled for 11 April 2027. Applications must be submitted by 22 December 2026, 6 PM.",
      department: "Union Public Service Commission",
      sourceId: "upsc",
      sourceName: "Union Public Service Commission",
      officialUrl: "https://www.upsc.gov.in/",
      notificationUrl: "https://upsc.gov.in/uploads/2026/09/Notif-CDSE-I-27-Engl-02122027.pdf",
      applyUrl: "https://upsconline.nic.in/",
      publishedAt: "2026-12-02",
      startDate: "2026-12-02",
      lastDate: "2026-12-22",
      verificationStatus: "pending",
      verifiedAt: null,
      updatedAt: "2026-12-13",
      lifecycleStatus: "active",
      status: "pending"
    }
  ];
}

function approvedEvent(notice, pullRequestNumber = 1) {
  return {
    eventId: `approved:${notice.id}`,
    noticeId: notice.id,
    revision: 1,
    action: "approved",
    effectiveAt: notice.verifiedAt,
    reason: "Human-reviewed and approved from the official notice.",
    evidenceUrl: notice.notificationUrl,
    pullRequestNumber,
    before: null,
    after: notice
  };
}

function lifecycleEvent(action, before, after, pullRequestNumber = 17) {
  return {
    eventId: `${after.id}:${after.revision}:${action}`,
    noticeId: after.id,
    revision: after.revision,
    action,
    effectiveAt: action === "corrected" ? after.verifiedAt : "2026-12-10",
    reason: `Reviewed ${action} based on official evidence.`,
    evidenceUrl: after.notificationUrl,
    pullRequestNumber,
    before,
    after
  };
}

function lifecycleProposal(baseDatabase, events) {
  const finalNotice = events[events.length - 1].after;
  return {
    ...baseDatabase,
    history: {
      ...baseDatabase.history,
      events: [...baseDatabase.history.events, ...events]
    },
    published: {
      ...baseDatabase.published,
      notices: baseDatabase.published.notices.map(notice => (
        notice.id === finalNotice.id ? finalNotice : notice
      ))
    }
  };
}

function validateReview(baseDatabase, currentDatabase, pullRequestNumber = 17) {
  return validateReviewChanges(baseDatabase, currentDatabase, { pullRequestNumber });
}

function publishedFixture() {
  const candidate = pendingCandidate();
  return {
    ...candidate,
    publishedAt: "2026-12-08",
    verificationStatus: "approved",
    verifiedAt: "2026-12-09",
    updatedAt: "2026-12-09",
    status: "published",
    revision: 1,
    hasCorrections: false
  };
}

function createWorkspace(t, { published = [], pending = [] } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "jan-sewa-approval-test-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dataDir = path.join(root, "data");
  const hiddenDataDir = path.join(root, ".github", "data");
  const monitorDir = path.join(root, "monitor");
  const outputDir = path.join(root, "review");
  fs.mkdirSync(dataDir);
  fs.mkdirSync(hiddenDataDir, { recursive: true });
  fs.mkdirSync(monitorDir);

  const database = JSON.parse(JSON.stringify(sourceDatabase));
  database.published.notices = published.map(notice => ({
    revision: 1,
    hasCorrections: false,
    ...notice
  }));
  database.history.events = database.published.notices.map(notice => approvedEvent(notice));
  database.pending.pending = pending;
  fs.writeFileSync(path.join(dataDir, "jan-sewa-notices.json"), JSON.stringify(database.published));
  fs.writeFileSync(path.join(dataDir, "jan-sewa-notice-history.json"), JSON.stringify(database.history));
  fs.writeFileSync(path.join(dataDir, "jan-sewa-sources.json"), JSON.stringify(database.sources));
  fs.writeFileSync(
    path.join(hiddenDataDir, "jan-sewa-pending.json"),
    JSON.stringify(database.pending)
  );
  return { root, dataDir, monitorDir, outputDir, hiddenDataDir };
}

function writeMonitorQueue(workspace, pending) {
  fs.writeFileSync(
    path.join(workspace.monitorDir, "jan-sewa-pending.json"),
    JSON.stringify({ schemaVersion: 1, pending })
  );
}

function prepare(workspace) {
  return prepareReviewPullRequest({
    dataDir: workspace.dataDir,
    monitorDir: workspace.monitorDir,
    outputDir: workspace.outputDir,
    repositoryRoot: workspace.root
  });
}

function assertRejectedPreparationPreservesPending(workspace, monitoredPending, errorPattern) {
  const pendingFile = path.join(workspace.hiddenDataDir, "jan-sewa-pending.json");
  const originalPending = fs.readFileSync(pendingFile, "utf8");
  writeMonitorQueue(workspace, monitoredPending);

  assert.throws(() => prepare(workspace), errorPattern);
  assert.equal(fs.readFileSync(pendingFile, "utf8"), originalPending);
}

function createGitReviewBase(t, {
  basePublished = sourceDatabase.published,
  baseSources = sourceDatabase.sources,
  baseHistory = sourceDatabase.history,
  basePending = sourceDatabase.pending,
  prPublished = sourceDatabase.published,
  prSources = sourceDatabase.sources,
  prHistory = sourceDatabase.history,
  prPending = sourceDatabase.pending
} = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "jan-sewa-base-test-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dataDir = path.join(root, "data");
  const hiddenDataDir = path.join(root, ".github", "data");
  fs.mkdirSync(dataDir);
  fs.mkdirSync(hiddenDataDir, { recursive: true });

  if (basePublished !== null) {
    fs.writeFileSync(
      path.join(dataDir, "jan-sewa-notices.json"),
      JSON.stringify(basePublished)
    );
  }
  if (baseSources !== null) {
    fs.writeFileSync(
      path.join(dataDir, "jan-sewa-sources.json"),
      JSON.stringify(baseSources)
    );
  }
  if (baseHistory !== null) {
    fs.writeFileSync(
      path.join(dataDir, "jan-sewa-notice-history.json"),
      JSON.stringify(baseHistory)
    );
  }
  if (basePending !== null) {
    fs.writeFileSync(
      path.join(hiddenDataDir, "jan-sewa-pending.json"),
      JSON.stringify(basePending)
    );
  }

  execFileSync("git", ["init", "-q"], { cwd: root });
  execFileSync("git", ["config", "user.name", "Test"], { cwd: root });
  execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: root });
  execFileSync("git", ["add", "."], { cwd: root });
  execFileSync("git", ["commit", "-qm", "Create notification baseline"], { cwd: root });
  const baseSha = execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: root,
    encoding: "utf8"
  }).trim();

  fs.writeFileSync(
    path.join(dataDir, "jan-sewa-notices.json"),
    JSON.stringify(prPublished)
  );
  if (prHistory !== null) {
    fs.writeFileSync(
      path.join(dataDir, "jan-sewa-notice-history.json"),
      JSON.stringify(prHistory)
    );
  }
  fs.writeFileSync(
    path.join(dataDir, "jan-sewa-sources.json"),
    JSON.stringify(prSources)
  );
  fs.writeFileSync(
    path.join(hiddenDataDir, "jan-sewa-pending.json"),
    JSON.stringify(prPending)
  );

  return { root, baseSha, baseDir: path.join(root, "review-base") };
}

test("valid discoveries prepare a detailed review PR without changing the public feed", t => {
  const workspace = createWorkspace(t);
  const candidate = pendingCandidate();
  writeMonitorQueue(workspace, [candidate]);

  const result = prepare(workspace);
  const body = fs.readFileSync(
    path.join(workspace.outputDir, "jan-sewa-review-pr-body.md"),
    "utf8"
  );
  const publicFeed = JSON.parse(fs.readFileSync(
    path.join(workspace.dataDir, "jan-sewa-notices.json"),
    "utf8"
  ));
  const privateQueue = JSON.parse(fs.readFileSync(
    path.join(workspace.hiddenDataDir, "jan-sewa-pending.json"),
    "utf8"
  ));

  assert.equal(result.hasChanges, true);
  assert.equal(result.discoveryCount, 1);
  assert.equal(privateQueue.pending[0].status, "pending");
  assert.equal(publicFeed.notices.length, 0);
  assert.match(body, /Review and publication/);
  assert.match(body, /Admit Cards/);
  assert.match(body, /Test-only admit card notice/);
  assert.match(body, /National Testing Agency/);
  assert.match(body, /https:\/\/nta\.ac\.in\//);
  assert.match(body, /test-candidate\.pdf/);
  assert.match(body, /Not provided by source/);
  assert.match(body, /Verification limitations/);
  assert.match(body, /\*\*PASS\*\*/);
});

test("existing pending discoveries are deduplicated and do not produce another PR", t => {
  const candidate = pendingCandidate();
  const workspace = createWorkspace(t, { pending: [candidate] });
  writeMonitorQueue(workspace, [candidate]);

  const result = prepare(workspace);

  assert.equal(result.hasChanges, false);
  assert.equal(result.status, "no_changes");
  assert.equal(fs.existsSync(path.join(workspace.outputDir, "jan-sewa-review-pr-body.md")), false);
});

test("modified existing pending notices are rejected without changing the repository queue", t => {
  const existing = pendingCandidate();
  const workspace = createWorkspace(t, { pending: [existing] });

  assertRejectedPreparationPreservesPending(
    workspace,
    [{ ...existing, title: "Modified existing pending notice" }],
    /changed or removed/
  );
});

test("removed existing pending notices are rejected without changing the repository queue", t => {
  const existing = pendingCandidate();
  const workspace = createWorkspace(t, { pending: [existing] });

  assertRejectedPreparationPreservesPending(workspace, [], /changed or removed/);
});

test("duplicate notification IDs in monitoring output are rejected without changing the repository queue", t => {
  const existing = pendingCandidate();
  const workspace = createWorkspace(t);
  const duplicateId = {
    ...existing,
    notificationUrl: "https://nta.ac.in/Download/Notice/test-candidate-duplicate-id.pdf"
  };

  assertRejectedPreparationPreservesPending(
    workspace,
    [existing, duplicateId],
    /duplicates notification ID/
  );
});

test("duplicate notification URLs in monitoring output are rejected without changing the repository queue", t => {
  const existing = pendingCandidate();
  const workspace = createWorkspace(t);
  const duplicateUrl = {
    ...existing,
    id: "nta-test-pending-candidate-duplicate-url"
  };

  assertRejectedPreparationPreservesPending(
    workspace,
    [existing, duplicateUrl],
    /duplicates another notification URL/
  );
});

test("valid new discoveries are added while existing pending records remain unchanged", t => {
  const existing = pendingCandidate();
  const newDiscovery = {
    ...pendingCandidate(),
    id: "nta-test-new-pending-candidate",
    title: "New test admit card notice",
    notificationUrl: "https://nta.ac.in/Download/Notice/test-new-candidate.pdf"
  };
  const workspace = createWorkspace(t, { pending: [existing] });
  writeMonitorQueue(workspace, [existing, newDiscovery]);

  const result = prepare(workspace);
  const privateQueue = JSON.parse(fs.readFileSync(
    path.join(workspace.hiddenDataDir, "jan-sewa-pending.json"),
    "utf8"
  ));

  assert.equal(result.hasChanges, true);
  assert.equal(result.discoveryCount, 1);
  assert.deepEqual(privateQueue.pending[0], existing);
  assert.deepEqual(privateQueue.pending[1], newDiscovery);
});

test("invalid discoveries are rejected before PR preparation", t => {
  const workspace = createWorkspace(t);
  writeMonitorQueue(workspace, [{ ...pendingCandidate(), category: "scholarships" }]);

  assert.throws(() => prepare(workspace), /failed validation/);
});

test("empty discovery does not create an empty review PR", t => {
  const workspace = createWorkspace(t);
  writeMonitorQueue(workspace, []);

  const result = prepare(workspace);

  assert.equal(result.hasChanges, false);
  assert.equal(result.discoveryCount, 0);
  assert.equal(fs.existsSync(path.join(workspace.outputDir, "jan-sewa-review-pr-body.md")), false);
});

test("a simulated merge of a manually promoted notice updates the published JSON", t => {
  const candidate = pendingCandidate();
  const workspace = createWorkspace(t, { pending: [candidate] });
  const baseDatabase = readDatabase(workspace.dataDir);
  const published = {
    ...candidate,
    publishedAt: "2026-12-08",
    verificationStatus: "approved",
    verifiedAt: "2026-12-09",
    updatedAt: "2026-12-09",
    status: "published",
    revision: 1,
    hasCorrections: false
  };
  const currentDatabase = {
    ...baseDatabase,
    history: {
      ...baseDatabase.history,
      events: [approvedEvent(published)]
    },
    published: {
      ...baseDatabase.published,
      notices: [published]
    },
    pending: {
      ...baseDatabase.pending,
      pending: []
    }
  };

  assert.deepEqual(validateReview(baseDatabase, currentDatabase, 1), []);
  fs.writeFileSync(
    path.join(workspace.dataDir, "jan-sewa-notices.json"),
    JSON.stringify(currentDatabase.published)
  );
  fs.writeFileSync(
    path.join(workspace.dataDir, "jan-sewa-notice-history.json"),
    JSON.stringify(currentDatabase.history)
  );
  fs.writeFileSync(
    path.join(workspace.hiddenDataDir, "jan-sewa-pending.json"),
    JSON.stringify(currentDatabase.pending)
  );
  assert.deepEqual(validateDatabase(readDatabase(workspace.dataDir)), []);
  assert.equal(readDatabase(workspace.dataDir).published.notices[0].status, "published");
});

test("a missing published feed in the base commit uses the empty schema", t => {
  const workspace = createGitReviewBase(t, {
    basePublished: null,
    baseHistory: { schemaVersion: 1, events: [] },
    basePending: {
      ...sourceDatabase.pending,
      pending: [
        ...originalUpscPendingCandidates(),
        ...sourceDatabase.pending.pending
      ]
    },
    prPublished: sourceDatabase.published
  });
  loadBaseNotificationData({
    baseSha: workspace.baseSha,
    outputDir: workspace.baseDir,
    repositoryRoot: workspace.root
  });
  const baseDatabase = readDatabase(path.join(workspace.baseDir, "data"));
  const currentDatabase = sourceDatabase;

  assert.deepEqual(baseDatabase.published, {
    schemaVersion: 3,
    lastReviewed: null,
    notices: []
  });
  assert.deepEqual(validateReview(baseDatabase, currentDatabase, 6), []);
});

test("an existing published feed is loaded from the base commit", t => {
  const notice = {
    ...pendingCandidate(),
    publishedAt: "2026-12-08",
    verificationStatus: "approved",
    verifiedAt: "2026-12-09",
    status: "published",
    revision: 1,
    hasCorrections: false
  };
  const published = {
    ...sourceDatabase.published,
    notices: [notice]
  };
  const workspace = createGitReviewBase(t, {
    basePublished: published,
    baseHistory: {
      schemaVersion: 1,
      events: [approvedEvent(notice)]
    },
    prPublished: sourceDatabase.published
  });
  loadBaseNotificationData({
    baseSha: workspace.baseSha,
    outputDir: workspace.baseDir,
    repositoryRoot: workspace.root
  });

  assert.deepEqual(
    readDatabase(path.join(workspace.baseDir, "data")).published,
    published
  );
});

test("legacy v2 migration preserves fields and records a non-review baseline in an isolated fixture", t => {
  const legacyNotice = {
    ...pendingCandidate(),
    publishedAt: "2026-12-08",
    verificationStatus: "approved",
    verifiedAt: "2026-12-09",
    updatedAt: "2026-12-09",
    status: "published"
  };
  const legacyPublished = {
    schemaVersion: 2,
    lastReviewed: null,
    notices: [legacyNotice]
  };
  const migrated = migrateDatabaseV2({
    ...sourceDatabase,
    published: legacyPublished,
    history: { schemaVersion: 1, events: [] }
  }, 47);
  const workspace = createGitReviewBase(t, {
    basePublished: legacyPublished,
    baseHistory: null,
    prPublished: migrated.published,
    prHistory: migrated.history
  });

  loadBaseNotificationData({
    baseSha: workspace.baseSha,
    outputDir: workspace.baseDir,
    repositoryRoot: workspace.root
  });
  const baseDatabase = readDatabase(path.join(workspace.baseDir, "data"));
  const currentDatabase = readDatabase(path.join(workspace.root, "data"));
  const migratedNotice = currentDatabase.published.notices[0];
  const preservedFields = Object.fromEntries(
    Object.keys(legacyNotice).map(field => [field, migratedNotice[field]])
  );

  assert.deepEqual(preservedFields, legacyNotice);
  assert.equal(migratedNotice.revision, 1);
  assert.equal(migratedNotice.hasCorrections, false);
  assert.equal(currentDatabase.history.events[0].action, "baseline");
  assert.equal(currentDatabase.history.events[0].effectiveAt, null);
  assert.match(currentDatabase.history.events[0].reason, /no new human review is asserted/);
  assert.deepEqual(validateReviewChanges(baseDatabase, currentDatabase, {
    pullRequestNumber: 47
  }), []);
});

test("altered or fabricated migration baseline snapshots are rejected", t => {
  const legacyNotice = {
    ...pendingCandidate(),
    publishedAt: "2026-12-08",
    verificationStatus: "approved",
    verifiedAt: "2026-12-09",
    updatedAt: "2026-12-09",
    status: "published"
  };
  const legacyPublished = {
    schemaVersion: 2,
    lastReviewed: null,
    notices: [legacyNotice]
  };
  const migrated = migrateDatabaseV2({
    ...sourceDatabase,
    published: legacyPublished,
    history: { schemaVersion: 1, events: [] }
  }, 47);
  const workspace = createGitReviewBase(t, {
    basePublished: legacyPublished,
    baseHistory: null,
    prPublished: migrated.published,
    prHistory: migrated.history
  });
  loadBaseNotificationData({
    baseSha: workspace.baseSha,
    outputDir: workspace.baseDir,
    repositoryRoot: workspace.root
  });
  const baseDatabase = readDatabase(path.join(workspace.baseDir, "data"));
  const currentDatabase = readDatabase(path.join(workspace.root, "data"));
  currentDatabase.history.events[0].after.title = "Fabricated altered baseline";
  currentDatabase.history.events[0].reason = "Fabricated human review";
  currentDatabase.published.notices[0].title = "Fabricated altered baseline";

  const errors = validateReviewChanges(baseDatabase, currentDatabase, {
    pullRequestNumber: 47
  });
  assert.ok(errors.some(error => (
    error.includes("baseline")
    && (error.includes("migration-only") || error.includes("unchanged"))
  )), JSON.stringify(errors));
});

test("a missing source registry in the base commit fails closed", t => {
  const workspace = createGitReviewBase(t, { baseSources: null });
  assert.throws(
    () => loadBaseNotificationData({
      baseSha: workspace.baseSha,
      outputDir: workspace.baseDir,
      repositoryRoot: workspace.root
    }),
    /Required base source registry is missing/
  );
});

test("an existing source registry is loaded from the base commit", t => {
  const baseSources = JSON.parse(JSON.stringify(sourceDatabase.sources));
  baseSources.sources[0].notes = "Base commit registry fixture.";
  const workspace = createGitReviewBase(t, {
    baseSources,
    prSources: sourceDatabase.sources
  });
  loadBaseNotificationData({
    baseSha: workspace.baseSha,
    outputDir: workspace.baseDir,
    repositoryRoot: workspace.root
  });

  const loadedSources = readDatabase(path.join(workspace.baseDir, "data")).sources;
  assert.deepEqual(loadedSources, baseSources);
  assert.notDeepEqual(loadedSources, sourceDatabase.sources);
});

test("missing GitHub event path fails closed", () => {
  assert.throws(
    () => pullRequestNumberFromEnvironment({}),
    /GITHUB_EVENT_PATH is required/
  );
});

test("valid GitHub pull request event supplies the review identity", t => {
  const eventDir = fs.mkdtempSync(path.join(os.tmpdir(), "jan-sewa-event-test-"));
  t.after(() => fs.rmSync(eventDir, { recursive: true, force: true }));
  const eventPath = path.join(eventDir, "event.json");
  fs.writeFileSync(eventPath, JSON.stringify({ pull_request: { number: 42 } }));

  assert.equal(
    pullRequestNumberFromEnvironment({ GITHUB_EVENT_PATH: eventPath }),
    42
  );
});

test("malformed GitHub event JSON fails closed", t => {
  const eventDir = fs.mkdtempSync(path.join(os.tmpdir(), "jan-sewa-event-test-"));
  t.after(() => fs.rmSync(eventDir, { recursive: true, force: true }));
  const eventPath = path.join(eventDir, "event.json");
  fs.writeFileSync(eventPath, "{ malformed");

  assert.throws(
    () => pullRequestNumberFromEnvironment({ GITHUB_EVENT_PATH: eventPath }),
    /GitHub event payload is missing or invalid JSON/
  );
});

test("missing pull request number in GitHub event fails closed", t => {
  const eventDir = fs.mkdtempSync(path.join(os.tmpdir(), "jan-sewa-event-test-"));
  t.after(() => fs.rmSync(eventDir, { recursive: true, force: true }));
  const eventPath = path.join(eventDir, "event.json");
  fs.writeFileSync(eventPath, JSON.stringify({ pull_request: {} }));

  assert.throws(
    () => pullRequestNumberFromEnvironment({ GITHUB_EVENT_PATH: eventPath }),
    /GitHub pull_request event number is missing or invalid/
  );
});

test("review changes reject missing or invalid explicitly supplied PR numbers", () => {
  for (const pullRequestNumber of [undefined, null, 0, -1, 1.5, "17"]) {
    const options = pullRequestNumber === undefined ? {} : { pullRequestNumber };
    const errors = validateReviewChanges(sourceDatabase, sourceDatabase, options);
    assert.ok(errors.some(error => error.includes("A valid pull request number is required")));
  }
});

test("review changes reject a PR number that does not match appended history", t => {
  const workspace = createWorkspace(t, { published: [publishedFixture()] });
  const baseDatabase = readDatabase(workspace.dataDir);
  const active = baseDatabase.published.notices[0];
  const expired = {
    ...active,
    lifecycleStatus: "expired",
    revision: 2,
    updatedAt: "2026-12-10"
  };
  const proposal = lifecycleProposal(baseDatabase, [
    lifecycleEvent("expired", active, expired, 17)
  ]);

  assert.ok(validateReviewChanges(baseDatabase, proposal, {
    pullRequestNumber: 18
  }).some(error => error.includes("must reference pull request #18")));
});

test("a missing pending queue in the base commit uses the PR schema without PR notices", t => {
  const prPending = {
    ...sourceDatabase.pending,
    pending: [pendingCandidate()]
  };
  const workspace = createGitReviewBase(t, {
    basePending: null,
    prPending
  });

  loadBaseNotificationData({
    baseSha: workspace.baseSha,
    outputDir: workspace.baseDir,
    repositoryRoot: workspace.root
  });

  assert.deepEqual(
    readDatabase(path.join(workspace.baseDir, "data")).pending,
    { ...prPending, pending: [] }
  );
});

test("an existing pending queue is loaded from the base commit", t => {
  const basePending = {
    ...sourceDatabase.pending,
    pending: [pendingCandidate()]
  };
  const workspace = createGitReviewBase(t, {
    basePending,
    prPending: sourceDatabase.pending
  });

  loadBaseNotificationData({
      baseSha: workspace.baseSha,
      outputDir: workspace.baseDir,
      repositoryRoot: workspace.root
  });

  assert.deepEqual(
    readDatabase(path.join(workspace.baseDir, "data")).pending,
    basePending
  );
});

test("a missing pending queue in the PR checkout fails", t => {
  const workspace = createGitReviewBase(t);
  fs.rmSync(path.join(workspace.root, ".github", "data", "jan-sewa-pending.json"));

  assert.throws(
    () => loadBaseNotificationData({
      baseSha: workspace.baseSha,
      outputDir: workspace.baseDir,
      repositoryRoot: workspace.root
    }),
    /Required data file is missing: .*jan-sewa-pending\.json/
  );
});

test("an invalid pending queue in the PR checkout fails", t => {
  const workspace = createGitReviewBase(t);
  fs.writeFileSync(
    path.join(workspace.root, ".github", "data", "jan-sewa-pending.json"),
    JSON.stringify({ schemaVersion: 2, pending: [] })
  );

  assert.throws(
    () => loadBaseNotificationData({
      baseSha: workspace.baseSha,
      outputDir: workspace.baseDir,
      repositoryRoot: workspace.root
    }),
    /pending\.schemaVersion must be 1/
  );
});

test("review validation rejects changes to existing approved records", t => {
  const published = {
    id: "existing-approved-test",
    category: "admit-cards",
    title: "Existing approved test notice",
    summary: null,
    department: ntaSource.organizationName,
    sourceId: ntaSource.id,
    sourceName: ntaSource.organizationName,
    officialUrl: ntaSource.officialUrl,
    notificationUrl: "https://nta.ac.in/Download/Notice/existing-approved-test.pdf",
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
  const workspace = createWorkspace(t, { published: [published] });
  const baseDatabase = readDatabase(workspace.dataDir);
  const changedDatabase = JSON.parse(JSON.stringify(baseDatabase));
  changedDatabase.published.notices[0].title = "Changed approved title";

  const errors = validateReview(baseDatabase, changedDatabase);

  assert.ok(errors.length > 0);
  assert.ok(errors.some(error => error.includes("history snapshot")));
});

test("one PR can append ordered expiry, correction-while-expired, and separate reinstatement events", t => {
  const workspace = createWorkspace(t, { published: [publishedFixture()] });
  const baseDatabase = readDatabase(workspace.dataDir);
  const active = baseDatabase.published.notices[0];
  const expired = {
    ...active,
    lifecycleStatus: "expired",
    revision: 2,
    updatedAt: "2026-12-10"
  };
  const correctedExpired = {
    ...expired,
    summary: "Clarification from the issuing authority.",
    verifiedAt: "2026-12-10",
    revision: 3,
    hasCorrections: true
  };
  const reinstated = {
    ...correctedExpired,
    lifecycleStatus: "active",
    revision: 4
  };
  const proposed = lifecycleProposal(baseDatabase, [
    lifecycleEvent("expired", active, expired),
    lifecycleEvent("corrected", expired, correctedExpired),
    lifecycleEvent("reinstated", correctedExpired, reinstated)
  ]);

  assert.deepEqual(validateReview(baseDatabase, proposed), []);
});

test("active and withdrawn notices can be corrected without changing their lifecycle state", t => {
  const activeWorkspace = createWorkspace(t, { published: [publishedFixture()] });
  const activeBase = readDatabase(activeWorkspace.dataDir);
  const active = activeBase.published.notices[0];
  const correctedActive = {
    ...active,
    summary: "A verified correction while active.",
    verifiedAt: "2026-12-10",
    updatedAt: "2026-12-10",
    revision: 2,
    hasCorrections: true
  };
  assert.deepEqual(validateReview(activeBase, lifecycleProposal(activeBase, [
    lifecycleEvent("corrected", active, correctedActive)
  ])), []);

  const withdrawn = {
    ...active,
    lifecycleStatus: "withdrawn",
    revision: 2,
    updatedAt: "2026-12-10"
  };
  const correctedWithdrawn = {
    ...withdrawn,
    summary: "A verified historical correction; still withdrawn.",
    verifiedAt: "2026-12-10",
    revision: 3,
    hasCorrections: true
  };
  assert.deepEqual(validateReview(activeBase, lifecycleProposal(activeBase, [
    lifecycleEvent("withdrawn", active, withdrawn),
    lifecycleEvent("corrected", withdrawn, correctedWithdrawn)
  ])), []);
});

test("active notices can be withdrawn while retaining their record", t => {
  const workspace = createWorkspace(t, { published: [publishedFixture()] });
  const baseDatabase = readDatabase(workspace.dataDir);
  const active = baseDatabase.published.notices[0];
  const withdrawn = {
    ...active,
    lifecycleStatus: "withdrawn",
    revision: 2,
    updatedAt: "2026-12-10"
  };
  const proposed = lifecycleProposal(baseDatabase, [
    lifecycleEvent("withdrawn", active, withdrawn)
  ]);

  assert.deepEqual(validateReview(baseDatabase, proposed), []);
  assert.equal(proposed.published.notices.length, 1);
});

test("expired notices may be withdrawn and withdrawn notices require reinstatement", t => {
  const workspace = createWorkspace(t, { published: [publishedFixture()] });
  const baseDatabase = readDatabase(workspace.dataDir);
  const active = baseDatabase.published.notices[0];
  const expired = {
    ...active,
    lifecycleStatus: "expired",
    revision: 2,
    updatedAt: "2026-12-10"
  };
  const withdrawn = {
    ...expired,
    lifecycleStatus: "withdrawn",
    revision: 3
  };
  const reinstated = {
    ...withdrawn,
    lifecycleStatus: "active",
    revision: 4
  };
  const proposal = lifecycleProposal(baseDatabase, [
    lifecycleEvent("expired", active, expired),
    lifecycleEvent("withdrawn", expired, withdrawn),
    lifecycleEvent("reinstated", withdrawn, reinstated)
  ]);

  assert.deepEqual(validateReview(baseDatabase, proposal), []);
});

test("correction cannot reactivate an expired notice", t => {
  const workspace = createWorkspace(t, { published: [publishedFixture()] });
  const baseDatabase = readDatabase(workspace.dataDir);
  const active = baseDatabase.published.notices[0];
  const expired = {
    ...active,
    lifecycleStatus: "expired",
    revision: 2,
    updatedAt: "2026-12-10"
  };
  const reactivatedCorrection = {
    ...expired,
    lifecycleStatus: "active",
    summary: "Correction must not reactivate.",
    verifiedAt: "2026-12-10",
    revision: 3,
    hasCorrections: true
  };
  const proposed = lifecycleProposal(baseDatabase, [
    lifecycleEvent("expired", active, expired),
    lifecycleEvent("corrected", expired, reactivatedCorrection)
  ]);

  assert.ok(validateReview(baseDatabase, proposed).some(error => (
    error.includes("corrections cannot change lifecycleStatus")
  )));
});

test("expiry cannot directly reactivate and withdrawn notices cannot be expired again", t => {
  const workspace = createWorkspace(t, { published: [publishedFixture()] });
  const baseDatabase = readDatabase(workspace.dataDir);
  const active = baseDatabase.published.notices[0];
  const incorrectlyActive = {
    ...active,
    revision: 2,
    updatedAt: "2026-12-10"
  };
  const invalidExpiry = lifecycleProposal(baseDatabase, [
    lifecycleEvent("expired", active, incorrectlyActive)
  ]);
  assert.ok(validateReview(baseDatabase, invalidExpiry).length > 0);

  const withdrawn = {
    ...active,
    lifecycleStatus: "withdrawn",
    revision: 2,
    updatedAt: "2026-12-10"
  };
  const alreadyWithdrawn = lifecycleProposal(baseDatabase, [
    lifecycleEvent("withdrawn", active, withdrawn),
    lifecycleEvent("expired", withdrawn, {
      ...withdrawn,
      lifecycleStatus: "expired",
      revision: 3
    })
  ]);
  assert.ok(validateReview(baseDatabase, alreadyWithdrawn).length > 0);
});

test("history changes and removals from the base branch are rejected", t => {
  const workspace = createWorkspace(t, { published: [publishedFixture()] });
  const baseDatabase = readDatabase(workspace.dataDir);
  const tampered = JSON.parse(JSON.stringify(baseDatabase));
  tampered.history.events[0].reason = "Altered old approval";

  assert.ok(validateReview(baseDatabase, tampered).some(error => (
    error.includes("final history snapshot") || error.includes("Existing lifecycle history events")
  )));

  const deleted = JSON.parse(JSON.stringify(baseDatabase));
  deleted.history.events = [];
  assert.ok(validateReview(baseDatabase, deleted).length > 0);
});

test("published notice IDs cannot be removed or reused", t => {
  const workspace = createWorkspace(t, { published: [publishedFixture()] });
  const baseDatabase = readDatabase(workspace.dataDir);
  const removed = JSON.parse(JSON.stringify(baseDatabase));
  removed.published.notices = [];
  removed.history.events = [];

  assert.ok(validateReview(baseDatabase, removed).length > 0);

  const reused = JSON.parse(JSON.stringify(baseDatabase));
  reused.pending.pending = [{
    ...pendingCandidate(),
    id: reused.published.notices[0].id
  }];
  assert.ok(validateDatabase(reused).some(error => error.includes("duplicates notification ID")));
});

test("homepage renders a manually promoted notice and filters pending records", async () => {
  const scriptPath = path.join(__dirname, "..", "js", "jan-sewa-portal.js");
  const script = fs.readFileSync(scriptPath, "utf8");
  const approved = {
    ...pendingCandidate(),
    title: "Published test admit card",
    publishedAt: "2026-12-08",
    verificationStatus: "approved",
    verifiedAt: "2026-12-09",
    status: "published"
  };
  const unapproved = {
    ...pendingCandidate(),
    id: "nta-test-unapproved",
    notificationUrl: "https://nta.ac.in/Download/Notice/test-unapproved.pdf",
    title: "Unapproved test notice"
  };
  const sections = [
    "Latest Jobs", "Results", "Admit Cards", "Answer Keys", "Admissions", "Online Services"
  ].map(category => {
    const list = { innerHTML: "" };
    const button = {
      dataset: { expanded: "false" },
      addEventListener() {},
      setAttribute() {},
      innerHTML: ""
    };
    const feedback = { textContent: "" };
    return {
      dataset: { jkCategory: category },
      list,
      querySelector(selector) {
        return {
          ".jk-board-list": list,
          ".jk-view-more": button,
          ".jk-board-feedback": feedback
        }[selector];
      }
    };
  });
  const document = {
    readyState: "complete",
    querySelectorAll: () => sections
  };
  const context = {
    document,
    fetch: async () => ({
      ok: true,
      json: async () => ({ notices: [approved, unapproved] })
    }),
    console: { error() {} },
    URL,
    Map,
    Date
  };

  vm.runInNewContext(script, context);
  await new Promise(resolve => setImmediate(resolve));

  const admitCards = sections.find(section => section.dataset.jkCategory === "Admit Cards");
  assert.match(admitCards.list.innerHTML, /Published test admit card/);
  assert.doesNotMatch(sections.map(section => section.list.innerHTML).join(" "), /Unapproved test notice/);
});

test("notification workflows contain no automatic PR merge command", () => {
  const root = path.join(__dirname, "..", ".github", "workflows");
  const contents = fs.readdirSync(root)
    .filter(name => name.endsWith(".yml") || name.endsWith(".yaml"))
    .map(name => fs.readFileSync(path.join(root, name), "utf8"))
    .join("\n");

  assert.doesNotMatch(contents, /gh\s+pr\s+merge|enable-pull-request-automerge|auto-merge/i);
  assert.doesNotMatch(
    contents,
    /gh\s+pr\s+review[^\r\n]*--approve|auto-approve|deploy-pages|actions\/deploy/i
  );
  assert.doesNotMatch(contents, /pull_request_target|workflow_run/i);
});

test("review workflow runs the authoritative validators for every PR targeting main", () => {
  const root = path.join(__dirname, "..");
  const workflow = fs.readFileSync(
    path.join(root, ".github", "workflows", "jan-sewa-notice-review.yml"),
    "utf8"
  );
  const reviewValidator = fs.readFileSync(
    path.join(root, "scripts", "validate-jan-sewa-review.js"),
    "utf8"
  );

  assert.match(workflow, /^on:\r?\n  pull_request:\r?\n    branches:\r?\n      - main/m);
  assert.doesNotMatch(workflow, /pull_request_target/);
  assert.doesNotMatch(workflow, /^\s+paths:/m);
  assert.match(workflow, /node scripts\/load-jan-sewa-review-base\.js "\$BASE_SHA"/);
  assert.match(workflow, /node scripts\/validate-jan-sewa-data\.js/);
  assert.match(workflow, /node scripts\/validate-jan-sewa-review\.js --base-dir/);
  assert.match(workflow, /GITHUB_EVENT_PATH: \$\{\{ github\.event_path \}\}/);
  assert.match(workflow, /BASE_SHA: \$\{\{ github\.event\.pull_request\.base\.sha \}\}/);
  assert.match(reviewValidator, /pullRequestNumberFromEnvironment\(\)/);
  assert.match(reviewValidator, /A valid pull request number is required/);
  assert.match(workflow, /set -euo pipefail/);
  assert.doesNotMatch(workflow, /continue-on-error:\s*true/);
  assert.doesNotMatch(workflow, /secrets\.|GH_TOKEN:/i);
  assert.match(workflow, /persist-credentials: false/);
});

test("review workflow has only read permissions and pins its actions", () => {
  const workflow = fs.readFileSync(
    path.join(__dirname, "..", ".github", "workflows", "jan-sewa-notice-review.yml"),
    "utf8"
  );
  const permissions = workflow.match(/^permissions:\r?\n((?:  [^\r\n]+\r?\n)+)/m);
  assert.ok(permissions, "Expected explicit workflow permissions.");
  assert.deepEqual(
    permissions[1].trim().split(/\r?\n/).map(line => line.trim()).sort(),
    ["contents: read", "pull-requests: read"]
  );
  const actionRefs = [...workflow.matchAll(/uses:\s*([^@\s]+)@([^\s#]+)/g)];
  assert.ok(actionRefs.length > 0);
  assert.ok(actionRefs.every(([, , ref]) => /^[a-f0-9]{40}$/.test(ref)));
});

test("source monitor remains disabled and only stages pending review data", () => {
  const root = path.join(__dirname, "..");
  const sources = JSON.parse(fs.readFileSync(
    path.join(root, "data", "jan-sewa-sources.json"),
    "utf8"
  ));
  const workflow = fs.readFileSync(
    path.join(root, ".github", "workflows", "jan-sewa-source-monitor.yml"),
    "utf8"
  );
  const monitorScript = fs.readFileSync(
    path.join(root, "scripts", "monitor-jan-sewa-sources.js"),
    "utf8"
  );

  assert.equal(sources.sources.length, 7);
  assert.ok(sources.sources.every(source => (
    source.enabled === false && source.checkingMethod === "manual-review-only"
  )));
  assert.match(monitorScript, /if \(!source\.enabled\)/);
  assert.match(workflow, /git add -- \.github\/data\/jan-sewa-pending\.json/);
  assert.doesNotMatch(workflow, /git add[^\r\n]*data\/jan-sewa-notices\.json/);
  assert.doesNotMatch(workflow, /git push[^\r\n]*main/i);
  assert.doesNotMatch(workflow, /node scripts\/validate-jan-sewa-review\.js/);
});

test("source monitor retains only its existing pending-review PR write scope", () => {
  const workflow = fs.readFileSync(
    path.join(__dirname, "..", ".github", "workflows", "jan-sewa-source-monitor.yml"),
    "utf8"
  );

  assert.match(workflow, /^permissions:\r?\n  contents: read/m);
  assert.match(
    workflow,
    /^\s{4}permissions:\r?\n\s{6}contents: write\r?\n\s{6}pull-requests: write/m
  );
  const actionRefs = [...workflow.matchAll(/uses:\s*([^@\s]+)@([^\s#]+)/g)];
  assert.ok(actionRefs.length > 0);
  assert.ok(actionRefs.every(([, , ref]) => /^[a-f0-9]{40}$/.test(ref)));
});
