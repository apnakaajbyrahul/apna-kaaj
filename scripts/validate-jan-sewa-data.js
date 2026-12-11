const fs = require("node:fs");
const path = require("node:path");
const { isDeepStrictEqual } = require("node:util");

const CATEGORIES = new Set([
  "latest-jobs",
  "results",
  "admit-cards",
  "answer-keys",
  "admissions",
  "online-services"
]);

const DEFAULT_DATA_DIR = path.join(__dirname, "..", "data");
const BASELINE_REASON = "Baseline migration from schema v2; no new human review is asserted.";
const HISTORY_ACTIONS = new Set([
  "approved",
  "corrected",
  "expired",
  "withdrawn",
  "reinstated",
  "baseline"
]);

function parseJsonText(text, label) {
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new Error(`Invalid JSON in ${label}: ${error.message}`);
  }
}

function readDatabase(dataDir = DEFAULT_DATA_DIR) {
  const read = file => {
    try {
      return parseJsonText(fs.readFileSync(file, "utf8"), file);
    } catch (error) {
      if (error.code === "ENOENT") {
        throw new Error(`Required data file is missing: ${file}`);
      }
      throw error;
    }
  };

  const published = read(path.join(dataDir, "jan-sewa-notices.json"));
  let history;
  try {
    history = read(path.join(dataDir, "jan-sewa-notice-history.json"));
  } catch (error) {
    if (published.schemaVersion !== 2 || !error.message.includes("Required data file is missing:")) {
      throw error;
    }
    history = { schemaVersion: 1, events: [] };
  }
  return {
    published,
    history,
    pending: read(path.join(path.resolve(dataDir, ".."), ".github", "data", "jan-sewa-pending.json")),
    sources: read(path.join(dataDir, "jan-sewa-sources.json"))
  };
}

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function normalizedUrl(value) {
  if (typeof value !== "string" || !value.trim()) return null;
  try {
    const url = new URL(value);
    if (!["http:", "https:"].includes(url.protocol)) return null;
    url.hash = "";
    return url.href;
  } catch {
    return null;
  }
}

function validateSourceRegistry(document, errors) {
  if (!isObject(document)) {
    errors.push("sources must be a JSON object.");
    return new Map();
  }
  if (document.schemaVersion !== 1) errors.push("sources.schemaVersion must be 1.");
  if (!Array.isArray(document.sources)) {
    errors.push("sources.sources must be an array.");
    return new Map();
  }

  const sourcesById = new Map();
  document.sources.forEach((source, index) => {
    const location = `sources.sources[${index}]`;
    if (!isObject(source)) {
      errors.push(`${location} must be an object.`);
      return;
    }

    for (const field of ["id", "organizationName", "officialUrl", "checkingMethod"]) {
      if (typeof source[field] !== "string" || !source[field].trim()) {
        errors.push(`${location}.${field} is required and must be a non-empty string.`);
      }
    }
    if (typeof source.id === "string" && source.id.trim()) {
      if (sourcesById.has(source.id)) errors.push(`${location}.id duplicates source ID "${source.id}".`);
      else sourcesById.set(source.id, source);
    }
    if (!normalizedUrl(source.officialUrl)) errors.push(`${location}.officialUrl must be an absolute HTTP(S) URL.`);
    if (source.noticePageUrl !== null && !normalizedUrl(source.noticePageUrl)) {
      errors.push(`${location}.noticePageUrl must be null or an absolute HTTP(S) URL.`);
    }
    if (!Array.isArray(source.applicableCategories) || source.applicableCategories.length === 0) {
      errors.push(`${location}.applicableCategories must contain at least one allowed category.`);
    } else {
      source.applicableCategories.forEach(category => {
        if (!CATEGORIES.has(category)) errors.push(`${location}.applicableCategories contains invalid category "${category}".`);
      });
    }
    if (source.lastChecked !== null && !isDate(source.lastChecked)) {
      errors.push(`${location}.lastChecked must be null or a valid YYYY-MM-DD date.`);
    }
    if (typeof source.enabled !== "boolean") errors.push(`${location}.enabled must be a boolean.`);
    if (source.notes !== undefined && typeof source.notes !== "string") {
      errors.push(`${location}.notes must be a string when provided.`);
    }
  });

  return sourcesById;
}

