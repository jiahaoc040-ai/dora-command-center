# DORA Command Center

A Forge app (UI Kit, TypeScript) with one `jira:issuePanel`, its resolver, and a Rovo agent
(**DORA Reporting Officer**) with two actions and one skill. The panel shows:
- the JSM incident's summary, created time, and priority
- the regulatory case for the incident, stored in Forge KVS under `case:{issueKey}`:
  1. no case yet: confirm the awareness time (defaults to issue creation, editable) and
     click **Open regulatory case**
  2. case open: tick the DORA major-incident criteria that apply, write a rationale, enter
     when it was classified as major (UTC date + time, default now; validated on the server:
     not before the awareness time, not in the future beyond 5 minutes of clock skew), and
     click **Classify as major** (`decidedBy` is the resolver context accountId, never a
     frontend-supplied value)
  3. classified: countdowns to the DORA initial, intermediate and final report deadlines.
     A deadline that has passed while its report is not approved shows a red
     "Overdue by Xh Ym"; an approved report shows "Approved" or "Approved late", a submitted one
     "Submitted" or "Submitted late". The intermediate deadline is projected from the initial
     deadline until the initial notification is recorded as submitted, then it is
     submittedAt + 72h ("from submission"); the final deadline stays projected.
- **Load NovaBank demo scenario** (no-case state; one demo per project, KVS `demo:{projectKey}`):
  creates in the current project the NBOPS-1 incident (issue type: names are compared without a
  leading "[System] ", trimmed and lower-cased, `untranslatedName` before `name`; Incident, then
  Security incident, then Task, never any other type such as Post-incident review; priority Highest from `GET /rest/api/3/priority`, and if the priority field is not on the
  create screen the incident is created again without it, with a warning), PAY-1/2/3 linked with
  "Relates" (their "NBOPS-1" is replaced with the new incident key by `PUT /rest/api/3/issue/{key}`;
  a failure is a warning; PAY-1 and PAY-2 moved to a Done-category status when the
  workflow offers a transition, otherwise a warning; PAY-3 stays), and the four timeline comments.
  Texts are the NovaBank originals (`src/domain/demoScenario.ts`); every `HH:MM UTC` is generated
  from the load time (outage start -108 min, alert -105, DB pool exhausted -95, declared major -80,
  rollback/recovery -10). If Confluence answers, the user can pick a space for the three pages
  (Runbook: payment-gateway Degradation, Service Overview: SEPA Instant Payments, ICT Incident
  Classification Policy (DORA)), each labelled `dora-demo`. When the space already has a page with
  that title: if it carries the `dora-demo` label (an earlier demo load) its content is replaced as a
  new version, so its times match the new incident; otherwise it is reused unchanged and shown as
  "Reused existing page: {title}". Without Confluence the pages are skipped and the reason is
  shown. It then opens
  the case (awareness = alert, classified = declared major, so the initial deadline is about 2h40m
  away), collects evidence once, and links to the incident. If a demo incident already exists in
  the project, the panel links to it instead; if Jira answers 404 for it (deleted), the demo can be
  loaded again. The chosen space is stored on the case (`runbookSpaceKey`) and wins over
  `RUNBOOK_SPACE_KEY`.
- the pages in one Confluence space whose title contains "Runbook"
- once classified as major, the **Evidence registry** (KVS key `evidence:{issueKey}`):
  **Collect evidence** snapshots the incident (summary + description), each comment,
  each linked issue (key, summary, status, description), and the Confluence pages in
  `RUNBOOK_SPACE_KEY` relevant to the incident (title, URL, page body read with
  `GET /wiki/api/v2/pages/{id}?body-format=atlas_doc_format` and converted to plain text; the
  search excerpt is used, with a warning, when the body cannot be read). Each item gets an
  id (E1, E2...), a 1,500-character excerpt (expandable in the panel) and a SHA-256
  `contentHash` of `title + "\n" + excerpt`. **Refresh evidence** overwrites the snapshot.
  Sources the user cannot read are listed as warnings and the rest is still stored; a
  collection that yields nothing never overwrites an earlier snapshot.
  - Confluence relevance: up to 5 keywords are extracted from the incident summary and
    the linked issues' summaries (`src/domain/keywords.ts`), searched with
    `text ~` and OR'd with titles containing Runbook / Policy / Service Overview. The
    space homepage and titles starting with 範本 / Template are dropped. Kept: the 10
    most relevant keyword pages plus up to 5 Runbook/Policy/Service Overview pages.
  - Links are site-relative (`/browse/KEY`, `/wiki/...`); UI Kit `Link` resolves them
    against the site. Records stored before this used api.atlassian.com links and are
    repaired when read (hashes unchanged).
  - Limits: 50 comments, 20 linked issues, 10 + 5 pages. With 1,500-character excerpts the
    worst case exceeds the 240 KiB KVS value limit, so items are trimmed to a 200 KiB budget,
    least relevant first (Confluence pages, then newest comments, then linked issues; never
    the incident), with a warning saying how many were omitted.
