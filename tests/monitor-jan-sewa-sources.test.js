const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { readDatabase } = require("../scripts/validate-jan-sewa-data");
const { NTA_ADAPTER_METHOD, NTA_ARCHIVE_URL } = require("../scripts/jan-sewa-source-adapters");
const { runMonitoring } = require("../scripts/monitor-jan-sewa-sources");

const currentDatabase = readDatabase();
const ntaSource = currentDatabase.sources.sources.find(source => source.id === "nta");
const publishedFixture = {
  id: "test-approved-nta-notice",
  category: "admit-cards",
  title: "Test approved NTA notice",
  summary: null,
  department: ntaSource.organizationName,
  sourceId: ntaSource.id,
  sourceName: ntaSource.organizationName,
  officialUrl: ntaSource.officialUrl,
  notificationUrl: "https://nta.ac.in/Download/Notice/test-approved.pdf",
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

function createWorkspace(t, { published = [], pending = [], enableNta = false } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "jan-sewa-monitor-test-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dataDir = path.join(root, "data");
  const privateDataDir = path.join(root, ".github", "data");
  const outputDir = path.join(root, "output");
  fs.mkdirSync(dataDir);
  fs.mkdirSync(privateDataDir, { recursive: true });

  const database = JSON.parse(JSON.stringify(currentDatabase));
  database.published.notices = published;
  database.history.events = published.map(notice => ({
    eventId: `approved:${notice.id}`,
    noticeId: notice.id,
    revision: notice.revision,
    action: "approved",
    effectiveAt: notice.verifiedAt,
    reason: "Human-reviewed and approved from the official notice.",
    evidenceUrl: notice.notificationUrl,
    pullRequestNumber: 1,
    before: null,
    after: notice
  }));
  database.pending.pending = pending;
  if (enableNta) {
    const source = database.sources.sources.find(item => item.id === "nta");
    source.enabled = true;
    source.checkingMethod = NTA_ADAPTER_METHOD;
  }

  fs.writeFileSync(path.join(dataDir, "jan-sewa-notices.json"), JSON.stringify(database.published));
  fs.writeFileSync(path.join(dataDir, "jan-sewa-notice-history.json"), JSON.stringify(database.history));
  fs.writeFileSync(path.join(privateDataDir, "jan-sewa-pending.json"), JSON.stringify(database.pending));
  fs.writeFileSync(path.join(dataDir, "jan-sewa-sources.json"), JSON.stringify(database.sources));
  return { root, dataDir, outputDir };
}

function archiveResponse({
  title = "Release of Admit Card for Example Test",
  href = "/Download/Notice/example.pdf",
  contentType = "text/html"
} = {}) {
  const html = `<table id="tbl"><thead><tr><th>#</th><th>Notice Title</th><th>Attachement</th></tr></thead><tbody><tr><td>1</td><td><content>${title}</content></td><td><a href="${href}">Read More</a></td></tr></tbody></table>`;
  return {
    ok: true,
    status: 200,
    headers: { get: name => name === "content-type" ? contentType : null },
    text: async () => html
  };
}

function mockFetch(response) {
  return async (url, options) => {
    assert.equal(url, NTA_ARCHIVE_URL);
    assert.equal(options.method, "GET");
    return typeof response === "function" ? response() : response;
  };
}

const fixedNow = () => new Date("2026-12-10T09:30:00.000Z");

test("the adapter discovers a source-listed notice as pending without inventing its publication date", async t => {
  const workspace = createWorkspace(t, { enableNta: true });
  const result = await runMonitoring({
    ...workspace,
    fetchImpl: mockFetch(archiveResponse()),
    now: fixedNow
  });
  const candidate = result.pending[0];

  assert.equal(result.report.sources.find(source => source.sourceId === "nta").monitoringStatus, "checked");
  assert.equal(candidate.category, "admit-cards");
  assert.equal(candidate.publishedAt, null);
  assert.equal(candidate.status, "pending");
  assert.equal(candidate.verificationStatus, "pending");
  assert.equal(candidate.updatedAt, "2026-12-10");
  assert.equal(result.report.summary.newlyDiscovered, 1);
  const publicDatabase = JSON.parse(fs.readFileSync(
    path.join(workspace.dataDir, "jan-sewa-notices.json"),
    "utf8"
  ));
  const pendingArtifact = JSON.parse(fs.readFileSync(
    path.join(workspace.outputDir, "jan-sewa-pending.json"),
    "utf8"
  ));
  assert.equal(publicDatabase.notices.length, 0);
  assert.equal(pendingArtifact.pending.length, 1);
});

test("an unavailable source is reported without losing existing pending records", async t => {
  const existing = {
    ...publishedFixture,
    status: "pending",
    verificationStatus: "pending",
    verifiedAt: null
  };
  const workspace = createWorkspace(t, { pending: [existing], enableNta: true });
  const result = await runMonitoring({
    ...workspace,
    fetchImpl: async () => { throw new Error("ECONNRESET"); },
    now: fixedNow
  });

  assert.equal(result.pending.length, 1);
  assert.equal(result.pending[0].id, existing.id);
  assert.equal(result.report.sources.find(source => source.sourceId === "nta").monitoringStatus, "error");
  assert.match(result.report.sources.find(source => source.sourceId === "nta").errors[0], /ECONNRESET/);
});

test("non-official or malformed notice URLs are rejected and reported", async t => {
  const workspace = createWorkspace(t, { enableNta: true });
  const result = await runMonitoring({
    ...workspace,
    fetchImpl: mockFetch(archiveResponse({ href: "https://example.invalid/notice.pdf" })),
    now: fixedNow
  });

  assert.equal(result.pending.length, 0);
  assert.equal(result.report.sources.find(source => source.sourceId === "nta").monitoringStatus, "error");
  assert.match(result.report.sources.find(source => source.sourceId === "nta").errors[0], /unsupported notice URL/i);
});

test("notice URLs already in the pending queue are counted as duplicates", async t => {
  const pendingNotice = {
    ...publishedFixture,
    notificationUrl: "https://nta.ac.in/Download/Notice/example.pdf",
    status: "pending",
    verificationStatus: "pending",
    verifiedAt: null
  };
  const workspace = createWorkspace(t, { pending: [pendingNotice], enableNta: true });
  const result = await runMonitoring({
    ...workspace,
    fetchImpl: mockFetch(archiveResponse()),
    now: fixedNow
  });

  assert.equal(result.pending.length, 1);
  assert.equal(result.report.summary.duplicates, 1);
  assert.equal(result.report.summary.newlyDiscovered, 0);
});

test("unsupported archive formats fail safely instead of producing notices", async t => {
  const workspace = createWorkspace(t, { enableNta: true });
  const result = await runMonitoring({
    ...workspace,
    fetchImpl: mockFetch({
      ...archiveResponse(),
      text: async () => "<html><body>Maintenance page</body></html>"
    }),
    now: fixedNow
  });

  assert.equal(result.pending.length, 0);
  assert.equal(result.report.sources.find(source => source.sourceId === "nta").monitoringStatus, "error");
  assert.match(result.report.sources.find(source => source.sourceId === "nta").errors[0], /unsupported NTA archive format/i);
});

test("uncertain categories are not added as notification records", async t => {
  const workspace = createWorkspace(t, { enableNta: true });
  const result = await runMonitoring({
    ...workspace,
    fetchImpl: mockFetch(archiveResponse({ title: "Regarding the examination date for a test" })),
    now: fixedNow
  });

  assert.equal(result.pending.length, 0);
  assert.equal(result.report.summary.unsupportedNotices, 1);
});

test("approved public records remain byte-for-byte unchanged and pending output stays in the artifact directory", async t => {
  const workspace = createWorkspace(t, { published: [publishedFixture], enableNta: true });
  const publicFile = path.join(workspace.dataDir, "jan-sewa-notices.json");
  const publicBefore = fs.readFileSync(publicFile, "utf8");
  const result = await runMonitoring({
    ...workspace,
    fetchImpl: mockFetch(archiveResponse()),
    now: fixedNow
  });
  const publicAfter = fs.readFileSync(publicFile, "utf8");

  assert.equal(publicAfter, publicBefore);
  assert.equal(fs.existsSync(path.join(workspace.outputDir, "jan-sewa-pending.json")), true);
  assert.equal(fs.existsSync(path.join(workspace.outputDir, "jan-sewa-monitoring-report.json")), true);
  assert.equal(result.pending.length, 1);
});

test("disabled sources are never fetched and are marked for manual review", async t => {
  const workspace = createWorkspace(t);
  const result = await runMonitoring({
    ...workspace,
    fetchImpl: async () => { throw new Error("Disabled source was fetched."); },
    now: fixedNow
  });
  const ntaReport = result.report.sources.find(source => source.sourceId === "nta");

  assert.equal(ntaReport.monitoringStatus, "manual-review-only");
  assert.equal(ntaReport.lastCheckedAt, null);
  assert.equal(result.report.summary.sourcesChecked, 0);
});
