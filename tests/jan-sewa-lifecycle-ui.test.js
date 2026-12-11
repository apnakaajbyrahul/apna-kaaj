const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const test = require("node:test");

const portalScript = fs.readFileSync(
  path.join(__dirname, "..", "js", "jan-sewa-portal.js"),
  "utf8"
);
const detailScript = fs.readFileSync(
  path.join(__dirname, "..", "js", "notice-detail.js"),
  "utf8"
);

function baseNotice(overrides = {}) {
  return {
    id: "test-notice",
    category: "latest-jobs",
    title: "Test notice",
    summary: "Test summary",
    department: "Test department",
    postName: "Test post",
    qualification: "Graduate",
    vacancies: "10",
    officialUrl: "https://example.gov.in/",
    notificationUrl: "https://example.gov.in/notice.pdf",
    applyUrl: "https://example.gov.in/apply",
    publishedAt: "2026-12-01",
    startDate: "2026-12-01",
    lastDate: "2027-01-01",
    verifiedAt: "2026-12-02",
    updatedAt: "2026-12-02",
    status: "published",
    verificationStatus: "approved",
    lifecycleStatus: "active",
    revision: 1,
    hasCorrections: false,
    ...overrides
  };
}

function portalSections(categories) {
  return categories.map(category => {
    const list = { innerHTML: "" };
    const button = {
      dataset: { expanded: "false" },
      listeners: {},
      addEventListener(type, listener) {
        this.listeners[type] = listener;
      },
      setAttribute() {},
      innerHTML: ""
    };
    const feedback = { textContent: "" };
    return {
      dataset: { jkCategory: category },
      list,
      button,
      querySelector(selector) {
        return {
          ".jk-board-list": list,
          ".jk-view-more": button,
          ".jk-board-feedback": feedback
        }[selector];
      }
    };
  });
}

async function runPortal(notices) {
  const categories = [
    "Latest Jobs", "Results", "Admit Cards", "Answer Keys", "Admissions", "Online Services"
  ];
  const sections = portalSections(categories);
  const fetchCalls = [];
  const document = {
    readyState: "complete",
    querySelectorAll: () => sections
  };
  vm.runInNewContext(portalScript, {
    document,
    fetch: async url => {
      fetchCalls.push(url);
      return { ok: true, json: async () => ({ notices }) };
    },
    console: { error() {} },
    URL,
    Map,
    Date
  });
  await new Promise(resolve => setImmediate(resolve));
  return { sections, fetchCalls };
}

async function runDetail({
  notice,
  notices = notice ? [notice] : [],
  history = [],
  historyError = false,
  search = "?id=test-notice"
} = {}) {
  const element = { innerHTML: "" };
  const fetchCalls = [];
  const document = {
    querySelector(selector) {
      return selector === "#jk-detail" ? element : null;
    }
  };
  const context = {
    document,
    location: { search },
    fetch: async url => {
      fetchCalls.push(url);
      if (url.includes("jan-sewa-notices.json")) {
        return { ok: true, json: async () => ({ notices }) };
      }
      if (historyError) throw new Error("History request failed");
      return { ok: true, json: async () => ({ schemaVersion: 1, events: history }) };
    },
    console: { error() {} },
    URL,
    URLSearchParams,
    Date
  };
  vm.runInNewContext(detailScript, context);
  await new Promise(resolve => setImmediate(resolve));
  return { element, fetchCalls };
}

