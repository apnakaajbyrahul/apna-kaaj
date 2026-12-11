# Rahul Jan Sewa notification data

## Files and publication boundary

- `jan-sewa-notices.json` is the only notice file loaded by the public homepage and detail pages. It contains approved records only.
- `jan-sewa-notice-history.json` is the public, append-only audit history for approved notices and their lifecycle changes. It is not a source of notices for the homepage.
- `.github/data/jan-sewa-pending.json` is the hidden editorial queue. It is outside the site output and the public website does not load it.
- `jan-sewa-sources.json` is the official-source registry. A `noticePageUrl` is recorded only where a relevant page was confirmed.

The homepage keeps its six visible labels and reads records using these exact category slugs:

| Homepage label | Data category |
| --- | --- |
| Latest Jobs | `latest-jobs` |
| Results | `results` |
| Admit Cards | `admit-cards` |
| Answer Keys | `answer-keys` |
| Admissions | `admissions` |
| Online Services | `online-services` |

Scholarship form assistance remains a Local Help Desk service, not a notification category.

## Record shape

The published database uses schema version 3. Every notice preserves the existing fields `id`, `category`, `title`, `summary`, `department`, `sourceId`, `sourceName`, `officialUrl`, `notificationUrl`, `applyUrl`, `publishedAt`, `startDate`, `lastDate`, `verificationStatus`, `verifiedAt`, `updatedAt`, `lifecycleStatus`, and `status`, and adds:

- `revision`: positive integer, starting at 1 for a newly approved notice and incremented once for each approved history event.
- `hasCorrections`: boolean; true after at least one approved content-correction event. This is separate from lifecycle state.

Use `null` for facts that do not apply or are not stated by the official source; never infer or fill them with guesses. Dates use `YYYY-MM-DD`. Public notices require `status: "published"` and `verificationStatus: "approved"`, a source-supported `publishedAt`, and a valid `verifiedAt`. `lifecycleStatus` is `active`, `expired`, or `withdrawn`. “Corrected” is a separate indicator, not a lifecycle state. An expired or withdrawn notice remains in the feed; it is not silently removed.

The history file uses schema version 1 and an `events` array. Each event records a unique `eventId`, `noticeId`, sequential `revision`, exactly one `action` (`approved`, `corrected`, `expired`, `withdrawn`, `reinstated`, or migration-only `baseline`), `effectiveAt`, a reason, official evidence URL where applicable, the GitHub pull request number, and full `before` and `after` notice snapshots. Approval and baseline events have `before: null`; other events include both snapshots. The published record must match the final snapshot in its history chain. History is append-only: changes or deletions of prior events are not allowed.

An expired or withdrawn notice cannot become active through a correction. Reactivation requires a separate, explicitly reviewed `reinstated` event with official evidence. When multiple actions affect one notice in a PR, record one event per action, in order, and increment the revision for each event.

During migration from published schema version 2, preserve every existing record and field, add `revision: 1` and `hasCorrections: false`, and append a `baseline` event containing the migrated snapshot. A baseline event documents the schema import only; it must have no effective review date and must not claim that a person newly reviewed or approved the notice. Do not invent missing history. The current published feed is empty, so this initial schema change has no notice records to migrate and correctly starts with an empty event array.

Schema v3 validation, review comparison, and isolated legacy-v2 migration support are implemented. The read-only pull request workflow runs both data validation and the authoritative lifecycle review validator. Frontend lifecycle display is still pending; lifecycle statuses and history are not yet represented in the public UI.

## Review and approval

1. Add a newly discovered record only to `.github/data/jan-sewa-pending.json`, with `status: "pending"` and `verificationStatus: "pending"`.
2. A person must open the official source and direct notice URL, confirm the official title and publication date, classify it, record only source-supported dates/details, and check for duplicate IDs and notice URLs.
3. After approval, set `verificationStatus` to `approved`, record `verifiedAt` and `updatedAt`, then move the record to `jan-sewa-notices.json` with `status: "published"`, `lifecycleStatus: "active"`, `revision: 1`, and `hasCorrections: false`. Append an `approved` event to the history with the published snapshot.
4. Run the data and review validators. Only the published file is fetched by the public pages; pending data is never merged into the public feed by automation.

