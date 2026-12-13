# DORA Command Center

A Forge app (UI Kit, TypeScript) with one `jira:issuePanel`, its resolver, and a Rovo agent
(**DORA Reporting Officer**) with two actions and one skill. The panel shows:
- the JSM incident's summary, created time, and priority
- the regulatory case for the incident, stored in Forge KVS under `case:{issueKey}`:
  1. no case yet: confirm the awareness time (defaults to issue creation, editable) and
     click **Open regulatory case**
  2. case open: tick the DORA major-incident criteria that apply (under Data losses, also whether
     the Art. 9(5)(b) threshold of Delegated Regulation (EU) 2024/1772 is met), write a rationale, enter
     when it was classified as major (UTC date + time, default now; validated on the server:
     not before the awareness time, not in the future beyond 5 minutes of clock skew), and
     click **Classify as major** (`decidedBy` is the resolver context accountId, never a
     frontend-supplied value)
  3. classified: countdowns to the DORA initial, intermediate and final report deadlines.
     A deadline that has passed while its report is not approved shows a red
     "Overdue by Xh Ym"; an approved report shows "Approved" or "Approved late", a submitted one
     "Submitted" or "Submitted late". The intermediate deadline is projected from the initial
     deadline until the initial notification is recorded as submitted, then it is
     submittedAt + 72h ("from submission"); the final deadline stays projected. Deadlines on a
     weekend day or bank holiday are extended where Art. 5(4) allows (see below).