function validateRecord(
  record,
  location,
  collection,
  sourcesById,
  recordIds,
  noticeUrls,
  errors,
  publishedVersion = 2
) {
  if (!isObject(record)) {
    errors.push(`${location} must be an object.`);
    return;
  }

  const requiredFields = [
    "id", "category", "title", "summary", "department", "sourceId", "sourceName",
    "officialUrl", "notificationUrl", "applyUrl", "publishedAt", "startDate",
    "lastDate", "verificationStatus", "verifiedAt", "updatedAt",
    "lifecycleStatus", "status"
  ];
  if (collection === "published" && publishedVersion === 3) {
    requiredFields.push("revision", "hasCorrections");
  }
  requiredFields.forEach(field => {
    if (!Object.prototype.hasOwnProperty.call(record, field)) errors.push(`${location}.${field} is required.`);
  });

  if (typeof record.id !== "string" || !record.id.trim()) {
    errors.push(`${location}.id must be a non-empty string.`);
  } else if (recordIds.has(record.id)) {
    errors.push(`${location}.id duplicates notification ID "${record.id}".`);
  } else {
    recordIds.add(record.id);
  }

  if (!CATEGORIES.has(record.category)) {
    errors.push(`${location}.category must be one of: ${[...CATEGORIES].join(", ")}.`);
  }
  if (typeof record.title !== "string" || !record.title.trim()) {
    errors.push(`${location}.title must be a non-empty string.`);
  }
  for (const field of ["summary", "department"]) {
    if (record[field] !== null && typeof record[field] !== "string") {
      errors.push(`${location}.${field} must be a string or null.`);
    }
  }
  if (record.status !== "pending" && record.status !== "published") {
    errors.push(`${location}.status must be "pending" or "published".`);
  }
  if (!["pending", "approved"].includes(record.verificationStatus)) {
    errors.push(`${location}.verificationStatus must be "pending" or "approved".`);
  }
  const lifecycleStatuses = collection === "published" && publishedVersion === 3
    ? ["active", "expired", "withdrawn"]
    : ["active", "expired"];
  if (!lifecycleStatuses.includes(record.lifecycleStatus)) {
    errors.push(`${location}.lifecycleStatus must be one of: ${lifecycleStatuses.join(", ")}.`);
  }
  if (collection === "published") {
    if (record.status !== "published") errors.push(`${location}.status must be "published" in the public database.`);
    if (record.verificationStatus !== "approved") {
      errors.push(`${location}.verificationStatus must be "approved" before publication.`);
    }
    if (publishedVersion === 3) {
      if (!Number.isSafeInteger(record.revision) || record.revision < 1) {
        errors.push(`${location}.revision must be a positive integer.`);
      }
      if (typeof record.hasCorrections !== "boolean") {
        errors.push(`${location}.hasCorrections must be a boolean.`);
      }
    }
  } else if (record.status !== "pending") {
    errors.push(`${location}.status must be "pending" in the pending database.`);
  }

  for (const field of ["publishedAt", "startDate", "lastDate", "verifiedAt", "updatedAt"]) {
    if (record[field] !== null && !isDate(record[field])) {
      errors.push(`${location}.${field} must be null or a valid YYYY-MM-DD date.`);
    }
  }
  if (record.status === "published" && !isDate(record.publishedAt)) {
    errors.push(`${location}.publishedAt must be a verified date before publication.`);
  }
  if (record.verificationStatus === "approved" && !isDate(record.verifiedAt)) {
    errors.push(`${location}.verifiedAt must be a valid date for an approved notification.`);
  }
  if (record.verificationStatus === "pending" && record.verifiedAt !== null) {
    errors.push(`${location}.verifiedAt must be null while verification is pending.`);
  }
  if (!isDate(record.updatedAt)) errors.push(`${location}.updatedAt must be a valid YYYY-MM-DD date.`);

  for (const field of ["officialUrl", "notificationUrl"]) {
    if (!normalizedUrl(record[field])) errors.push(`${location}.${field} must be an absolute HTTP(S) URL.`);
  }
  if (record.applyUrl !== null && !normalizedUrl(record.applyUrl)) {
    errors.push(`${location}.applyUrl must be null or an absolute HTTP(S) URL.`);
  }

  const source = sourcesById.get(record.sourceId);
  if (!source) {
    errors.push(`${location}.sourceId "${record.sourceId}" is missing from the source registry.`);
  } else {
    if (record.sourceName !== source.organizationName) {
      errors.push(`${location}.sourceName must match source registry entry "${source.id}".`);
    }
    if (normalizedUrl(record.officialUrl) !== normalizedUrl(source.officialUrl)) {
      errors.push(`${location}.officialUrl must match source registry entry "${source.id}".`);
    }
    if (Array.isArray(source.applicableCategories) && !source.applicableCategories.includes(record.category)) {
      errors.push(`${location}.category "${record.category}" is not listed for source "${source.id}".`);
    }
  }

  const noticeUrl = normalizedUrl(record.notificationUrl);
  if (noticeUrl) {
    if (noticeUrls.has(noticeUrl)) errors.push(`${location}.notificationUrl duplicates another notification URL.`);
    else noticeUrls.add(noticeUrl);
  }
}

