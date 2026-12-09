const fs = require("node:fs");
const path = require("node:path");

const CATEGORIES = new Set([
  "latest-jobs",
  "results",
  "admit-cards",
  "answer-keys",
  "admissions",
  "online-services"
]);

const DEFAULT_DATA_DIR = path.join(__dirname, "..", "data");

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

  return {
    published: read(path.join(dataDir, "jan-sewa-notices.json")),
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

function validateRecord(record, location, collection, sourcesById, recordIds, noticeUrls, errors) {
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
  if (record.lifecycleStatus !== "active" && record.lifecycleStatus !== "expired") {
    errors.push(`${location}.lifecycleStatus must be "active" or "expired".`);
  }
  if (collection === "published") {
    if (record.status !== "published") errors.push(`${location}.status must be "published" in the public database.`);
    if (record.verificationStatus !== "approved") {
      errors.push(`${location}.verificationStatus must be "approved" before publication.`);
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

function validateDatabase(database) {
  const errors = [];
  if (!isObject(database)) return ["database must be an object."];

  const sourcesById = validateSourceRegistry(database.sources, errors);
  const recordIds = new Set();
  const noticeUrls = new Set();
  const collections = [
    { key: "published", recordsKey: "notices", version: 2 },
    { key: "pending", recordsKey: "pending", version: 1 }
  ];

  collections.forEach(({ key, recordsKey, version }) => {
    const document = database[key];
    if (!isObject(document)) {
      errors.push(`${key} must be a JSON object.`);
      return;
    }
    if (document.schemaVersion !== version) errors.push(`${key}.schemaVersion must be ${version}.`);
    if (!Array.isArray(document[recordsKey])) {
      errors.push(`${key}.${recordsKey} must be an array.`);
      return;
    }
    if (key === "published" && document.lastReviewed !== null && !isDate(document.lastReviewed)) {
      errors.push("published.lastReviewed must be null or a valid YYYY-MM-DD date.");
    }
    document[recordsKey].forEach((record, index) => {
      validateRecord(record, `${key}.${recordsKey}[${index}]`, key, sourcesById, recordIds, noticeUrls, errors);
    });
  });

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

module.exports = { CATEGORIES, parseJsonText, readDatabase, validateDatabase };