test("portal cards display lifecycle statuses and corrected indicator", async () => {
  const notices = [
    baseNotice({ id: "active", title: "Active notice", category: "latest-jobs" }),
    baseNotice({ id: "expired", title: "Expired notice", category: "results", lifecycleStatus: "expired" }),
    baseNotice({ id: "withdrawn", title: "Withdrawn notice", category: "admit-cards", lifecycleStatus: "withdrawn" }),
    baseNotice({ id: "corrected", title: "Corrected notice", category: "answer-keys", hasCorrections: true }),
    baseNotice({ id: "reinstated", title: "Reinstated notice", category: "admissions", lifecycleStatus: "active" })
  ];
  const { sections, fetchCalls } = await runPortal(notices);

  assert.match(sections[0].list.innerHTML, /jk-lifecycle-active[^>]*>Active/);
  assert.match(sections[1].list.innerHTML, /jk-lifecycle-expired[^>]*>Expired/);
  assert.match(sections[2].list.innerHTML, /jk-lifecycle-withdrawn[^>]*>Withdrawn/);
  assert.match(sections[3].list.innerHTML, /jk-lifecycle-corrected[^>]*>Corrected/);
  assert.match(sections[4].list.innerHTML, /jk-lifecycle-active[^>]*>Active/);
  assert.doesNotMatch(sections[4].list.innerHTML, />Reinstated</);
  assert.deepEqual(fetchCalls, ["../data/jan-sewa-notices.json"]);
});

test("portal preserves six categories, visibility filtering, and View More", async () => {
  const categories = [
    ["Latest Jobs", "latest-jobs"],
    ["Results", "results"],
    ["Admit Cards", "admit-cards"],
    ["Answer Keys", "answer-keys"],
    ["Admissions", "admissions"],
    ["Online Services", "online-services"]
  ];
  const notices = categories.map(([category, slug], index) => (
    baseNotice({ id: `category-${index}`, title: `${category} notice`, category: slug })
  ));
  notices.push(
    baseNotice({ id: "pending", title: "Pending notice", status: "pending", verificationStatus: "pending" }),
    baseNotice({ id: "unapproved", title: "Unapproved notice", verificationStatus: "pending" })
  );
  for (let index = 0; index < 6; index += 1) {
    notices.push(baseNotice({
      id: `extra-${index}`,
      title: `Extra job ${index}`,
      category: "latest-jobs",
      publishedAt: `2026-11-${String(index + 1).padStart(2, "0")}`
    }));
  }

  const { sections } = await runPortal(notices);
  categories.forEach(([category], index) => {
    assert.match(sections[index].list.innerHTML, new RegExp(`${category} notice`));
  });
  const allHtml = sections.map(section => section.list.innerHTML).join(" ");
  assert.doesNotMatch(allHtml, /Pending notice|Unapproved notice/);
  assert.equal((sections[0].list.innerHTML.match(/Extra job/g) || []).length, 4);
  sections[0].button.listeners.click();
  assert.equal((sections[0].list.innerHTML.match(/Extra job/g) || []).length, 6);
  assert.match(sections[0].list.innerHTML, /Extra job 5/);
});

test("detail page applies lifecycle-safe Apply button rules", async () => {
  const active = await runDetail({ notice: baseNotice() });
  assert.match(active.element.innerHTML, />Apply online/);

  const expired = await runDetail({ notice: baseNotice({ lifecycleStatus: "expired" }) });
  assert.doesNotMatch(expired.element.innerHTML, />Apply online/);

  const withdrawn = await runDetail({ notice: baseNotice({ lifecycleStatus: "withdrawn" }) });
  assert.doesNotMatch(withdrawn.element.innerHTML, />Apply online/);

  const invalidApply = await runDetail({ notice: baseNotice({ applyUrl: "javascript:alert(1)" }) });
  assert.doesNotMatch(invalidApply.element.innerHTML, />Apply online/);

  const pastDate = await runDetail({ notice: baseNotice({ lastDate: "2020-01-01" }) });
  assert.match(pastDate.element.innerHTML, />Apply online/);
});