function migratedNoticeV2(record) {
  return { ...record, revision: 1, hasCorrections: false };
}

function migrateDatabaseV2(database, pullRequestNumber) {
  if (!isObject(database) || !isObject(database.published) || database.published.schemaVersion !== 2) {
    throw new Error("A published schema v2 database is required for baseline migration.");
  }
  if (!Array.isArray(database.published.notices)) {
    throw new Error("The legacy published database must contain a notices array.");
  }
  if (!Number.isSafeInteger(pullRequestNumber) || pullRequestNumber < 1) {
    throw new Error("A positive pull request number is required for baseline migration.");
  }
  if (database.history !== undefined) {
    if (!isObject(database.history)
      || database.history.schemaVersion !== 1
      || !Array.isArray(database.history.events)
      || database.history.events.length) {
      throw new Error("Cannot baseline-migrate schema v2 data with invalid or non-empty history.");
    }
  }
  const notices = database.published.notices.map(migratedNoticeV2);
  return {
    ...database,
    published: {
      ...database.published,
      schemaVersion: 3,
      notices
    },
    history: {
      schemaVersion: 1,
      events: notices.map(notice => ({
        eventId: `baseline:${notice.id}`,
        noticeId: notice.id,
        revision: 1,
        action: "baseline",
        effectiveAt: null,
        reason: BASELINE_REASON,
        evidenceUrl: null,
        pullRequestNumber,
        before: null,
        after: notice
      }))
    }
  };
}

