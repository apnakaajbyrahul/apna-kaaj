const fs = require("node:fs");
const path = require("node:path");
const { isDeepStrictEqual } = require("node:util");
const {
  BASELINE_REASON,
  migratedNoticeV2,
  readDatabase,
  validateDatabase
} = require("./validate-jan-sewa-data");

function baselineEventMatches(event, notice) {
  if (!event || !Number.isSafeInteger(event.pullRequestNumber) || event.pullRequestNumber < 1) {
    return false;
  }
  return isDeepStrictEqual(event, {
    eventId: `baseline:${notice.id}`,
    noticeId: notice.id,
    revision: 1,
    action: "baseline",
    effectiveAt: null,
    reason: BASELINE_REASON,
    evidenceUrl: null,
    pullRequestNumber: event.pullRequestNumber,
    before: null,
    after: migratedNoticeV2(notice)
  });
}

function approvalMatchesPending(event, pending) {
  if (!event || event.action !== "approved" || !pending) return false;
  const allowedFields = new Set([
    "publishedAt",
    "verifiedAt",
    "updatedAt",
    "lifecycleStatus",
    "verificationStatus",
    "status",
    "revision",
    "hasCorrections"
  ]);
  const comparable = record => Object.fromEntries(
    Object.entries(record).filter(([field]) => !allowedFields.has(field))
  );
  return isDeepStrictEqual(comparable(event.after), comparable(pending))
    && event.after.status === "published"
    && event.after.verificationStatus === "approved"
    && event.after.lifecycleStatus === "active"
    && event.after.hasCorrections === false
    && event.after.revision === 1
    && event.after.verifiedAt === event.effectiveAt;
}

function pullRequestNumberFromEnvironment(environment = process.env) {
  const eventPath = environment.GITHUB_EVENT_PATH;
  if (!eventPath) {
    throw new Error("GITHUB_EVENT_PATH is required to validate the pull request identity.");
  }
  let event;
  try {
    event = JSON.parse(fs.readFileSync(eventPath, "utf8"));
  } catch (error) {
    throw new Error(`GitHub event payload is missing or invalid JSON: ${error.message}`);
  }
  const number = event && event.pull_request && event.pull_request.number;
  if (!Number.isSafeInteger(number) || number < 1) {
    throw new Error("GitHub pull_request event number is missing or invalid.");
  }
  return number;
}

