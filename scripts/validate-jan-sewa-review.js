const fs = require("node:fs");
const path = require("node:path");
const { isDeepStrictEqual } = require("node:util");
const { readDatabase, validateDatabase } = require("./validate-jan-sewa-data");

function validateReviewChanges(baseDatabase, currentDatabase) {
  const errors = validateDatabase(currentDatabase);
  if (errors.length) {
    return errors.map(error => `Current PR data: ${error}`);
  }
  if (!isDeepStrictEqual(baseDatabase.sources, currentDatabase.sources)) {
    errors.push("The official source registry must not be changed in a notification review PR.");
  }

  const currentPublished = new Map(
    currentDatabase.published.notices.map(notice => [notice.id, notice])
  );
  const currentPending = new Map(
    currentDatabase.pending.pending.map(notice => [notice.id, notice])
  );

  for (const approved of baseDatabase.published.notices) {
    const proposed = currentPublished.get(approved.id);
    if (!proposed) {
      errors.push(`Existing approved notice "${approved.id}" cannot be removed.`);
    } else if (!isDeepStrictEqual(approved, proposed)) {
      errors.push(`Existing approved notice "${approved.id}" cannot be modified in a review PR.`);
    }
  }

  for (const previous of baseDatabase.pending.pending) {
    const stillPending = currentPending.get(previous.id);
    const published = currentPublished.get(previous.id);
    const retained = stillPending || published;
    if (!retained || retained.notificationUrl !== previous.notificationUrl) {
      errors.push(`Existing pending notice "${previous.id}" must remain pending or be promoted with its original notice URL.`);
    }
  }

  return errors;
}

function readBaseDatabase(baseDir) {
  return readDatabase(path.join(baseDir, "data"));
}

function main() {
  try {
    const args = process.argv.slice(2);
    const baseIndex = args.indexOf("--base-dir");
    if (baseIndex < 0 || !args[baseIndex + 1]) {
      throw new Error("--base-dir requires a directory containing data/ and .github/data/.");
    }
    const baseDatabase = readBaseDatabase(args[baseIndex + 1]);
    const errors = validateReviewChanges(baseDatabase, readDatabase());
    if (errors.length) {
      console.error(`Jan Sewa review validation failed (${errors.length} error${errors.length === 1 ? "" : "s"}):`);
      errors.forEach(error => console.error(`- ${error}`));
      process.exitCode = 1;
      return;
    }
    console.log("Jan Sewa review changes are valid; existing approved notices are unchanged.");
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

if (require.main === module) main();

module.exports = { readBaseDatabase, validateReviewChanges };