The validators check data shape, allowed categories, IDs, dates, status combinations, source references, HTTP(S) URLs, duplicate direct notice URLs, lifecycle transitions, revision sequencing, snapshot consistency, and append-only history against the base branch. They do **not** make network requests or certify that a URL is official or reachable; that remains a human review step.

## Source registry status (checked 2026-12-09)

All entries currently have `enabled: false` and `checkingMethod: "manual-review-only"`. A conservative NTA archive adapter is implemented, but it is not approved to run until its automated-access policy is confirmed. No other source has a verified supported monitoring method.

| Source | Confirmed notice page | Inspection result |
| --- | --- | --- |
| UPSC | Not confirmed | The supplied host and `/whats-new` returned HTTP 403 to the inspection client. This does not establish that the site is generally unavailable. |
| SSC | Not confirmed | The homepage loaded and showed a Notice Board heading, but its View All link had no destination; the guessed notice-board route displayed a not-found page. |
| NTA | [Notice Board Archive](https://nta.ac.in/NoticeBoardArchive) | Server-rendered table contains notice titles and direct PDF links. `robots.txt`, `sitemap.xml`, and the tested terms URL returned 404; no RSS/API or explicit automated-access policy was found. Adapter remains disabled pending confirmation. |
| UPPSC | [Candidate Notifications](https://uppsc.up.nic.in/CandidatePages/Notifications.aspx) | Page loaded with official advertisement titles and application dates. |
| UPSSSC | Not confirmed | Homepage loaded; tested notice paths redirected to the homepage or returned an access/session page. |
| UP e-District | [Government Orders](https://edistrict.up.gov.in/edistrictup/GO.aspx) | Page listed service-related government orders. |
| UP Scholarship | [Official portal](https://scholarship.up.gov.in/) | Homepage loaded and displayed scholarship timetable/notice content; it is registered only as `online-services`, not as a category. |

These are source candidates for manual review. Keep them disabled until a compliant, tested adapter or an explicitly operated manual process is in place. Do not scrape a source unless its access rules permit it.

## Scheduled source monitoring

`.github/workflows/jan-sewa-source-monitor.yml` runs daily at 03:30 UTC and can also be started manually. It validates the existing data and tests, then runs only sources that are both enabled and configured with a matching adapter method. The NTA adapter performs one archive request per run with a 15-second timeout; overlapping workflow runs are serialized. It never writes to the approved notices file or main branch. If there are new valid candidates, it commits only the hidden pending queue to a separate automation branch and opens a review PR; it never merges or deploys.

The NTA adapter expects the official archive's `#tbl` table and accepts only HTTPS PDF links under `nta.ac.in/Download/Notice/`. It assigns a category only for unambiguous title terms (answer key, admit card, result, admission, or recruitment/vacancy); other rows are reported as unsupported. It does not infer a publication date, application URL, or dates. For pending records, `updatedAt` records the discovery date. The current pending schema requires `lifecycleStatus` to be `active` or `expired`; the adapter uses `active` only as a provisional pending value, not as a verified statement that an application or notice is currently active. A reviewer must confirm or correct it before approval. The source remains disabled because published access guidance for automated retrieval could not be confirmed. UPSC, SSC, UPPSC, UPSSSC, e-District, and UP Scholarship remain manual-review-only.

Each workflow run writes `jan-sewa-pending.json` and `jan-sewa-monitoring-report.json` to a 30-day workflow artifact. The Phase 3 review flow stages new pending records at `.github/data/jan-sewa-pending.json`, a dot-directory excluded by the current legacy Pages/Jekyll build. The generated PR description lists each candidate, source, direct notice URL, available dates, limitations, and the pre-PR validation result.

## Pull request approval

The PR is a proposal, not publication. Review the official source and direct notice link. Merging it without edits only preserves pending candidates; it does not publish them. To publish a verified candidate, edit the PR so it is removed from `.github/data/jan-sewa-pending.json` and added to `data/jan-sewa-notices.json` with `status: "published"`, `verificationStatus: "approved"`, a source-supported `publishedAt`, a `verifiedAt` review date, `lifecycleStatus: "active"`, `revision: 1`, and `hasCorrections: false`; append a matching `approved` event. Keep any unsupported candidate pending. The review validator rejects malformed/unapproved published records, changes to the source registry, deletion of existing pending records unless promoted with the original notice URL, and published-record changes without a matching append-only lifecycle event. Corrections, expiry, withdrawal, and reinstatement require an individual event, official evidence, and human approval. The pull request workflow runs both validators against the PR data and actual base commit; only a manually merged PR containing validated changes makes a notice available to the homepage.

`.github/workflows/jan-sewa-notice-review.yml` runs for every pull request targeting `main` and has only `contents: read` and `pull-requests: read`. It checks out with persisted credentials disabled, uses no secrets, and does not use `pull_request_target`. It supplies the pull request event file and the event's base SHA to the validators. The job fails on validation or test failure. Third-party actions are pinned to full commit SHAs.

The source-monitor workflow can only propose pending-queue additions; it validates the full data files before and after preparation, but it does not invoke the lifecycle review validator because it runs before a GitHub pull request number exists. GitHub suppresses `pull_request` workflows caused by `GITHUB_TOKEN`, so the generated PR does not receive this lifecycle check until a human edit or other PR event triggers it. Do not merge until the lifecycle review check passes. The workflow validates data; it does not provide human approval or enforce a merge policy.

### Required manual protection for `main`

GitHub API inspection on 2026-12-10 found `main` unprotected and no repository rulesets. No settings were changed. A repository administrator should configure branch protection or a ruleset for `main` with:

1. Require a pull request before merging.
2. Require at least one approval from an authorized reviewer. Designate the authorized reviewer(s) or team, and use a `CODEOWNERS` rule plus required code-owner review if approval must come from that designated team.
3. Require approval of the most recent reviewable push, and dismiss stale approvals when new commits are pushed.
4. Require the status check **`Validate Jan Sewa notice review / validate`**.
5. Require all pull request conversations to be resolved before merging.
6. Restrict who can push to `main`; do not allow direct pushes as a bypass around pull request review.
7. Block force pushes and branch deletion.
8. Apply the rules to administrators and avoid broad bypass lists. Grant only narrowly justified bypass access, or none.

These are repository settings, not workflow guarantees. If the current GitHub plan, permissions, or organization policy does not expose a required setting, do not treat the workflow as a substitute for that control and do not merge notice lifecycle changes until an administrator establishes an equivalent enforceable review process. Whether plan restrictions apply could not be determined from the current branch/ruleset configuration.

All seven registered sources remain disabled and manual-review-only. The source-monitor workflow's existing schedule does not poll a source while its registry entry is disabled; the monitor skips those entries before invoking an adapter. No source was enabled. The source-monitor job retains its pre-existing `GITHUB_TOKEN` permissions `contents: write` (to push the automation branch) and `pull-requests: write` (to open a PR containing only the hidden pending queue). These permissions are not granted to the review workflow and do not publish notices. The repository must allow GitHub Actions to create pull requests. No personal access token is required. If a generated review PR is already open, later runs do not update it, to avoid overwriting manual review edits; new candidates remain in that run's artifact until the PR is closed and another run can propose them. The workflow never invokes a merge command.

To activate an adapter after confirming access is permitted, set that source's `enabled` field to `true` and its `checkingMethod` to the adapter's documented method. Do not enable a source with no adapter or an unconfirmed access policy.
