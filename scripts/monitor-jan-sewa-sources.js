const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { readDatabase, validateDatabase } = require("./validate-jan-sewa-data");
const { SOURCE_ADAPTERS } = require("./jan-sewa-source-adapters");

const DEFAULT_DATA_DIR = path.join(__dirname, "..", "data");
const REPOSITORY_ROOT = path.resolve(__dirname, "..");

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

function insideDirectory(parent, candidate) {
  const relative = path.relative(parent, candidate);
  return relative === "" || (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative));
}

function resolveRealPath(directory) {
  let current = path.resolve(directory);
  const remainingSegments = [];

  while (true) {
    try {
      const realCurrent = fs.realpathSync(current);
      return path.resolve(realCurrent, ...remainingSegments.reverse());
    } catch (error) {
      if (error.code !== "ENOENT") {
        throw new Error(`Unable to resolve filesystem path: ${directory}`, { cause: error });
      }

      try {
        const stat = fs.lstatSync(current);
        if (stat.isSymbolicLink()) {
          throw new Error(`Unable to resolve symlink: ${current}`);
        }
      } catch (statError) {
        if (statError.code !== "ENOENT") {
          throw new Error(`Unable to resolve filesystem path: ${directory}`, { cause: statError });
        }
      }

      const parent = path.dirname(current);
      if (parent === current) {
        throw new Error(`Unable to resolve filesystem path: ${directory}`, { cause: error });
      }
      remainingSegments.push(path.basename(current));
      current = parent;
    }
  }
}

const REAL_REPOSITORY_ROOT = resolveRealPath(REPOSITORY_ROOT);

function ensureValidDatabase(database) {
  const errors = validateDatabase(database);
  if (errors.length) {
    throw new Error(`Jan Sewa data validation failed:\n${errors.map(error => `- ${error}`).join("\n")}`);
  }
}

async function runMonitoring({
  dataDir = DEFAULT_DATA_DIR,
  outputDir = path.join(os.tmpdir(), "jan-sewa-monitor"),
  fetchImpl = globalThis.fetch,
  now = () => new Date()
} = {}) {
  const resolvedOutputDir = path.resolve(outputDir);
  const resolvedRealOutputDir = resolveRealPath(resolvedOutputDir);
  if (insideDirectory(REPOSITORY_ROOT, resolvedOutputDir)
    || insideDirectory(REAL_REPOSITORY_ROOT, resolvedRealOutputDir)) {
    throw new Error("Monitor output must be outside the repository so pending records cannot be published with the site.");
  }

  const database = readDatabase(dataDir);
  ensureValidDatabase(database);

  const published = database.published.notices;
  const pending = [...database.pending.pending];
  const knownIds = new Set([...published, ...pending].map(record => record.id));
  const knownUrls = new Set(
    [...published, ...pending].map(record => normalizedUrl(record.notificationUrl)).filter(Boolean)
  );
  const discoveredAt = now().toISOString().slice(0, 10);
  const report = {
    schemaVersion: 1,
    generatedAt: now().toISOString(),
    summary: {
      sourcesChecked: 0,
      manualReviewRequired: 0,
      newlyDiscovered: 0,
      duplicates: 0,
      unsupportedNotices: 0,
      errors: 0
    },
    sources: []
  };

  for (const source of database.sources.sources) {
    const adapter = SOURCE_ADAPTERS[source.id];
    const sourceReport = {
      sourceId: source.id,
      sourceName: source.organizationName,
      lastCheckedAt: null,
      registryLastChecked: source.lastChecked,
      monitoringStatus: "manual-review-only",
      newlyDiscovered: 0,
      duplicates: 0,
      unsupportedNotices: 0,
      errors: [],
      manualCheckReason: source.notes || null
    };

    if (!source.enabled) {
      if (source.checkingMethod !== "manual-review-only") {
        sourceReport.monitoringStatus = "disabled";
      }
      report.summary.manualReviewRequired += 1;
      report.sources.push(sourceReport);
      continue;
    }

    if (!adapter || source.checkingMethod !== adapter.method) {
      sourceReport.monitoringStatus = "manual-review-only";
      sourceReport.manualCheckReason = "No enabled, approved adapter matches this source checking method.";
      report.summary.manualReviewRequired += 1;
      report.sources.push(sourceReport);
      continue;
    }

    sourceReport.lastCheckedAt = now().toISOString();
    report.summary.sourcesChecked += 1;
    try {
      const result = await adapter.run(source, { fetchImpl, discoveredAt });
      sourceReport.monitoringStatus = "checked";
      sourceReport.unsupportedNotices = result.unsupportedCount;
      report.summary.unsupportedNotices += result.unsupportedCount;

      for (const notice of result.notices) {
        const noticeUrl = normalizedUrl(notice.notificationUrl);
        if (!noticeUrl) {
          sourceReport.errors.push(`Rejected "${notice.title}": notice URL is invalid.`);
          continue;
        }
        if (knownIds.has(notice.id) || knownUrls.has(noticeUrl)) {
          sourceReport.duplicates += 1;
          report.summary.duplicates += 1;
          continue;
        }

        const candidateDatabase = {
          ...database,
          pending: {
            ...database.pending,
            pending: [...pending, notice]
          }
        };
        const candidateErrors = validateDatabase(candidateDatabase);
        if (candidateErrors.length) {
          sourceReport.errors.push(
            `Rejected "${notice.title}": ${candidateErrors.join(" ")}`
          );
          continue;
        }

        pending.push(notice);
        knownIds.add(notice.id);
        knownUrls.add(noticeUrl);
        sourceReport.newlyDiscovered += 1;
        report.summary.newlyDiscovered += 1;
      }
    } catch (error) {
      sourceReport.monitoringStatus = "error";
      sourceReport.errors.push(error.message);
    }

    report.summary.errors += sourceReport.errors.length;
    report.sources.push(sourceReport);
  }

  ensureValidDatabase({
    ...database,
    pending: { ...database.pending, pending }
  });

  fs.mkdirSync(resolvedOutputDir, { recursive: true });
  fs.writeFileSync(
    path.join(resolvedOutputDir, "jan-sewa-pending.json"),
    `${JSON.stringify({ schemaVersion: 1, pending }, null, 2)}\n`,
    "utf8"
  );
  fs.writeFileSync(
    path.join(resolvedOutputDir, "jan-sewa-monitoring-report.json"),
    `${JSON.stringify(report, null, 2)}\n`,
    "utf8"
  );

  return { pending, report, outputDir: resolvedOutputDir };
}

function outputDirectoryFromArgs(args) {
  const index = args.indexOf("--output-dir");
  if (index < 0) return path.join(os.tmpdir(), "jan-sewa-monitor");
  if (!args[index + 1] || args[index + 1].startsWith("--")) {
    throw new Error("--output-dir requires a path outside the repository.");
  }
  return args[index + 1];
}

async function main() {
  try {
    const { pending, report, outputDir } = await runMonitoring({
      outputDir: outputDirectoryFromArgs(process.argv.slice(2))
    });
    console.log(
      `Source monitoring complete: ${report.summary.sourcesChecked} checked, `
      + `${report.summary.manualReviewRequired} require manual review, `
      + `${report.summary.newlyDiscovered} pending discoveries, `
      + `${report.summary.duplicates} duplicates, ${report.summary.errors} errors.`
    );
    console.log(`Pending queue (${pending.length}) and report written to ${outputDir}.`);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

if (require.main === module) main();

module.exports = { normalizedUrl, runMonitoring };