test("detail history is ordered by revision and exposes correction and reinstatement", async () => {
  const notice = baseNotice({ revision: 4, lifecycleStatus: "active", hasCorrections: true });
  const history = [
    { noticeId: notice.id, revision: 4, action: "reinstated", effectiveAt: "2026-12-10", reason: "Reinstated after review", evidenceUrl: "https://example.gov.in/reinstate.pdf" },
    { noticeId: notice.id, revision: 2, action: "expired", effectiveAt: "2026-12-07", reason: "Expiry review", evidenceUrl: "https://example.gov.in/expiry.pdf" },
    { noticeId: notice.id, revision: 3, action: "corrected", effectiveAt: null, reason: "Corrected eligibility", evidenceUrl: "https://example.gov.in/corrected.pdf" }
  ];
  const { element } = await runDetail({ notice, history });

  assert.match(element.innerHTML, /jk-lifecycle-active[^>]*>Active/);
  assert.match(element.innerHTML, /Revision 4/);
  assert.match(element.innerHTML, /Corrected eligibility/);
  assert.match(element.innerHTML, /Date not recorded/);
  assert.ok(element.innerHTML.indexOf(">Marked expired</strong>") < element.innerHTML.indexOf(">Corrected</strong>"));
  assert.ok(element.innerHTML.indexOf(">Corrected</strong>") < element.innerHTML.indexOf(">Reinstated</strong>"));
});

test("detail history shows withdrawal reason and validates evidence URLs", async () => {
  const notice = baseNotice({ lifecycleStatus: "withdrawn", revision: 2 });
  const valid = await runDetail({
    notice,
    history: [{
      noticeId: notice.id,
      revision: 2,
      action: "withdrawn",
      effectiveAt: "2026-12-10",
      reason: "Official withdrawal reason",
      evidenceUrl: "https://example.gov.in/withdrawal.pdf"
    }]
  });
  assert.match(valid.element.innerHTML, /Official withdrawal reason/);
  assert.match(valid.element.innerHTML, /href="https:\/\/example\.gov\.in\/withdrawal\.pdf"/);
  assert.match(valid.element.innerHTML, /rel="noopener noreferrer"/);

  const invalid = await runDetail({
    notice,
    history: [{
      noticeId: notice.id,
      revision: 2,
      action: "withdrawn",
      effectiveAt: "2026-12-10",
      reason: "Invalid evidence reason",
      evidenceUrl: "javascript:alert(1)"
    }]
  });
  assert.match(invalid.element.innerHTML, /Invalid evidence reason/);
  assert.doesNotMatch(invalid.element.innerHTML, /href="javascript:/i);
  assert.doesNotMatch(invalid.element.innerHTML, /<a[^>]*>Evidence/);
});

test("detail renders without history and rejects inaccessible notices", async () => {
  const notice = baseNotice();
  const unavailable = await runDetail({ notice, historyError: true });
  assert.match(unavailable.element.innerHTML, />Apply online/);
  assert.match(unavailable.element.innerHTML, /Revision history is temporarily unavailable/);

  const unapproved = await runDetail({
    notice: baseNotice({ verificationStatus: "pending" })
  });
  assert.match(unapproved.element.innerHTML, /Notification not available/);

  const unpublished = await runDetail({
    notice: baseNotice({ status: "pending" })
  });
  assert.match(unpublished.element.innerHTML, /Notification not available/);
});

test("detail escapes dynamic notice and history content", async () => {
  const notice = baseNotice({
    title: '<img src=x onerror="alert(1)">',
    summary: '<script>alert("summary")</script>'
  });
  const { element } = await runDetail({
    notice,
    history: [{
      noticeId: notice.id,
      revision: 1,
      action: "approved",
      effectiveAt: "2026-12-02",
      reason: '<script>alert("reason")</script>',
      evidenceUrl: "https://example.gov.in/evidence.pdf"
    }]
  });

  assert.doesNotMatch(element.innerHTML, /<script|<img/);
  assert.match(element.innerHTML, /&lt;img src=x onerror=&quot;alert\(1\)&quot;&gt;/);
  assert.match(element.innerHTML, /&lt;script&gt;alert\(&quot;reason&quot;\)&lt;\/script&gt;/);
});