function isNonEmptyString(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function sameExcept(before, after, allowedFields) {
  const omit = (record, fields) => Object.fromEntries(
    Object.entries(record).filter(([field]) => !fields.has(field))
  );
  return isDeepStrictEqual(omit(before, new Set(allowedFields)), omit(after, new Set(allowedFields)));
}

function evidenceUrlHasOfficialHost(evidenceUrl, officialUrl) {
  const evidence = normalizedUrl(evidenceUrl);
  const official = normalizedUrl(officialUrl);
  if (!evidence || !official) return false;
  const evidenceHost = new URL(evidence).hostname.toLowerCase().replace(/\.$/, "");
  const officialHost = new URL(official).hostname.toLowerCase().replace(/\.$/, "");
  return evidenceHost === officialHost
    || evidenceHost.endsWith(`.${officialHost}`);
}

function validateHistory(database, sourcesById, errors) {
  const history = database.history;
  const published = database.published;
  if (!isObject(history)) {
    errors.push("history must be a JSON object.");
    return;
  }
  if (history.schemaVersion !== 1) errors.push("history.schemaVersion must be 1.");
  if (!Array.isArray(history.events)) {
    errors.push("history.events must be an array.");
    return;
  }
  if (published.schemaVersion === 2) {
    if (history.events.length) errors.push("Schema v2 published data cannot contain lifecycle history events.");
    return;
  }

  const publishedById = new Map(published.notices.map(notice => [notice.id, notice]));
  const lastSnapshotById = new Map();
  const eventIds = new Set();
  const noticeRevisionPairs = new Set();
  const correctionById = new Map();
  const lastEffectiveAtById = new Map();
  history.events.forEach((event, index) => {
    const location = `history.events[${index}]`;
    if (!isObject(event)) {
      errors.push(`${location} must be an object.`);
      return;
    }

    const required = [
      "eventId", "noticeId", "revision", "action", "effectiveAt", "reason",
      "evidenceUrl", "pullRequestNumber", "before", "after"
    ];
    const allowed = new Set(required);
    Object.keys(event).forEach(field => {
      if (!allowed.has(field)) errors.push(`${location}.${field} is not a supported history event field.`);
    });
    required.forEach(field => {
      if (!Object.prototype.hasOwnProperty.call(event, field)) {
        errors.push(`${location}.${field} is required.`);
      }
    });

    if (!isNonEmptyString(event.eventId)) {
      errors.push(`${location}.eventId must be a non-empty string.`);
    } else if (eventIds.has(event.eventId)) {
      errors.push(`${location}.eventId duplicates event ID "${event.eventId}".`);
    } else {
      eventIds.add(event.eventId);
    }
    if (!isNonEmptyString(event.noticeId)) errors.push(`${location}.noticeId must be a non-empty string.`);
    if (!Number.isSafeInteger(event.revision) || event.revision < 1) {
      errors.push(`${location}.revision must be a positive integer.`);
    }
    if (isNonEmptyString(event.noticeId) && Number.isSafeInteger(event.revision) && event.revision >= 1) {
      const noticeRevisionPair = `${event.noticeId}\n${event.revision}`;
      if (noticeRevisionPairs.has(noticeRevisionPair)) {
        errors.push(`${location} duplicates notice/revision pair "${event.noticeId}@${event.revision}".`);
      } else {
        noticeRevisionPairs.add(noticeRevisionPair);
      }
    }
    if (!HISTORY_ACTIONS.has(event.action)) {
      errors.push(`${location}.action is not a supported single lifecycle action.`);
    }
    if (event.effectiveAt !== null && !isDate(event.effectiveAt)) {
      errors.push(`${location}.effectiveAt must be null or a valid YYYY-MM-DD date.`);
    }
    const priorEffectiveAt = lastEffectiveAtById.get(event.noticeId);
    if (priorEffectiveAt && isDate(event.effectiveAt) && event.effectiveAt < priorEffectiveAt) {
      errors.push(`${location}.effectiveAt cannot precede the previous event for this notice.`);
    }
    if (!isNonEmptyString(event.reason)) errors.push(`${location}.reason must be a non-empty string.`);
    if (event.evidenceUrl !== null && !normalizedUrl(event.evidenceUrl)) {
      errors.push(`${location}.evidenceUrl must be null or an absolute HTTP(S) URL.`);
    }
    if (!Number.isSafeInteger(event.pullRequestNumber) || event.pullRequestNumber < 1) {
      errors.push(`${location}.pullRequestNumber must be a positive integer.`);
    }

    if (!isObject(event.after)) {
      errors.push(`${location}.after must be a complete notice snapshot.`);
      return;
    }
    if (event.after.id !== event.noticeId) {
      errors.push(`${location}.after.id must match noticeId.`);
    }
    if (event.after.revision !== event.revision) {
      errors.push(`${location}.after.revision must match the event revision.`);
    }
    if (event.action !== "baseline" && event.after.updatedAt !== event.effectiveAt) {
      errors.push(`${location}.after.updatedAt must match the action effectiveAt.`);
    }
    validateRecord(
      event.after,
      `${location}.after`,
      "published",
      sourcesById,
      new Set(),
      new Set(),
      errors,
      3
    );
    if (event.before !== null) {
      if (!isObject(event.before)) {
        errors.push(`${location}.before must be null or a complete notice snapshot.`);
      } else {
        if (event.before.id !== event.noticeId) {
          errors.push(`${location}.before.id must match noticeId.`);
        }
        validateRecord(
          event.before,
          `${location}.before`,
          "published",
          sourcesById,
          new Set(),
          new Set(),
          errors,
          3
        );
      }
    }

    if (event.action === "approved" || event.action === "baseline") {
      if (event.before !== null) errors.push(`${location}.${event.action} events must have before: null.`);
      if (event.revision !== 1) errors.push(`${location}.${event.action} events must start at revision 1.`);
      if (lastSnapshotById.has(event.noticeId)) {
        errors.push(`${location} cannot restart an existing notice history.`);
      }
      if (event.action === "approved") {
        if (event.after.lifecycleStatus !== "active" || event.after.hasCorrections !== false) {
          errors.push(`${location} approved events must create an active, uncorrected notice.`);
        }
        if (!isDate(event.effectiveAt) || event.effectiveAt !== event.after.verifiedAt) {
          errors.push(`${location} approved event effectiveAt must match after.verifiedAt.`);
        }
        if (normalizedUrl(event.evidenceUrl) !== normalizedUrl(event.after.notificationUrl)) {
          errors.push(`${location} approved event evidenceUrl must match the direct notification URL.`);
        }
        correctionById.set(event.noticeId, false);
      } else {
        if (event.effectiveAt !== null
          || event.evidenceUrl !== null
          || event.reason !== BASELINE_REASON
          || event.after.hasCorrections !== false) {
          errors.push(`${location} baseline events must be migration-only and cannot claim a new review.`);
        }
        correctionById.set(event.noticeId, false);
      }
    } else {
      const previous = lastSnapshotById.get(event.noticeId);
      if (!previous) {
        errors.push(`${location} ${event.action} event has no prior approved or baseline snapshot.`);
      } else {
        if (!isDeepStrictEqual(event.before, previous)) {
          errors.push(`${location}.before does not match the previous history snapshot.`);
        }
        if (event.revision !== previous.revision + 1) {
          errors.push(`${location}.revision must immediately follow the previous revision.`);
        }
      }

      const before = event.before;
      if (isObject(before)) {
        const evidenceRequired = ["corrected", "expired", "withdrawn", "reinstated"];
        if (evidenceRequired.includes(event.action)
          && (!normalizedUrl(event.evidenceUrl) || !isDate(event.effectiveAt))) {
          errors.push(`${location} ${event.action} events require a valid effectiveAt and official evidenceUrl.`);
        }
        if (event.action === "corrected") {
          if (event.after.lifecycleStatus !== before.lifecycleStatus) {
            errors.push(`${location} corrections cannot change lifecycleStatus.`);
          }
          if (event.after.hasCorrections !== true) {
            errors.push(`${location} corrected snapshots must set hasCorrections to true.`);
          }
          if (event.after.verifiedAt === before.verifiedAt) {
            errors.push(`${location} corrections must record a new verification date.`);
          }
          if (!isDate(event.effectiveAt) || event.effectiveAt !== event.after.verifiedAt) {
            errors.push(`${location} correction effectiveAt must match after.verifiedAt.`);
          }
          if (before.sourceId !== event.after.sourceId
            || before.sourceName !== event.after.sourceName
            || before.officialUrl !== event.after.officialUrl) {
            errors.push(`${location} corrections cannot change source identity or officialUrl.`);
          }
          if (!evidenceUrlHasOfficialHost(event.evidenceUrl, before.officialUrl)) {
            errors.push(`${location} correction evidenceUrl must be an HTTP(S) URL on the notice source's official domain.`);
          }
          if (normalizedUrl(before.notificationUrl) !== normalizedUrl(event.after.notificationUrl)
            && normalizedUrl(event.evidenceUrl) !== normalizedUrl(event.after.notificationUrl)) {
            errors.push(`${location} changing notificationUrl requires evidenceUrl to equal the replacement direct notice URL from the official source.`);
          }
          if (normalizedUrl(before.applyUrl) !== normalizedUrl(event.after.applyUrl)
            && (!normalizedUrl(event.after.applyUrl)
              || normalizedUrl(event.evidenceUrl) !== normalizedUrl(event.after.applyUrl)
              || !evidenceUrlHasOfficialHost(event.evidenceUrl, before.officialUrl))) {
            errors.push(`${location} changing applyUrl requires evidenceUrl to identify the replacement application URL on the notice source's official domain.`);
          }
          if (sameExcept(before, event.after, [
            "revision", "hasCorrections", "updatedAt", "verifiedAt"
          ])) {
            errors.push(`${location} correction must change at least one notice content field.`);
          }
          correctionById.set(event.noticeId, true);
        } else {
          if (event.after.hasCorrections !== (correctionById.get(event.noticeId) === true)) {
            errors.push(`${location} lifecycle events must preserve the correction history flag.`);
          }
          if (!sameExcept(before, event.after, ["revision", "lifecycleStatus", "updatedAt"])) {
            errors.push(`${location} ${event.action} events cannot include content corrections.`);
          }
          if (before.lifecycleStatus === event.after.lifecycleStatus) {
            errors.push(`${location} ${event.action} event is a no-op lifecycle transition.`);
          }
          if (event.action === "expired"
            && !(before.lifecycleStatus === "active" && event.after.lifecycleStatus === "expired")) {
            errors.push(`${location} expired events must transition active to expired.`);
          }
          if (event.action === "withdrawn"
            && !(["active", "expired"].includes(before.lifecycleStatus)
              && event.after.lifecycleStatus === "withdrawn")) {
            errors.push(`${location} withdrawn events require an active or expired notice.`);
          }
          if (event.action === "reinstated"
            && !(["expired", "withdrawn"].includes(before.lifecycleStatus)
              && event.after.lifecycleStatus === "active")) {
            errors.push(`${location} reinstated events must transition expired or withdrawn to active.`);
          }
        }
      }
    }

    if (event.after.hasCorrections !== (correctionById.get(event.noticeId) === true)) {
      errors.push(`${location}.after.hasCorrections does not match its correction history.`);
    }
    lastSnapshotById.set(event.noticeId, event.after);
    lastEffectiveAtById.set(event.noticeId, event.effectiveAt);
  });

  for (const [noticeId, notice] of publishedById) {
    const finalSnapshot = lastSnapshotById.get(noticeId);
    if (!finalSnapshot) {
      errors.push(`Published notice "${noticeId}" has no history event.`);
    } else if (!isDeepStrictEqual(finalSnapshot, notice)) {
      errors.push(`Published notice "${noticeId}" does not match its final history snapshot.`);
    }
  }
  for (const noticeId of lastSnapshotById.keys()) {
    if (!publishedById.has(noticeId)) {
      errors.push(`History for notice "${noticeId}" has no retained published record.`);
    }
  }
}

function validateDatabase(database) {
  const errors = [];
  if (!isObject(database)) return ["database must be an object."];

  const sourcesById = validateSourceRegistry(database.sources, errors);
  const recordIds = new Set();
  const noticeUrls = new Set();
  const publishedVersion = database.published && database.published.schemaVersion;
  const collections = [
    { key: "published", recordsKey: "notices", supportedVersions: [2, 3] },
    { key: "pending", recordsKey: "pending", supportedVersions: [1] }
  ];

  collections.forEach(({ key, recordsKey, supportedVersions }) => {
    const document = database[key];
    if (!isObject(document)) {
      errors.push(`${key} must be a JSON object.`);
      return;
    }
    if (!supportedVersions.includes(document.schemaVersion)) {
      errors.push(`${key}.schemaVersion must be ${supportedVersions.join(" or ")}.`);
    }
    if (!Array.isArray(document[recordsKey])) {
      errors.push(`${key}.${recordsKey} must be an array.`);
      return;
    }
    if (key === "published" && document.lastReviewed !== null && !isDate(document.lastReviewed)) {
      errors.push("published.lastReviewed must be null or a valid YYYY-MM-DD date.");
    }
    document[recordsKey].forEach((record, index) => {
      validateRecord(
        record,
        `${key}.${recordsKey}[${index}]`,
        key,
        sourcesById,
        recordIds,
        noticeUrls,
        errors,
        key === "published" && publishedVersion === 3 ? 3 : 2
      );
    });
  });

  if (publishedVersion === 3) {
    validateHistory(database, sourcesById, errors);
  } else if (database.history !== undefined) {
    if (!isObject(database.history)) {
      errors.push("history must be a JSON object.");
    } else {
      if (database.history.schemaVersion !== 1) errors.push("history.schemaVersion must be 1.");
      if (!Array.isArray(database.history.events)) {
        errors.push("history.events must be an array.");
      } else if (database.history.events.length) {
        errors.push("Schema v2 published data cannot contain lifecycle history events.");
      }
    }
  }

  return errors;
}

function main() {
  let database;
  try {
    database = readDatabase();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
    return;
  }

  const errors = validateDatabase(database);
  if (errors.length) {
    console.error(`Jan Sewa data validation failed (${errors.length} error${errors.length === 1 ? "" : "s"}):`);
    errors.forEach(error => console.error(`- ${error}`));
    process.exitCode = 1;
    return;
  }

  console.log(
    `Jan Sewa data is valid: ${database.published.notices.length} published, `
    + `${database.pending.pending.length} pending, ${database.sources.sources.length} sources.`
  );
}

if (require.main === module) main();

module.exports = {
  BASELINE_REASON,
  CATEGORIES,
  HISTORY_ACTIONS,
  isDate,
  migrateDatabaseV2,
  migratedNoticeV2,
  normalizedUrl,
  parseJsonText,
  readDatabase,
  validateDatabase
};
