const fs = require("node:fs");
const path = require("node:path");
const { isDeepStrictEqual } = require("node:util");
const { readDatabase, validateDatabase } = require("./validate-jan-sewa-data");

const REPOSITORY_ROOT = path.resolve(__dirname, "..");
const CATEGORY_LABELS = {
  "latest-jobs": "Latest Jobs",
  results: "Results",
  "admit-cards": "Admit Cards",
  "answer-keys": "Answer Keys",
  admissions: "Admissions",
  "online-services": "Online Services"
};
const MAX_PR_BODY_LENGTH = 60000;

function normalizedUrl(value) {
  try {
    const url = new URL(value);
    if (!["http:", "https:"].includes(url.protocol)) return null;
    url.hash = "";
    return url.href;
  } catch {
    return null;
  }
}

function markdownText(value) {
  return String(value ?? "Not provided by source")
    .replace(/[\r\n]+/g, " ")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/([\\`*_{}\[\]()#+.!|>])/g, "\\$1")
    .replace(/@/g, "&#64;");
}

function dateValue(value) {
  return value || "Not provided by source";
}

function generatePullRequestBody(notices) {
  const sections = notices.map((notice, index) => {
    const sourceUrl = new URL(notice.officialUrl).href;
    const noticeUrl = new URL(notice.notificationUrl).href;
    const dateFields = [
      ["Publication date", notice.publishedAt],
      ["Application start", notice.startDate],
      ["Last date", notice.lastDate]
    ];
    if (notice.examDate) dateFields.push(["Exam date", notice.examDate]);
    const unavailableDates = dateFields.filter(([, value]) => !value).map(([label]) => label);
    const details = [
      `- **Category:** ${markdownText(CATEGORY_LABELS[notice.category] || notice.category)}`,
      `- **Department / organization:** ${markdownText(notice.department || notice.sourceName)}`,
      `- **Official source:** [${markdownText(notice.sourceName)}](<${sourceUrl}>)`,
      `- **Direct official notice:** [Open notice](<${noticeUrl}>)`,
      ...dateFields.map(([label, value]) => `- **${label}:** ${markdownText(dateValue(value))}`),
      `- **Workflow state:** \`${notice.status}\` / \`${notice.verificationStatus}\``,
      `- **Verification limitations:** Candidate extracted from the source archive. ${unavailableDates.length ? `${unavailableDates.join(", ")} not provided by the source. ` : ""}Confirm the direct notice and all facts manually. Any pending lifecycle status is provisional.`
    ];
    if (notice.applyUrl) details.splice(4, 0, `- **Application URL:** [Open application](<${new URL(notice.applyUrl).href}>)`);
    return [`### ${index + 1}. ${markdownText(notice.title)}`, ...details].join("\n");
  });

  const body = [
    "## Manual review required",
    "",
    `This PR proposes **${notices.length}** discovered notification(s). They are stored only in the hidden pending queue and are not public.`,
    "",
    ...sections.flatMap(section => [section, ""]),
    "## Validation result",
    "",
    "**PASS** — JSON structure, required fields, allowed categories, source-registry matches, workflow states, and duplicate IDs/URLs passed local validation before this PR was prepared.",
    "",
    "Automated validation does not establish that the facts are true or that a notice link remains reachable. The official source and direct notice must be checked by a person.",
    "",
    "## Review and publication",
    "",
    "To publish a notice, verify it on the official source, then edit this PR: move the verified record to `data/jan-sewa-notices.json`, set `status` to `published`, set `verificationStatus` to `approved`, enter only source-supported dates, set `verifiedAt`, and remove that record from `.github/data/jan-sewa-pending.json`. Keep existing approved records unchanged.",
    "",
    "Merging this PR without edits only preserves pending candidates; it does not publish them. To publish verified notices, make the promotion edits above before merging.",
    "",
    "The PR validator will reject invalid or unapproved public records and changes to existing approved records. Merge manually only after reviewing the diff and passing checks. This workflow never merges PRs. If a candidate cannot be verified, do not promote it."
  ].join("\n");

  if (body.length > MAX_PR_BODY_LENGTH) {
    throw new Error(`Generated PR description is too long (${body.length} characters).`);
  }
  return body;
}