function validateReviewChanges(baseDatabase, currentDatabase, { pullRequestNumber } = {}) {
  if (!Number.isSafeInteger(pullRequestNumber) || pullRequestNumber < 1) {
    return ["A valid pull request number is required to validate review changes."];
  }
  const errors = validateDatabase(currentDatabase);
  if (errors.length) return errors.map(error => `Current PR data: ${error}`);
  const baseErrors = validateDatabase(baseDatabase);
  if (baseErrors.length) return baseErrors.map(error => `Base data: ${error}`);

  if (!isDeepStrictEqual(baseDatabase.sources, currentDatabase.sources)) {
    errors.push("The official source registry must not be changed in a notification review PR.");
  }

  const basePublishedVersion = baseDatabase.published.schemaVersion;
  const currentPublishedVersion = currentDatabase.published.schemaVersion;
  if (basePublishedVersion === 3 && currentPublishedVersion !== 3) {
    errors.push("Published schema version 3 cannot be downgraded.");
  }
  if (basePublishedVersion === 2 && currentPublishedVersion === 2) {
    if (!isDeepStrictEqual(baseDatabase.published, currentDatabase.published)) {
      errors.push("Legacy schema v2 published notices cannot be changed in a review PR.");
    }
    if (currentDatabase.history && currentDatabase.history.events.length) {
      errors.push("Legacy schema v2 data cannot contain lifecycle events.");
    }
    validatePendingChanges(baseDatabase, currentDatabase, errors);
    return errors;
  }

  const baseHistory = baseDatabase.history ? baseDatabase.history.events : [];
  const currentHistory = currentDatabase.history ? currentDatabase.history.events : [];
  let appendedEvents;
  if (basePublishedVersion === 2) {
    const legacyNotices = baseDatabase.published.notices;
    if (currentPublishedVersion !== 3) {
      errors.push("A legacy v2 feed must be migrated to schema v3 before lifecycle changes.");
      return errors;
    }
    if (currentHistory.length < legacyNotices.length
      || !legacyNotices.every((notice, index) => baselineEventMatches(currentHistory[index], notice))) {
      errors.push("Every legacy v2 published notice requires an unchanged migration-only baseline event.");
      return errors;
    }
    appendedEvents = currentHistory.slice(legacyNotices.length);
  } else {
    if (currentHistory.length < baseHistory.length
      || !baseHistory.every((event, index) => isDeepStrictEqual(event, currentHistory[index]))) {
      errors.push("Existing lifecycle history events cannot be modified, deleted, or reordered.");
      return errors;
    }
    appendedEvents = currentHistory.slice(baseHistory.length);
  }

  const appendedByNotice = new Map();
  const newEventsForPullRequest = basePublishedVersion === 2 ? currentHistory : appendedEvents;
  newEventsForPullRequest.forEach(event => {
    if (pullRequestNumber && event.pullRequestNumber !== pullRequestNumber) {
      errors.push(`History event "${event.eventId}" must reference pull request #${pullRequestNumber}.`);
    }
  });
  appendedEvents.forEach(event => {
    const events = appendedByNotice.get(event.noticeId) || [];
    events.push(event);
    appendedByNotice.set(event.noticeId, events);
  });
  if (new Set(newEventsForPullRequest.map(event => event.pullRequestNumber)).size > 1) {
    errors.push("All lifecycle events appended by one PR must reference the same pull request number.");
  }

  const basePublished = new Map(
    baseDatabase.published.notices.map(notice => [
      notice.id,
      basePublishedVersion === 2 ? migratedNoticeV2(notice) : notice
    ])
  );
  const currentPublished = new Map(
    currentDatabase.published.notices.map(notice => [notice.id, notice])
  );

  for (const [noticeId, approved] of basePublished) {
    const proposed = currentPublished.get(noticeId);
    if (!proposed) {
      errors.push(`Existing approved notice "${noticeId}" cannot be removed.`);
      continue;
    }
    const historyEvents = appendedByNotice.get(noticeId) || [];
    if (!historyEvents.length && !isDeepStrictEqual(approved, proposed)) {
      errors.push(`Existing approved notice "${noticeId}" cannot be modified without a lifecycle event.`);
    }
    if (historyEvents.length && !isDeepStrictEqual(historyEvents[0].before, approved)) {
      errors.push(`The first new event for notice "${noticeId}" must start from its base snapshot.`);
    }
  }

  for (const [noticeId, notice] of currentPublished) {
    if (basePublished.has(noticeId)) continue;
    const newEvents = appendedByNotice.get(noticeId) || [];
    const approval = newEvents[0];
    if (!approval || approval.action !== "approved"
      || !approvalMatchesPending(approval, baseDatabase.pending.pending.find(item => item.id === noticeId))) {
      errors.push(`New published notice "${noticeId}" must be approved from an unchanged base pending record.`);
    }
  }

  for (const [noticeId, events] of appendedByNotice) {
    if (!currentPublished.has(noticeId)) {
      errors.push(`New history events for notice "${noticeId}" require a retained published notice.`);
    }
    const existing = basePublished.get(noticeId);
    if (!existing && events[0] && events[0].action !== "approved") {
      errors.push(`New notice "${noticeId}" must begin with an approved event.`);
    }
  }

  validatePendingChanges(baseDatabase, currentDatabase, errors);
  return errors;
}

function validatePendingChanges(baseDatabase, currentDatabase, errors) {
  const currentPending = new Map(
    currentDatabase.pending.pending.map(notice => [notice.id, notice])
  );
  const currentPublished = new Map(
    currentDatabase.published.notices.map(notice => [notice.id, notice])
  );
  for (const previous of baseDatabase.pending.pending) {
    const stillPending = currentPending.get(previous.id);
    const published = currentPublished.get(previous.id);
    const retained = stillPending || published;
    if (!retained || retained.notificationUrl !== previous.notificationUrl) {
      errors.push(`Existing pending notice "${previous.id}" must remain pending or be promoted with its original notice URL.`);
    }
  }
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
    const errors = validateReviewChanges(baseDatabase, readDatabase(), {
      pullRequestNumber: pullRequestNumberFromEnvironment()
    });
    if (errors.length) {
      console.error(`Jan Sewa review validation failed (${errors.length} error${errors.length === 1 ? "" : "s"}):`);
      errors.forEach(error => console.error(`- ${error}`));
      process.exitCode = 1;
      return;
    }
    console.log("Jan Sewa review changes are valid; lifecycle history and notice IDs are consistent.");
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

if (require.main === module) main();

module.exports = {
  approvalMatchesPending,
  baselineEventMatches,
  pullRequestNumberFromEnvironment,
  readBaseDatabase,
  validateReviewChanges
};