- **Load NovaBank demo scenario** (no-case state; one demo per project, KVS `demo:{projectKey}`):
  creates in the current project the NBOPS-1 incident (issue type: names are compared without a
  leading "[System] ", trimmed and lower-cased, `untranslatedName` before `name`; Incident, then
  Security incident, then Task, never any other type such as Post-incident review; priority Highest from `GET /rest/api/3/priority`, and if the priority field is not on the
  create screen the incident is created again without it, with a warning), PAY-1/2/3 linked with
  "Relates" (their "NBOPS-1" is replaced with the new incident key by `PUT /rest/api/3/issue/{key}`;
  a failure is a warning; PAY-1 and PAY-2 moved to a Done-category status when the
  workflow offers a transition, otherwise a warning; PAY-3 stays), and the four timeline comments.
  Texts are the NovaBank originals (`src/domain/demoScenario.ts`); every time is written with its date,
  `YYYY-MM-DD HH:MM UTC` (so the agent can mark 3.2 and 3.3 verified), generated from the load time (outage start -108 min, alert -105, DB pool exhausted -95, declared major -80,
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
- once classified as major, the **Evidence registry** (KVS key `evidence:{issueKey}`):
  **Collect evidence** snapshots the incident (summary + description), each comment (except
  the app's own approval and submission comments, `src/domain/auditComments.ts`),
  each linked issue (key, summary, status, description), and the Confluence pages in
  `RUNBOOK_SPACE_KEY` relevant to the incident (title, URL, page body read with
  `GET /wiki/api/v2/pages/{id}?body-format=atlas_doc_format` and converted to plain text; the
  search excerpt is used, with a warning, when the body cannot be read). When neither the case
  nor `RUNBOOK_SPACE_KEY` names a space, Confluence is not queried and the only warning is "No
  Confluence space is configured for this incident; Confluence pages were not collected." Each item gets an
  id (E1, E2...), a 1,500-character excerpt (expandable in the panel) and a SHA-256
  `contentHash` of `title + "\n" + excerpt`. **Refresh evidence** overwrites the snapshot. The
  panel only shows the stored snapshot; it never re-reads the comments on load.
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
- once evidence is collected, the **Regulatory report**, under a stage progress bar
  **Initial → Intermediate → Final** (the current stage is the next report due, from the recorded
  submissions): the latest version, initial notification (Annex I fields 2.1-2.10) or
  intermediate report (Annex I fields 3.1-3.35, see below), each field with its value, status
  (verified / inferred / unknown), the evidence ids it cites (linked to the source) and, for
  inferred fields, the reasoning; the missing information list at the bottom. With no draft yet
  (or once the initial notification is submitted), the panel points to Rovo or offers
  **Generate skeleton** for the next report: a no-AI draft where the backend fields (and, for
  the initial notification, the incident description) are verified and the rest is unknown.
  Field numbers and names follow Annex I of Commission Implementing Regulation (EU) 2025/302
  (`docs/its-2025-302.pdf`, OJ L, 20.2.2025).
- **Review** of the latest draft: **Approve** or **Request changes** (reason required).
  - Four-eyes rule, enforced by the resolver: the approver must not be the requester of a Rovo
    draft (`requestedBy`, the accountId from the action's invocation context) or the user who
    generated a skeleton (`createdBy`).
  - With unknown fields, the approver must tick "I acknowledge N fields are unknown and will be
    reported later"; the resolver checks N against the draft.
  - Late submission (Delegated Regulation (EU) 2025/301 Art 5(3)): approving the first
    version of a report kind after that kind's deadline (initial or intermediate) requires a
    "Reason for late submission" (at least 20 characters), stored as `lateSubmissionReason` and
    included in the hash; the Certificate card shows it. Approving a correction after an earlier
    approval of the same kind is not late.
  - Approval sets `status: 'approved'`, `approvedBy`, `approvedAt` and
    `hash = SHA-256(canonicalJSON({ body, approvedBy, approvedAt, prevHash, lateSubmissionReason? }))`
    (the reason key is only present on late approvals) (keys sorted
    recursively, `src/domain/certificate.ts`), where `prevHash` is the hash of the case's previous
    approved version of any kind (null for the first): one chain per case, so the first approved
    intermediate report links to the last approved initial notification. Approved and changes-requested versions are never
    rewritten; only the latest version can be reviewed, and a new draft (Rovo or skeleton)
    becomes the next version.
  - A comment "DORA initial notification v{n} approved by {name} at {time}. SHA-256: {hash}"
    ("DORA intermediate report v{n} …" for an intermediate report) is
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
  two versions of the same kind (default: the previous version of the latest one's kind vs the
  latest) field by field over that kind's fields; versions of different kinds are not compared: value changes, status
  changes and evidence ids added / removed, changed fields only ("No field changes" otherwise).
  When either value is over 200 characters it is shown as Before / After blocks of 160
  characters with Show full. A draft followed by a newer version is shown as "superseded"
  (display only; the stored status is unchanged).
  Pure logic in `src/domain/diff.ts`.

- **Mark as submitted** on the certificate of the newest approved version (checked per report
  kind): regulator reference (required on both panel and resolver; blank or whitespace is refused,
  at most 200 characters) and submission time (UTC; default the later of now and approvedAt,
  rounded up to the next whole minute; not before approvedAt at minute precision, so the approval
  minute itself is accepted; not after now + 5 minutes). No four-eyes rule (approval applied it). When the first
  submission of a kind is after that kind's deadline and the approval recorded no late reason, a "Reason for
  late submission" (at least 20 characters) is required, stored on the submission and included in
  its hash; a reason given at approval is reused. Stored on the case (`case.submissions`) as
  `{ versionId, versionHash, regulatorReference, submittedAt, submittedBy, lateSubmissionReason?,
  kind, submissionHash }` with `submissionHash = SHA-256(canonicalJSON({ versionId, versionHash,
  regulatorReference, submittedAt, submittedBy, lateSubmissionReason?, kind? }))` (records from
  before intermediate reports have no `kind`, count as initial and hash as before); the approved
  version itself is not rewritten. A Jira comment "DORA initial notification v{n} submitted to the
  regulator by {name} at {time}. Reference: {ref}. Submission hash: {hash}" ("DORA intermediate
  report v{n} …" for an intermediate report) is added. Deadlines then follow the submissions:
  intermediate = first initial submission + 72h, final = latest intermediate submission + 1
  calendar month, both labelled "(from submission)". The certificate and the history show the submission; when
  the first submission is after the initial deadline they show "Submitted late" with the reason
  ("Reason (from submission)" or "Reason (from approval)"). Verify integrity also recomputes the submission hash and checks it
  still names the version's hash and kind. The chain summary adds "→ submitted (ref …)".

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

### Deadlines: weekends and bank holidays (Delegated Regulation (EU) 2025/301, Art. 5)

Source: `docs/delegated-2025-301.pdf` (OJ L, 20.2.2025). The time limits are Art. 5(1)(a)-(c)
and 5(2) (see `src/domain/deadlines.ts`): the initial deadline is min(classification + 4h,
awareness + 24h), or classification + 4h when the incident is classified as major more than 24 hours
after awareness (Art. 5(2); exactly 24 hours counts as within). The weekend rule, as written:

- Art. 5(4): "Where the time limit for the submission of an initial notification, intermediate
  report, or a final report falls on a weekend day or a bank holiday in the Member State of the
  reporting financial entity, the financial entity may submit the initial notification,
  intermediate or final reports by noon of the next working day."
- Art. 5(5): paragraph 4 does not apply to the initial notification or the intermediate report of
  credit institutions, central counterparties, operators of trading venues and entities identified
  as essential or important under Art. 3 of Directive (EU) 2022/2555 (NIS2).
- Art. 5(6): a competent authority may decide that paragraph 4 does not apply to the initial
  notification or the intermediate report of other entities that are significant or systemic.

So the final report always qualifies; the initial notification and the intermediate report qualify
only for entities outside Art. 5(5) / 5(6). The default entity (`ENTITY_TYPE=credit-institution`)
therefore gets the extension for the final report only. The PDF's Art. 5(6) is the competent
authority decision above; a transcription that gives a different paragraph 6 (submission at a
competent authority's request) does not match the official text.

How the app applies it (`adjustDeadline` in `src/domain/deadlines.ts`, holidays in
`src/domain/holidays.ts`):

- The deadline's calendar date is taken in the entity's time zone (`ENTITY_TIMEZONE`, default
  `Europe/Berlin`). If it is a Saturday, a Sunday or a public holiday, the deadline in force becomes
  12:00 local time of the next working day, skipping further weekend days and holidays
  (25 Dec 2026 → Mon 28 Dec 12:00 CET). The regulation names no time zone; reading "falls on"
  and "noon" in the Member State's local time is the app's interpretation.
- Bank holidays: Germany only (`ENTITY_COUNTRY`, default `DE`). Nationwide statutory holidays plus
  those of the federal state in `ENTITY_HOLIDAY_REGION` (ISO 3166-2, default `DE-HE`, Hesse, where
  Frankfurt is), computed from the date of Easter (Karfreitag, Ostermontag, Christi Himmelfahrt,
  Pfingstmontag, Fronleichnam where the state has it) and fixed dates; no external API. Holidays of
  only some municipalities are not included. Christmas Eve and New Year's Eve are not public
  holidays and are working days here. Another country: only weekends count and the panel says so;
  an unknown German region: nationwide holidays only, with the same kind of note.
- Art. 5(5) entity types: `credit-institution`, `central-counterparty`, `trading-venue-operator`
  (`ENTITY_TYPE`, recorded on the case when it is opened). NIS2 essential or important entities:
  `ENTITY_NIS2_ESSENTIAL_OR_IMPORTANT=true`. An Art. 5(6) decision: `ENTITY_ART5_6_DECISION=true`.
- A projected deadline is counted from the extended deadline it is projected from (intermediate
  from the initial deadline in force, final from the intermediate one). Overdue, "Approved late",
  "Submitted late" and the late-submission reason use the deadline in force.
- Panel: under the deadline, "Extended: weekend / bank holiday" and
  "2026-12-26 (holiday: 2. Weihnachtstag) → 2026-12-28 12:00 CET (Art. 5(4))"; where the rule
  does not apply, "Not extended" and "2026-12-26 (holiday: 2. Weihnachtstag): not extended,
  Art. 5(5) (credit institution)". `get-case-context` and `get-case-status` return the same as
  `deadlines.adjustments`.

### Intermediate report (Annex I 3.x)

- Can only be drafted once the initial notification is recorded as submitted (Rovo:
  `INITIAL_NOT_SUBMITTED`). Same `ReportField { value, evidenceIds, status, note }`, validation
  rules, versions (one stored v1, v2... counter per case; the panel, Jira comments and Rovo number
  them per kind, e.g. "Intermediate report v1 (version id v3)", display only, hashes unchanged),
  four-eyes approval, submission and hash chain as
  the initial notification (`src/domain/intermediateReport.ts`, shared rules in
  `src/domain/reportRules.ts`).
- Backend fields, overwriting whatever the model sends:
  - 3.1 = the regulator reference of the first initial submission, `verified`, citing the
    submission record (`submission:v{n}`);
  - 3.15 = 3.3 − 3.2 as `DD:HH:MM`, only when both are `verified` (otherwise unknown). Note: the
    ITS measures the duration until the incident is resolved; the MVP uses the recovery time 3.3.
- Values follow the Annex II field types: ISO 8601 UTC times, integers, percentages 0-100 with at
  most one decimal, amounts ≥ 0, `DD:HH:MM`, and the official choice values for 3.18, 3.20, 3.23
  and 3.31. Anything the evidence does not state (in the NovaBank demo, for example the value of
  affected transactions or the percentages) stays `unknown` and is listed in missing information.
- 17 of the 35 fields are implemented; the others are listed in the schema
  (`INTERMEDIATE_ANNEX` in `src/domain/reportFields.ts`) and shown in the panel as
  "Not assessed (outside MVP scope)". 3.19 is included next to 3.18 so the Member States affected
  can be described; 3.34 describes the temporary actions, 3.33 (the yes/no flag) is not in the MVP.

| No. | Annex I data field (official name) | Field type (Annex II) | Implemented as |
|---|---|---|---|
| 3.1 | Incident reference code provided by the competent authority | Alphanumeric | `competentAuthorityReference` (backend) |
| 3.2 | Date and time of occurrence of the major ICT-related incident | ISO 8601 UTC | `occurredAt` |
| 3.3 | Date and time when services, activities or operations have been recovered | ISO 8601 UTC | `recoveredAt` |
| 3.4 | Number of clients affected | Numerical integer | `clientsAffected` |
| 3.5 | Percentage of clients affected | Percentage | `clientsAffectedPercent` |
| 3.6 | Number of financial counterparts affected | Numerical integer | Not assessed (outside MVP scope) |
| 3.7 | Percentage of financial counterparts affected | Percentage | Not assessed (outside MVP scope) |
| 3.8 | Impact on relevant clients or financial counterparts | Boolean | Not assessed (outside MVP scope) |
| 3.9 | Number of affected transactions | Numerical integer | `transactionsAffected` |
| 3.10 | Percentage of affected transactions | Percentage | `transactionsAffectedPercent` |
| 3.11 | Value of affected transactions | Monetary | `transactionsValue` |
| 3.12 | Information on whether the numbers are actual or estimates, or whether there has not been any impact | Choice (multiple) | Not assessed (outside MVP scope) |
| 3.13 | Reputational impact | Choice (multiple) | Not assessed (outside MVP scope) |
| 3.14 | Contextual information about the reputational impact | Alphanumeric | Not assessed (outside MVP scope) |
| 3.15 | Duration of the major ICT-related incident | DD:HH:MM | `duration` (backend) |
| 3.16 | Service downtime | DD:HH:MM | `serviceDowntime` |
| 3.17 | Information on whether the numbers for duration and service downtime are actual or estimates | Choice | Not assessed (outside MVP scope) |
| 3.18 | Types of impact in the Member States | Choice (multiple) | `memberStateImpactTypes` |
| 3.19 | Description of how the major ICT-related incident has an impact in other Member States | Alphanumeric | `memberStateImpactDescription` |
| 3.20 | Materiality thresholds for the classification criterion ‘Data losses’ | Choice (multiple) | `dataLosses` |
| 3.21 | Description of the data losses | Alphanumeric | Not assessed (outside MVP scope) |
| 3.22 | Classification criterion ‘Critical services affected’ | Alphanumeric | `criticalServicesAffected` |
| 3.23 | Type of the major ICT-related incident | Choice (multiple) | `incidentTypes` |
| 3.24 | Other types of incidents | Alphanumeric | Not assessed (outside MVP scope) |
| 3.25 | Threats and techniques used by the threat actor | Choice (multiple) | Not assessed (outside MVP scope) |
| 3.26 | Other types of techniques | Alphanumeric | Not assessed (outside MVP scope) |
| 3.27 | Information about affected functional areas and business processes | Alphanumeric | Not assessed (outside MVP scope) |
| 3.28 | Affected infrastructure components supporting business processes | Choice | Not assessed (outside MVP scope) |
| 3.29 | Information about affected infrastructure components supporting business processes | Alphanumeric | Not assessed (outside MVP scope) |
| 3.30 | Impact on the financial interest of clients | Choice | Not assessed (outside MVP scope) |
| 3.31 | Reporting to other authorities | Choice (multiple) | `otherAuthoritiesReported` |
| 3.32 | Specification of ‘other’ authorities | Alphanumeric | Not assessed (outside MVP scope) |
| 3.33 | Temporary actions/measures taken or planned to be taken to recover from the incident | Boolean | Not assessed (outside MVP scope) |
| 3.34 | Description of any temporary actions and measures taken or planned to be taken to recover from the incident | Alphanumeric | `temporaryActionsDescription` |
| 3.35 | Indicators of compromise | Alphanumeric | Not assessed (outside MVP scope) |

Initial notification (2.1-2.10): the numbers match Annex I, and the panel uses the official
names. New drafts follow Annex II for 2.6 (an array of ISO 3166-1 alpha-2 codes, checked against the
full list in `src/domain/iso3166.ts`, shown "DE, FR, NL") and 2.7 (one value of the Annex II list;
`other` needs `otherSpecification`, shown "other: …"). Versions saved before keep their stored text:
they are shown as stored and their approval hashes do not change.

Fact-only fields (`inferenceAllowed: false` in `src/domain/reportFields.ts`): fields that say
whether something happened, was activated or was reported, per the Annex II descriptions. In the
MVP: 2.9, 3.18, 3.20, 3.31, 3.34 and every number (3.4, 3.5, 3.9, 3.10, 3.11: counts, percentages,
amounts); outside the MVP, marked in the panel only: 3.6, 3.7, 3.8, 3.13, 3.30, 3.33.
2.8 (originates from a third party) stays inferable: a positive inference from the evidence (e.g.
an internal configuration change) is accepted. save-report-draft rejects a fact-only field with
status `inferred`, and a `verified` one whose note reads as an inference (`INFERENCE_NOTE` in
`src/domain/reportRules.ts`: "no evidence", "not mentioned", "likely", "implies", ...). The panel
marks them `fact-only`. Backend-set fields show their source instead of evidence ids: "Source:
regulatory case record" (2.1, 2.2, 2.3, 2.5), "Source: submission v{n}" (3.1), "Computed:
recovery − occurrence" (3.15). Durations (3.15, 3.16) are shown as "1 h 38 min (00:01:38)"; the
JSON keeps `DD:HH:MM`.

Criterion-dependent fields. Annex II of ITS 2025/302 makes some fields mandatory only when a
classification criterion (or one of its thresholds) was met ("Yes, if '…' criterion is met" in the
"Mandatory for initial notification" / "Mandatory for intermediate report" columns):

| Field | Annex II condition | Criterion in this app | In the MVP |
| --- | --- | --- | --- |
| 2.6 Materiality thresholds for the classification criterion 'Geographical spread' | Yes, if 'Geographical spread' threshold is met (initial notification) | `geographical-spread` | yes |
| 3.8 Impact on relevant clients or financial counterparts | Yes, if 'Relevance of clients and financial counterparts' threshold is met | `clients-transactions` | no |
| 3.13 Reputational impact | Yes, if 'Reputational impact' criterion met | `reputational-impact` | no |
| 3.14 Contextual information about the reputational impact | Yes, if 'Reputational impact' criterion met | `reputational-impact` | no |
| 3.17 Actual figures or estimates for duration and downtime | Yes, if 'Duration and service downtime' criterion met | `duration-downtime` | no |
| 3.18 Types of impact in the Member States | Yes, if 'Geographical spread' threshold is met | `geographical-spread` | yes |
| 3.19 Description of the impact in other Member States | Yes, if 'Geographical spread' threshold is met | `geographical-spread` | yes |
| 3.20 Materiality thresholds for the classification criterion 'Data losses' | Yes, if 'Data losses' criterion is met | `data-losses` | yes |
| 3.21 Description of the data losses | Yes, if 'Data losses' criterion is met | `data-losses` | no |

3.22 'Critical services affected' is mandatory ("Yes") in every intermediate report. 3.9-3.11 depend
on a fact ("if any transaction has been affected"), 3.16 on a service downtime and 3.34 on 3.33,
not on a criterion. The condition is written in the official text, so this is not an
assumption of the app. For the MVP fields, when the case's `classification.criteria` do not include
the criterion, the backend sets the field to status `not-applicable` (value null, no evidence): the
agent may leave it out, a value is rejected with SCHEMA_INVALID ("3.20 applies only when the 'Data
losses' criterion was met; this case was classified on: …. Leave 3.20 empty (not applicable)."; the
same for 2.6 with 'Geographical spread'), and the panel shows "Not applicable (criterion not met)".
Not-applicable fields are not counted as unknown, so they are not part of the approval
acknowledgement, and missingInformation entries about them are dropped. When the criterion was met,
the field is required like any other. The "Generate skeleton" draft applies the same rule.

The classification criteria (`MAJOR_CRITERIA` in `src/domain/regulatoryCase.ts`, the Classify
form's choices) are the seven of Annex II 2.5, with the official names in the official order (only
the first letter capitalised): Clients, financial counterparts and transactions affected;
Reputational impact; Duration and service downtime; Geographical spread; Data losses; Critical
services affected; Economic impact. The ids stored on cases did not change. 3.13 and 3.14 (the
'Reputational impact' fields) are outside the MVP and are shown as "Not assessed (outside MVP
scope)" whatever the criteria.

Classification checks Art. 8(1) of Delegated Regulation (EU) 2024/1772
(`docs/delegated-2024-1772.pdf` p.7) in the backend (`meetsArt81`), and the form checks the same
before it sends: Critical services affected, plus either the Art. 9(5)(b) data-loss threshold
(stored as `classification.dataLossesArt95b`, only with Data losses) or at least two other
criteria. Cases classified before this check are not checked again; cases without
`dataLossesArt95b` still load. Field 2.5 and the criterion names are unchanged (ITS 2025/302).

Quantity reuse check (second line of defence, `quantityReuseErrors` in
`src/domain/intermediateReport.ts`): when two quantity fields that count different things (3.4 / 3.5
clients, 3.9 / 3.10 transactions, 3.11 amount) have the same value and cite the same evidence, and
that evidence's title and excerpt name only the other thing (e.g. "transfers" but no
"clients"/"customers"), save-report-draft rejects the field with "3.4 counts clients, not
transactions; the evidence only states transactions".

### Rovo: DORA Reporting Officer

- `get-case-context` (GET): case summary, the three deadlines (from the recorded submissions),
  the evidence registry, `initialSubmission` (`{ versionId, regulatorReference, submittedAt }` or
  null), `nextReport` (`initial`, `intermediate` or `final`), the backend-set fields per kind,
  `classificationCriteria` (ids) and `notApplicableFields` (`[{ field: '2.6 geographicalSpread', criterion: 'geographical-spread' }, { field: '3.20 dataLosses', criterion: 'data-losses' }]`),
  read from KVS only. Returns `{ ok: false, errorCode, message }` when there is no case, it is not
  classified, or no evidence is collected.
- `save-report-draft` (CREATE, `reportJson`, optional `kind`: `initial` / `intermediate`, must
  match the JSON's own `kind`; without it the JSON's `kind` decides): validated with zod
  (`src/domain/report.ts`, `src/domain/intermediateReport.ts`):
  evidence ids must exist; verified / inferred cite at least one id (inferred also needs a
  `note`); unknown has `value: null` and no ids; `incidentReferenceCode`, `detectedAt`,
  `classifiedMajorAt` and `classificationCriteria` are optional for the agent and are filled in or
  overwritten from the case (intermediate: 3.1 and 3.15, see above); unknown fields
  are added to `missingInformation`. Saved under `report:{issueKey}:{versionId}` (v1, v2...) and
  appended to `case.reportVersionIds` in one KVS transaction.
- Results: `{ ok: true, versionId: 'vN', ... }`, or for every failure
  `{ ok: false, errorCode, message, fieldErrors: [{ field, problem, fix }], retryable }` with a message such as
  `Draft NOT saved. Fix: 2.9 bcpActivated: cannot be inferred without a note. Correct these fields
  and send the corrected JSON once; do not send it again unchanged. Do not claim the draft was
  saved.` (`fieldErrors` is empty when no field is at fault). Rovo turns the result into its
  reply, so the outcome comes first. Only `SCHEMA_INVALID` with field errors is `retryable`; every
  other failure says not to call the action again (`STORAGE_ERROR` / `INTERNAL_ERROR`: try again
  later). Every failure is logged as `save-report-draft: {errorCode} on {issueKey}[: fields]`.
- Kind: the `kind` input, else the report's own `kind`, else `initial`; a report JSON without
  `kind` gets it (both kinds), and the two must agree when both are given.
- Duplicate check: only successful saves are recorded (KVS `lastsave:{issueKey}:{accountId}`: hash
  of the kind input and the canonical report JSON, time and versionId; TTL 1 hour). The same
  content from the same user on the same issue within 60 seconds of that save returns
  `{ ok: true, duplicate: true, versionId }` of that save and creates no new version. A failed
  call is never recorded, so it never turns the next call into a duplicate.
- The caller (`requestedBy`) is `GET /rest/api/3/myself` as the user, then the function
  context's `principal.accountId` / `accountId`; never the payload. Without one the action returns
  `USER_UNKNOWN`. Each call logs one line with the source used (`caller source=myself`).
- The issue comes from the Rovo invocation context. An `issueKey` input is only a fallback and
  is checked with the Authorize API (`BROWSE_PROJECTS`) before use.
- Prompt: `rovo/prompts/dora-reporting-officer.txt`. Skill: `skills/dora-report-skill`
  (`SKILL.md`, `references/schema.json` and `references/intermediate-schema.json` generated from the
  zod schemas, `references/example-report.json` and `references/example-intermediate-report.json`;
  all checked by unit tests).
- To use it: open the incident, click **Chat** in the top navigation, open the agent selector,
  **Browse agents**, pick **DORA Reporting Officer**. Rovo must be activated for the organization.
- `app.rovo` (tag `dcc`, description, keywords) is set; it becomes required for apps with
  `rovo:skill` on 2027-01-05. `forge lint` accepts it; the validator bundled with
  `@forge/manifest` 13.10.0 used offline in CI-less checks still reports
  `app should NOT have additional property 'rovo'`.

### MCP tools (rovo:mcp, Preview; read-only)

Module `dora-mcp` ("DORA Command Center") exposes three GET actions as tools
(https://developer.atlassian.com/platform/forge/manifest-reference/modules/rovo-mcp/). They read
KVS only and change nothing (`src/mcp/tools.ts`, responses built in `src/domain/mcpTools.ts`):

- `get-case-status(issueKey)`: state (`open` / `classified`), entity, awareness and classification
  times, classification criteria with their official names, the three deadlines in force with
  their Art. 5(4) adjustments, the report due next (`stage`), and per report kind the latest
  version (label, status), the latest approved version and the first submission.
- `get-missing-fields(issueKey)`: the newest version's fields with status `unknown`, each with
  `askWhom` (the prompt's whom-to-ask table, `ASK_WHOM` in `src/domain/reportFields.ts`, kept equal
  by a test), `factOnly`, and the draft's missingInformation entries about it. `NO_REPORT` before
  the first draft.
- `get-report-certificate(issueKey, kind?)`: every approved version (or only `initial` /
  `intermediate`): approver, approval time, `hash`, `prevHash`, late reason, the submission
  (regulator reference, time, submitter, `submissionHash`) and `verification`, recomputed on every
  call (hash, chain across kinds, submission hash; mismatching parts are named).

Authorization: every call names an issue (the `issueKey` input, or the issue in the invocation
context) and is refused with `FORBIDDEN` ("You do not have access to X, or it does not exist.")
unless the invoking user has `BROWSE_PROJECTS` on it, checked with the Authorize API
(`authorize().onJira`, scope `read:permission:jira`). An issue that does not exist gets the same
answer, so its existence is not disclosed. The Authorize API checks the invoking user through
`asUser()`; Atlassian's MCP tutorial notes that `asUser()` calls from third-party clients can fail
until the user has an app consent entry for the app in their Connected apps. A failed check is a
refusal (fail closed), so in that case the tools answer `FORBIDDEN` until the user has that consent
entry. Whether the "Allow access" consent given in the issue panel counts as that entry is not
stated in the documentation and has not been tested.

Enable and connect:

1. Deploy and upgrade the installations as usual (no new scope).
2. Rovo Studio: in Rovo, **Create agent** → **Skip to manual step** → **Tools** → **Add tools** →
   **Connected apps** → DORA Command Center → pick the tools → **Add**, then publish the agent.
3. External MCP clients: off by default. A site or org admin opens Atlassian Administration →
   **Apps** → **Sites** → the site → **Connected apps** → DORA Command Center → app details, and
   turns on the tools under **Tools** (per site).
4. Endpoint: `https://mcp.atlassian.com/forge/<appId>`, where `<appId>` is the UUID part of
   `app.id` in `manifest.yml`; for this app
   `https://mcp.atlassian.com/forge/235e451f-e1d0-4809-af50-0d18f0c31824`.
5. Claude Desktop: Settings → Connectors → **Add custom connector**, name it, paste the endpoint
   URL, **Connect**. Claude Code (the client in Atlassian's tutorial):
   `claude mcp add --transport http dora-command-center https://mcp.atlassian.com/forge/<appId>`,
   then `/mcp` to connect. Both open Atlassian's OAuth 2.1 consent screen: choose the site (only
   sites where the app is installed and the tools are enabled are offered), review the scopes and
   tools, approve.
6. Test: ask the client "What is the DORA status of NBOPS-1?" (`get-case-status`), "Which fields are
   still missing for NBOPS-1?" (`get-missing-fields`), "Verify the DORA certificates of NBOPS-1"
   (`get-report-certificate`). With a user who cannot browse the issue, each answers `FORBIDDEN`.
   Calls are logged in the developer console (Logs), e.g. `get-case-status: FORBIDDEN (...)`.

`app.rovo` metadata, required for apps with `rovo:mcp` from 2027-01-05, is already set (see above).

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

Deadline calendar (Art. 5(4)-(6), see "Deadlines: weekends and bank holidays"; defaults DE, DE-HE,
both flags off):

```bash
forge variables set ENTITY_COUNTRY DE
forge variables set ENTITY_HOLIDAY_REGION DE-HE
forge variables set ENTITY_NIS2_ESSENTIAL_OR_IMPORTANT false
forge variables set ENTITY_ART5_6_DECISION false
```

`ENTITY_COUNTRY` decides the holiday calendar; keep it equal to `ENTITY_MEMBER_STATE`, which is
recorded on the case.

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
| `manifest.yml` | issue panel, resolver, Rovo agent / actions / skill, MCP tools, scopes, Jira + Confluence compatibility |
| `src/index.ts` | function entry (`index.handler`) |
| `src/resolvers/index.ts` | `getPanelData`, `openRegulatoryCase`, `classifyAsMajor`, `collectEvidence`, `generateSkeleton`, `getReport` |
| `src/rovo/actions.ts` | Rovo action handlers `getCaseContext`, `saveReportDraft` |
| `src/storage.ts` | KVS reads/writes shared by resolvers and actions |
| `src/domain/report.ts` | initial notification schema (zod), validation entry point by kind, backend overwrite, skeleton, versions |
| `src/domain/intermediateReport.ts` | intermediate report schema (zod), 3.1 / 3.15 backend fields, skeleton |
| `src/domain/reportRules.ts` | status rules and missing information shared by both kinds |
| `src/domain/iso3166.ts` | ISO 3166-1 alpha-2 codes for 2.6 (backend validation only) |
| `src/domain/reportFields.ts` | report types, Annex I field catalogue and choice values (no zod, used by the panel) |
| `src/domain/submission.ts` | submission rules, per-kind deadlines, next report stage |
| `docs/its-2025-302.pdf` | Commission Implementing Regulation (EU) 2025/302, the official text the fields follow |
| `src/domain/certificate.ts` | canonical JSON, SHA-256 certificate hash, approve and verify |
| `src/domain/approval.ts` | four-eyes rule, unknown-field acknowledgement, request changes |
| `src/domain/time.ts` | `UTC (local)` time display, entity time zone, UTC date + time input |
| `deploy.sh` | pull, test, deploy and upgrade both installations |
| `src/domain/agentContext.ts` | issue resolution for actions, `get-case-context` response |
| `rovo/prompts/` | agent prompt |
| `skills/dora-report-skill/` | Rovo skill: `SKILL.md`, JSON schema, example report |
| `src/frontend/index.tsx` | UI Kit panel (case state machine) |
| `src/domain/deadlines.ts` | pure deadline engine (UTC), Art. 5(4)-(6) weekend / bank holiday extension |
| `src/domain/holidays.ts` | German public holidays per federal state (computed, Easter-based) |
| `src/mcp/tools.ts` | MCP tool handlers `getCaseStatus`, `getMissingFields`, `getReportCertificate` (authorization, KVS reads) |
| `src/domain/mcpTools.ts` | MCP tool responses (pure) |
| `src/rovo/permissions.ts` | `BROWSE_PROJECTS` check with the Authorize API |
| `src/config.ts` | forge variables for the deadline calendar |
| `docs/delegated-2025-301.pdf` | Commission Delegated Regulation (EU) 2025/301, the official text of the time limits |
| `src/domain/regulatoryCase.ts` | pure case lifecycle: open -> classify as major, validation |
| `src/domain/evidence.ts` | pure evidence builder: API responses -> `Evidence[]` + warnings, SHA-256 |
| `src/domain/adf.ts` | Atlassian Document Format -> plain text |
| `src/domain/keywords.ts` | keyword extraction and relevance CQL for Confluence evidence |
| `src/resolvers/collectEvidence.test.ts` | resolver wiring test with Forge APIs mocked |
| `src/domain/jiraDate.ts` | parser for Jira's `+0200` offset format |
| `src/shared/types.ts` | types shared by resolver and frontend |
