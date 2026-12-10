const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");
const test = require("node:test");
const { readDatabase, validateDatabase } = require("../scripts/validate-jan-sewa-data");
const { loadBaseNotificationData } = require("../scripts/load-jan-sewa-review-base");
const { prepareReviewPullRequest } = require("../scripts/prepare-jan-sewa-review-pr");
const { validateReviewChanges } = require("../scripts/validate-jan-sewa-review");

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
  database.published.notices = published;
  database.pending.pending = pending;
  fs.writeFileSync(path.join(dataDir, "jan-sewa-notices.json"), JSON.stringify(database.published));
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

function createGitReviewBase(t, {
  basePublished = sourceDatabase.published,
  baseSources = sourceDatabase.sources,
  basePending = sourceDatabase.pending,
  prPublished = sourceDatabase.published,
  prSources = sourceDatabase.sources,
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
  const workspace = createWorkspace(t);
  const baseDatabase = readDatabase(workspace.dataDir);
  const candidate = pendingCandidate();
  const published = {
    ...candidate,
    publishedAt: "2026-12-08",
    verificationStatus: "approved",
    verifiedAt: "2026-12-09",
    updatedAt: "2026-12-09",
    status: "published"
  };
  const currentDatabase = {
    ...baseDatabase,
    published: {
      ...baseDatabase.published,
      notices: [published]
    },
    pending: {
      ...baseDatabase.pending,
      pending: []
    }
  };

  assert.deepEqual(validateReviewChanges(baseDatabase, currentDatabase), []);
  fs.writeFileSync(
    path.join(workspace.dataDir, "jan-sewa-notices.json"),
    JSON.stringify(currentDatabase.published)
  );
  fs.writeFileSync(
    path.join(workspace.hiddenDataDir, "jan-sewa-pending.json"),
    JSON.stringify(currentDatabase.pending)
  );
  assert.deepEqual(validateDatabase(readDatabase(workspace.dataDir)), []);
  assert.equal(readDatabase(workspace.dataDir).published.notices[0].status, "published");
});

test("a missing published feed in the base commit uses the empty schema", t => {
  const published = {
    ...sourceDatabase.published,
    notices: [{
      ...pendingCandidate(),
      publishedAt: "2026-12-08",
      verificationStatus: "approved",
      verifiedAt: "2026-12-09",
      status: "published"
    }]
  };
  const workspace = createGitReviewBase(t, {
    basePublished: null,
    prPublished: published
  });
  loadBaseNotificationData({
    baseSha: workspace.baseSha,
    outputDir: workspace.baseDir,
    repositoryRoot: workspace.root
  });
  const baseDatabase = readDatabase(path.join(workspace.baseDir, "data"));
  const currentDatabase = { ...sourceDatabase, published };

  assert.deepEqual(baseDatabase.published, {
    schemaVersion: 2,
    lastReviewed: null,
    notices: []
  });
  assert.deepEqual(validateReviewChanges(baseDatabase, currentDatabase), []);
});

test("an existing published feed is loaded from the base commit", t => {
  const published = {
    ...sourceDatabase.published,
    notices: [{
      ...pendingCandidate(),
      publishedAt: "2026-12-08",
      verificationStatus: "approved",
      verifiedAt: "2026-12-09",
      status: "published"
    }]
  };
  const workspace = createGitReviewBase(t, {
    basePublished: published,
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

test("a missing source registry in the base commit uses the PR registry unchanged", t => {
  const workspace = createGitReviewBase(t, { baseSources: null });
  loadBaseNotificationData({
    baseSha: workspace.baseSha,
    outputDir: workspace.baseDir,
    repositoryRoot: workspace.root
  });
  const baseDatabase = readDatabase(path.join(workspace.baseDir, "data"));

  assert.deepEqual(baseDatabase.sources, sourceDatabase.sources);
  assert.equal(baseDatabase.sources.sources.length, 7);
  assert.ok(baseDatabase.sources.sources.every(source => source.enabled === false));
  assert.deepEqual(validateReviewChanges(baseDatabase, sourceDatabase), []);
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

  const errors = validateReviewChanges(baseDatabase, changedDatabase);

  assert.ok(errors.some(error => error.includes("cannot be modified")));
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
});