function writeGitHubOutput(name, value) {
  if (process.env.GITHUB_OUTPUT) {
    fs.appendFileSync(process.env.GITHUB_OUTPUT, `${name}=${value}\n`, "utf8");
  }
}

function prepareReviewPullRequest({
  dataDir = path.join(REPOSITORY_ROOT, "data"),
  monitorDir,
  outputDir,
  repositoryRoot = REPOSITORY_ROOT
}) {
  if (!monitorDir || !outputDir) {
    throw new Error("Monitor and output directories are required.");
  }
  const database = readDatabase(dataDir);
  const queuePath = path.join(monitorDir, "jan-sewa-pending.json");
  let monitoredQueue;
  try {
    monitoredQueue = JSON.parse(fs.readFileSync(queuePath, "utf8"));
  } catch (error) {
    throw new Error(`Could not read monitored pending queue ${queuePath}: ${error.message}`);
  }

  const candidateDatabase = {
    ...database,
    pending: monitoredQueue
  };
  const validationErrors = validateDatabase(candidateDatabase);
  if (validationErrors.length) {
    throw new Error(`Discovered queue failed validation:\n${validationErrors.map(error => `- ${error}`).join("\n")}`);
  }

  const currentPendingById = new Map(database.pending.pending.map(notice => [notice.id, notice]));
  const monitoredPendingById = new Map(monitoredQueue.pending.map(notice => [notice.id, notice]));
  for (const existing of database.pending.pending) {
    const retained = monitoredPendingById.get(existing.id);
    if (!retained || !isDeepStrictEqual(retained, existing)) {
      throw new Error(`Existing pending notice "${existing.id}" was changed or removed by monitoring.`);
    }
  }

  const knownIds = new Set([
    ...database.published.notices.map(notice => notice.id),
    ...database.pending.pending.map(notice => notice.id)
  ]);
  const knownUrls = new Set(
    [...database.published.notices, ...database.pending.pending]
      .map(notice => normalizedUrl(notice.notificationUrl))
      .filter(Boolean)
  );
  const discoveries = monitoredQueue.pending.filter(notice => {
    if (currentPendingById.has(notice.id)) return false;
    const url = normalizedUrl(notice.notificationUrl);
    return !knownIds.has(notice.id) && !knownUrls.has(url);
  });

  const result = {
    status: discoveries.length ? "prepared" : "no_changes",
    hasChanges: discoveries.length > 0,
    discoveryCount: discoveries.length,
    discoveryIds: discoveries.map(notice => notice.id)
  };
  fs.mkdirSync(outputDir, { recursive: true });

  if (!discoveries.length) {
    fs.writeFileSync(
      path.join(outputDir, "jan-sewa-review-pr-preparation.json"),
      `${JSON.stringify(result, null, 2)}\n`,
      "utf8"
    );
    writeGitHubOutput("has_changes", "false");
    return result;
  }

  const pendingFile = path.join(repositoryRoot, ".github", "data", "jan-sewa-pending.json");
  fs.mkdirSync(path.dirname(pendingFile), { recursive: true });
  fs.writeFileSync(pendingFile, `${JSON.stringify(monitoredQueue, null, 2)}\n`, "utf8");
  fs.writeFileSync(
    path.join(outputDir, "jan-sewa-review-pr-body.md"),
    `${generatePullRequestBody(discoveries)}\n`,
    "utf8"
  );
  fs.writeFileSync(
    path.join(outputDir, "jan-sewa-review-pr-preparation.json"),
    `${JSON.stringify(result, null, 2)}\n`,
    "utf8"
  );
  writeGitHubOutput("has_changes", "true");
  return result;
}

function readOption(args, name) {
  const index = args.indexOf(name);
  if (index < 0 || !args[index + 1] || args[index + 1].startsWith("--")) {
    throw new Error(`${name} requires a path.`);
  }
  return args[index + 1];
}

function main() {
  try {
    const args = process.argv.slice(2);
    const result = prepareReviewPullRequest({
      monitorDir: readOption(args, "--monitor-dir"),
      outputDir: readOption(args, "--output-dir")
    });
    console.log(
      result.hasChanges
        ? `Prepared review PR with ${result.discoveryCount} new pending notice(s).`
        : "No new discoveries; no review PR will be created."
    );
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

if (require.main === module) main();

module.exports = { generatePullRequestBody, prepareReviewPullRequest };