- evidence comment titles read `Comment by {name} · posted 2026-12-10 09:40 UTC (10:40 CET)`
- every time is shown as `2026-12-10 09:40 UTC (10:40 CET)`, in the entity time zone from the
  forge variable `ENTITY_TIMEZONE` (IANA name, default `Europe/Berlin`); people are shown by
  display name (`GET /rest/api/3/user`), falling back to the accountId
- once evidence is collected, the **Regulatory report** (initial notification, DORA Annex I
  fields 2.1-2.10): each field with its value, status (verified / inferred / unknown), the
  evidence ids it cites (linked to the source) and, for inferred fields, the reasoning; the
  missing information list at the bottom. With no draft yet, the panel points to Rovo or offers
  **Generate skeleton**: a no-AI draft where the case-record fields and the incident
  description are verified and the rest is unknown.
- **Review** of the latest draft: **Approve** or **Request changes** (reason required).
  - Four-eyes rule, enforced by the resolver: the approver must not be the requester of a Rovo
    draft (`requestedBy`, the accountId from the action's invocation context) or the user who
    generated a skeleton (`createdBy`).
  - With unknown fields, the approver must tick "I acknowledge N fields are unknown and will be
    reported later"; the resolver checks N against the draft.
  - Late submission (Delegated Regulation (EU) 2025/301 Art 5(3)): approving the first
    version after the initial deadline requires a "Reason for late submission" (at least 20
    characters), stored as `lateSubmissionReason` and included in the hash; the Certificate card
    shows it. Approving a correction after an earlier approval is not late.
  - Approval sets `status: 'approved'`, `approvedBy`, `approvedAt` and
    `hash = SHA-256(canonicalJSON({ body, approvedBy, approvedAt, prevHash, lateSubmissionReason? }))`
    (the reason key is only present on late approvals) (keys sorted
    recursively, `src/domain/certificate.ts`), where `prevHash` is the hash of the case's previous
    approved version (null for the first). Approved and changes-requested versions are never
    rewritten; only the latest version can be reviewed, and a new draft (Rovo or skeleton)
    becomes the next version.
  - A comment "DORA initial notification v{n} approved by {name} at {time}. SHA-256: {hash}" is
    added to the incident as the approver. If it fails, the approval stands and the panel warns.
  - **Certificate** card for the newest approved version (versionId, full hash, prevHash,
    approver, time) with **Verify integrity**: re-reads the version from KVS, recomputes the
    hash, checks prevHash against the previous approved version, and on a mismatch names the
    changed parts (per-part hashes recorded at approval).

- **Version history** under the report, collapsed as "Show history (n)" (loaded on demand by
  `getReportHistory`): every version with kind, status, how it was drafted (Rovo + requester or
  skeleton + trigger) and when; changes-requested versions with reviewer and reason; approved
  versions with approver, hash and prevHash (first 12 characters). One line summarises the
  approved chain ("Approved chain: v3 (ca320e75fb4a) → v5 (…)", red when a prevHash does not
  match the previous approved hash; recomputing hashes stays with Verify integrity). **Compare**
  two versions (default: previous vs latest) field by field over 2.1-2.10: value changes, status
  changes and evidence ids added / removed, changed fields only ("No field changes" otherwise).
  When either value is over 200 characters it is shown as Before / After blocks of 160
  characters with Show full. A draft followed by a newer version is shown as "superseded"
  (display only; the stored status is unchanged).
  Pure logic in `src/domain/diff.ts`.

- **Mark as submitted** on the certificate of the newest approved version: regulator reference
  (required, at most 200 characters) and submission time (UTC, default now; not before
  approvedAt, not after now + 5 minutes). No four-eyes rule (approval applied it). When the first
  submission is after the initial deadline and the approval recorded no late reason, a "Reason for
  late submission" (at least 20 characters) is required, stored on the submission and included in
  its hash; a reason given at approval is reused. Stored on the case (`case.submissions`) as
  `{ versionId, versionHash, regulatorReference, submittedAt, submittedBy, lateSubmissionReason?,
  submissionHash }` with `submissionHash = SHA-256(canonicalJSON({ versionId, versionHash,
  regulatorReference, submittedAt, submittedBy, lateSubmissionReason? }))`; the approved version itself is not rewritten. A Jira comment
  "DORA initial notification v{n} submitted to the regulator by {name} at {time}. Reference: {ref}.
  Submission hash: {hash}" is added. The certificate and the history show the submission; when
  the first submission is after the initial deadline they show "Submitted late" with the reason
  ("Reason (from submission)" or "Reason (from approval)"). Verify integrity also recomputes the submission hash and checks it
  still names the version's hash. The chain summary adds "→ submitted (ref …)".

- Approve, Request changes and Mark as submitted need Edit issues on the incident: the resolver
  checks `authorize().onJiraIssue(id).canEdit()` (Authorize API, `EDIT_ISSUES`, scope
  `read:permission:jira`) and otherwise returns `errorCode: 'FORBIDDEN'` with "You need Edit issue
  permission to approve or submit regulatory reports."
- Case writes after opening (classify, new report version, submission) go through
  `storage.updateCase`: optimistic concurrency with a random `writeId` on the case and
  `kvs.set(..., { returnValue: 'PREVIOUS' })`. If the value replaced was not the one read, the change
  is applied again on top of it once; if that races too, the other write is put back and the action
  fails with "try again". (KVS `transact().check` only works on Custom Entities, so a transaction
  alone cannot guard a plain key.) A new report version claims its id on the case before the
  version is written.

### Rovo: DORA Reporting Officer

- `get-case-context` (GET): case summary, the three deadlines and the evidence registry, read
  from KVS only. Returns `{ ok: false, errorCode, message }` when there is no case, it is not
  classified, or no evidence is collected.
- `save-report-draft` (CREATE, `reportJson`): validated with zod (`src/domain/report.ts`):
  evidence ids must exist; verified / inferred cite at least one id (inferred also needs a
  `note`); unknown has `value: null` and no ids; `incidentReferenceCode`, `detectedAt`,
  `classifiedMajorAt` and `classificationCriteria` are overwritten from the case; unknown fields
  are added to `missingInformation`. Saved under `report:{issueKey}:{versionId}` (v1, v2...) and
  appended to `case.reportVersionIds` in one KVS transaction. Errors come back as
  `{ ok: false, errorCode: 'SCHEMA_INVALID', errors }` for the agent to fix.
- The caller (`requestedBy`) is `GET /rest/api/3/myself` as the user, then the function
  context's `principal.accountId` / `accountId`; never the payload. Without one the action returns
  `USER_UNKNOWN`. Each call logs one line with the source used (`caller source=myself`).
- The issue comes from the Rovo invocation context. An `issueKey` input is only a fallback and
  is checked with the Authorize API (`BROWSE_PROJECTS`) before use.
- Prompt: `rovo/prompts/dora-reporting-officer.txt`. Skill: `skills/dora-report-skill`
  (`SKILL.md`, `references/schema.json` generated from the zod schema, `references/example-report.json`;
  both are checked by unit tests).
- To use it: open the incident, click **Chat** in the top navigation, open the agent selector,
  **Browse agents**, pick **DORA Reporting Officer**. Rovo must be activated for the organization.
- `app.rovo` (tag `dcc`, description, keywords) is set; it becomes required for apps with
  `rovo:skill` on 2027-01-05. `forge lint` accepts it; the validator bundled with
  `@forge/manifest` 13.10.0 used offline in CI-less checks still reports
  `app should NOT have additional property 'rovo'`.

No Jira custom fields are required; classification state lives entirely in KVS.

## Run on your machine

Requires a Forge account and a developer site with both Jira Service Management and Confluence.

```bash
npm install -g @forge/cli@latest
forge login
npm install
npm test                       # deadline engine + case state machine, no Atlassian account needed
forge register dora-command-center   # replaces the placeholder app.id in manifest.yml
forge lint
forge deploy
forge variables set RUNBOOK_SPACE_KEY PAYENG   # your runbook space key, then deploy again
forge deploy
forge install -p jira --site <you>.atlassian.net          # required app: Jira, first
forge install -p confluence --site <you>.atlassian.net    # optional app: Confluence
```

Optional entity overrides (defaults: NovaBank / credit-institution / DE, LEI empty):

```bash
forge variables set ENTITY_NAME NovaBank
forge variables set ENTITY_LEI <lei>
forge variables set ENTITY_TYPE credit-institution
forge variables set ENTITY_MEMBER_STATE DE
forge variables set ENTITY_TIMEZONE Europe/Berlin
```

Open an incident, click the app button above Activity, and approve the
"Allow access" prompt the first time (the resolver calls the APIs with `asUser()`).
Adding a scope (`storage:app` on Day 2, `read:space:confluence` on Day 3.1,
`read:page:confluence` and `read:permission:jira` on Day 4, `read:jira-user` and
`write:jira-work` on Day 5, `write:page:confluence` on Day 6, `write:confluence-content` on Day 8.1) is a major version change: deploy
with `forge deploy --approve MAJOR_VERSION_RULE`, then upgrade both installations
(`forge install --upgrade -p jira --site <you>.atlassian.net` and
`forge install --upgrade -p confluence --site <you>.atlassian.net`).

After the first setup, `./deploy.sh` runs the whole update: discard local
`package-lock.json` changes, `git pull --ff-only`, `npm install`, `npm test`,
`forge deploy --non-interactive --approve MAJOR_VERSION_RULE`, then
`forge install --upgrade --non-interactive --confirm-scopes` for Jira and Confluence on
one-atlas-wmok, all with `--environment "${FORGE_ENV:-development}"`
(`FORGE_ENV=production ./deploy.sh` for another environment). It stops at the first failing step.

## Layout

| Path | What |
|---|---|
| `manifest.yml` | issue panel, resolver, Rovo agent / actions / skill, scopes, Jira + Confluence compatibility |
| `src/index.ts` | function entry (`index.handler`) |
| `src/resolvers/index.ts` | `getPanelData`, `openRegulatoryCase`, `classifyAsMajor`, `collectEvidence`, `generateSkeleton`, `getReport` |
| `src/rovo/actions.ts` | Rovo action handlers `getCaseContext`, `saveReportDraft` |
| `src/storage.ts` | KVS reads/writes shared by resolvers and actions |
| `src/domain/report.ts` | report schema (zod), validation, backend overwrite, skeleton, versions |
| `src/domain/reportFields.ts` | report types and Annex I labels (no zod, used by the panel) |
| `src/domain/certificate.ts` | canonical JSON, SHA-256 certificate hash, approve and verify |
| `src/domain/approval.ts` | four-eyes rule, unknown-field acknowledgement, request changes |
| `src/domain/time.ts` | `UTC (local)` time display, entity time zone, UTC date + time input |
| `deploy.sh` | pull, test, deploy and upgrade both installations |
| `src/domain/agentContext.ts` | issue resolution for actions, `get-case-context` response |
| `rovo/prompts/` | agent prompt |
| `skills/dora-report-skill/` | Rovo skill: `SKILL.md`, JSON schema, example report |
| `src/frontend/index.tsx` | UI Kit panel (case state machine) |
| `src/domain/deadlines.ts` | pure deadline engine (UTC) |
| `src/domain/regulatoryCase.ts` | pure case lifecycle: open -> classify as major, validation |
| `src/domain/evidence.ts` | pure evidence builder: API responses -> `Evidence[]` + warnings, SHA-256 |
| `src/domain/adf.ts` | Atlassian Document Format -> plain text |
| `src/domain/keywords.ts` | keyword extraction and relevance CQL for Confluence evidence |
| `src/resolvers/collectEvidence.test.ts` | resolver wiring test with Forge APIs mocked |
| `src/domain/jiraDate.ts` | parser for Jira's `+0200` offset format |
| `src/shared/types.ts` | types shared by resolver and frontend |
