# Rahul Jan Sewa notification data

## Files and publication boundary

- `jan-sewa-notices.json` is the only notice file loaded by the public homepage and detail pages. It contains approved records only.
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

Every notice record has `id`, `category`, `title`, `summary`, `department`, `sourceId`, `sourceName`, `officialUrl`, `notificationUrl`, `applyUrl`, `publishedAt`, `startDate`, `lastDate`, `verificationStatus`, `verifiedAt`, `updatedAt`, `lifecycleStatus`, and `status`.

Use `null` for facts that do not apply or are not stated by the official source; never infer or fill them with guesses. Dates use `YYYY-MM-DD`. `status` is `pending` or `published`; verification is `pending` or `approved`; lifecycle is `active` or `expired`. The public database requires `status: "published"` and `verificationStatus: "approved"`; it also requires a source-supported publication date and verification date.

## Review and approval

1. Add a newly discovered record only to `.github/data/jan-sewa-pending.json`, with `status: "pending"` and `verificationStatus: "pending"`.
2. A person must open the official source and direct notice URL, confirm the official title and publication date, classify it, record only source-supported dates/details, and check for duplicate IDs and notice URLs.
3. After approval, set `verificationStatus` to `approved`, record `verifiedAt` and `updatedAt`, then move the record to `jan-sewa-notices.json` with `status: "published"`.
4. Run `node scripts/validate-jan-sewa-data.js`. Only the published file is fetched by the public pages; pending data is never merged into the public feed by automation.

The validator checks data shape, allowed categories, IDs, dates, status combinations, source references, HTTP(S) URLs, and duplicate direct notice URLs. It does **not** make network requests or certify that a URL is official or reachable; that is a human review step.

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

The NTA adapter expects the official archive's `#tbl` table and accepts only HTTPS PDF links under `nta.ac.in/Download/Notice/`. It assigns a category only for unambiguous title terms (answer key, admit card, result, admission, or recruitment/vacancy); other rows are reported as unsupported. It does not infer a publication date, application URL, or dates. For pending records, `updatedAt` records the discovery date. The Phase 1 schema requires `lifecycleStatus` to be `active` or `expired`; the adapter uses `active` only as a provisional pending value, not as a verified statement that an application or notice is currently active. A reviewer must confirm or correct it before approval. The source remains disabled because published access guidance for automated retrieval could not be confirmed. UPSC, SSC, UPPSC, UPSSSC, e-District, and UP Scholarship remain manual-review-only.

Each workflow run writes `jan-sewa-pending.json` and `jan-sewa-monitoring-report.json` to a 30-day workflow artifact. The Phase 3 review flow stages new pending records at `.github/data/jan-sewa-pending.json`, a dot-directory excluded by the current legacy Pages/Jekyll build. The generated PR description lists each candidate, source, direct notice URL, available dates, limitations, and the pre-PR validation result.

## Pull request approval

The PR is a proposal, not publication. Review the official source and direct notice link. Merging it without edits only preserves pending candidates; it does not publish them. To publish a verified candidate, edit the PR so it is removed from `.github/data/jan-sewa-pending.json` and added to `data/jan-sewa-notices.json` with `status: "published"`, `verificationStatus: "approved"`, a source-supported `publishedAt`, and a `verifiedAt` review date. Keep any unsupported candidate pending. The review validator rejects malformed/unapproved published records, changes to the source registry, deletion of existing pending records unless promoted with the original notice URL, and modification or removal of existing published records. Only a manually merged PR containing a validated published-feed change makes a notice available to the homepage.

`.github/workflows/jan-sewa-notice-review.yml` validates PR changes with `contents: read` only; it does not use `pull_request_target`, secrets, or write permissions. The bot-created PR is validated before creation because GitHub suppresses `pull_request` workflows caused by `GITHUB_TOKEN`; a human edit to the PR triggers the read-only review workflow. Do not merge until the PR validation check passes. This repository's branch protection is not changed here, so required-check enforcement must be configured by a repository administrator if desired.

The source-monitor job needs the built-in `GITHUB_TOKEN` permissions `contents: write` (to push the automation branch) and `pull-requests: write` (to open the PR). The repository must allow GitHub Actions to create pull requests. No personal access token is required. If a generated review PR is already open, later runs do not update it, to avoid overwriting manual review edits; new candidates remain in that run's artifact until the PR is closed and another run can propose them. The workflow never invokes a merge command.

To activate an adapter after confirming access is permitted, set that source's `enabled` field to `true` and its `checkingMethod` to the adapter's documented method. Do not enable a source with no adapter or an unconfirmed access policy.
