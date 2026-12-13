---
name: dora-report-skill
description: Drafts the DORA initial notification (Annex I fields 2.1-2.10) or intermediate report (Annex I fields 3.x, MVP subset) for a major ICT-related incident as JSON, with an evidence-backed status for every field, and saves it with save-report-draft.
allowed-tools: get-case-context save-report-draft
---

# DORA report draft (initial notification, intermediate report)

Use this skill when the user asks to draft, redraft or fix the DORA initial notification or
intermediate report for the incident in context. Field numbers and names are those of Annex I of
Commission Implementing Regulation (EU) 2025/302.

## Steps

1. Call `get-case-context`. If `ok` is false, report `message` to the user and stop.
2. Read `nextReport`: `initial` -> draft the initial notification; `intermediate` -> draft the
   intermediate report; `final` -> tell the user the final report cannot be drafted here yet and stop.
3. Build one JSON object for that kind:
   - initial: matches `references/schema.json`; `references/example-report.json` is a valid draft.
   - intermediate: matches `references/intermediate-schema.json`;
     `references/example-intermediate-report.json` is a valid draft.
4. Call `save-report-draft` with `reportJson` set to that JSON as a string and `kind` set to
   `nextReport`.
5. Read the result:
   - Success is `{ "ok": true, "versionId": "vN", ... }`. Only say a draft was saved if
     save-report-draft returned ok:true with a versionId; quote that versionId. Otherwise say it was
     NOT saved and why.
   - Failure is `{ "ok": false, "errorCode", "message", "fieldErrors": [{ "field", "problem", "fix" }], "retryable" }`.
     `fieldErrors` names each field with its Annex I number (e.g. `2.9 bcpActivated`) and says how
     to fix it.
     - `retryable: true` (only `SCHEMA_INVALID` with fieldErrors): correct those fields and call
       save-report-draft once more with the corrected JSON, never with the same JSON. If it fails
       again, stop and report the errors to the user.
     - `retryable: false` (every other errorCode): do not call save-report-draft again. Tell the
       user the draft was NOT saved, with the errorCode and the reason. Do not suggest that a draft
       exists.
   - `INITIAL_NOT_SUBMITTED`: the initial notification has not been marked as submitted; tell the user.
   - `{ "ok": true, "duplicate": true, "versionId" }`: the same JSON was already saved less than 60
     seconds ago as that version; no new version was created. Report that versionId and do not
     call save-report-draft again.

## Initial notification fields

Every field is an object `{ "value", "evidenceIds", "status", "note"? }`.

| Key | Annex I | value type | Who fills it |
| --- | --- | --- | --- |
| incidentReferenceCode | 2.1 | string | backend (case record) |
| detectedAt | 2.2 | string | backend (case record) |
| classifiedMajorAt | 2.3 | string | backend (case record) |
| description | 2.4 | string | you |
| classificationCriteria | 2.5 | string[] | backend (case record) |
| geographicalSpread | 2.6 | string[] of ISO 3166-1 alpha-2 country codes in upper case, e.g. `["DE", "FR"]` | you, only if the case's criteria include `geographical-spread`; otherwise leave it out (backend: not applicable) |
| discovery | 2.7 | one of: `IT Security`, `staff`, `internal audit`, `external audit`, `clients`, `financial counterparts`, `third-party provider`, `attacker`, `monitoring systems`, `authority/agency/ law enforcement body`, `other` | you |
| originatesFromThirdParty | 2.8 | boolean | you |
| bcpActivated | 2.9 | boolean | you |
| otherInformation | 2.10 | string | you |

- 2.6: country codes only (`DE`, not `Germany` or `de`), one per affected Member State. Annex II
  makes 2.6 mandatory only "if 'Geographical spread' threshold is met": fill it only when
  `classificationCriteria` includes `geographical-spread` (then it is required); otherwise leave it
  out. A value is rejected: "2.6 applies only when the 'Geographical spread' criterion was met; this
  case was classified on: …. Leave 2.6 empty (not applicable)." `references/example-report.json`
  is a case classified on `geographical-spread`, so it has 2.6.
- 2.7: copy the value exactly as listed (Annex II), including the space in
  `authority/agency/ law enforcement body`. With `other`, add `"otherSpecification"` to the field
  object with a one-sentence description, e.g.
  `{ "value": "other", "otherSpecification": "Reported by a journalist", "evidenceIds": ["E4"], "status": "verified" }`.
  Send `otherSpecification` only with `other`.

The four backend fields (2.1, 2.2, 2.3, 2.5) are optional: omit them. The backend fills them in
from the case record, and overwrites them if you send them; do not compute dates yourself.

## Intermediate report fields

Only these Annex I fields are in the MVP; send no others. The other 3.x fields are shown in the
panel as "Not assessed (outside MVP scope)".

| Key | Annex I | value type (Annex II) | Who fills it |
| --- | --- | --- | --- |
| competentAuthorityReference | 3.1 | string | backend (initial submission record) |
| occurredAt | 3.2 | ISO 8601 UTC string, e.g. `2026-12-10T09:12:00Z` | you |
| recoveredAt | 3.3 | ISO 8601 UTC string | you |
| clientsAffected | 3.4 | integer | you |
| clientsAffectedPercent | 3.5 | number 0-100, at most 1 decimal | you |
| transactionsAffected | 3.9 | integer | you |
| transactionsAffectedPercent | 3.10 | number 0-100, at most 1 decimal | you |
| transactionsValue | 3.11 | number >= 0 (amount in units) | you |
| duration | 3.15 | `DD:HH:MM` | backend (3.3 - 3.2) |
| serviceDowntime | 3.16 | `DD:HH:MM` | you |
| memberStateImpactTypes | 3.18 | list of: `clients`, `financial counterparts`, `branch of the financial entity`, `financial entities within the group carrying out activities in the respective Member State`, `financial market infrastructure`, `third-party providers that may be common to other financial entities` | you |
| memberStateImpactDescription | 3.19 | string | you |
| dataLosses | 3.20 | list of: `availability`, `authenticity`, `integrity`, `confidentiality` | you |
| criticalServicesAffected | 3.22 | string | you |
| incidentTypes | 3.23 | list of: `Cybersecurity-related`, `Process failure`, `System failure`, `External event`, `Payment-related`, `Other (please specify)` | you |
| otherAuthoritiesReported | 3.31 | list of: `Police/Law Enforcement`, `CSIRT`, `Data Protection Authority`, `National Cybersecurity Agency`, `None`, `Other (please specify)` | you |
| temporaryActionsDescription | 3.34 | string | you |

- 3.1 is the regulator reference from the initial submission (`initialSubmission` in
  `get-case-context`); the backend sets it, verified, citing the submission record.
- 3.15 is computed by the backend as 3.3 minus 3.2, only when both are `verified`; otherwise it is
  unknown. Do not compute it yourself.
- 3.1 and 3.15 are optional: omit them (the backend fills them in, and overwrites them if sent).
- Threshold fields for a classification criterion are filled only if that criterion is in the case's classification criteria; otherwise leave them out — the backend marks them not applicable.
  `get-case-context` returns `classificationCriteria` and `notApplicableFields`. 2.6 (initial), 3.18 and 3.19 need
  the 'Geographical spread' criterion (`geographical-spread`), 3.20 needs 'Data losses'
  (`data-losses`). A value in a not-applicable field is rejected; when the criterion was met, the
  field is required. The panel shows them as "Not applicable (criterion not met)"; they are not
  counted as unknown.
- Times: write UTC with a `Z`. If the evidence gives only a clock time, take the date from the
  evidence item's own timestamp (for example the comment title) and say so in `note` with status
  `inferred`.
- Numbers come only from the evidence, stated for that exact thing. Never estimate or compute
  counts, percentages or amounts that the evidence does not state: use `unknown` (numbers are
  fact-only, see below).

## Status rules (enforced by save-report-draft)

- `verified`: the cited evidence states the value. `evidenceIds` has at least one id.
- `inferred`: the value follows from the cited evidence. At least one id and a one-sentence `note`
  with the reasoning.
- `unknown`: `value` is `null` and `evidenceIds` is `[]`.
- `not-applicable`: set only by the backend, for threshold fields whose criterion was not met. Do
  not send it.
- Evidence ids must be ids returned by `get-case-context` (`E1`, `E2`, ...). Any other id is rejected.
- Never invent numbers, countries, providers, times or root causes.

## Fact-only fields (inferenceAllowed: false)

Fields that say whether something happened, was activated or was reported, and every number
(counts, amounts, percentages):

| Field | Annex I |
| --- | --- |
| bcpActivated (business continuity plan activated) | 2.9 |
| memberStateImpactTypes (impact in other Member States) | 3.18 |
| dataLosses (data losses) | 3.20 |
| clientsAffected (number of clients) | 3.4 |
| clientsAffectedPercent (percentage of clients) | 3.5 |
| transactionsAffected (number of transactions) | 3.9 |
| transactionsAffectedPercent (percentage of transactions) | 3.10 |
| transactionsValue (value of transactions) | 3.11 |
| otherAuthoritiesReported (reported to other authorities) | 3.31 |
| temporaryActionsDescription (temporary actions taken or planned) | 3.34 |

- `verified` only when the cited evidence states the fact directly; otherwise `unknown`.
- Never `inferred`: save-report-draft rejects it.
- Never conclude from missing evidence. No mention of a report to the police is not `None` for 3.31;
  no mention of the continuity plan is not `false` for 2.9. Use `unknown` and say whom to ask.
- Each numeric field counts a specific thing (clients, transactions, counterparts, amount). Never reuse a number from one field in another unless the evidence explicitly states it for that thing. Clients ≠ transactions.
  save-report-draft rejects a number used in two quantity fields from the same evidence when that
  evidence names only one of the things (e.g. 48000 as 3.4 clients and 3.9 transactions from a
  comment that only says "transfers": 3.4 counts clients, not transactions).
- A `verified` fact-only field whose `note` reads as an inference ("no evidence", "not mentioned",
  "likely", "implies", "assume", ...) is also rejected.

## missingInformation

A list of strings. For every unknown field, add one entry: the field name with its Annex I number
(for example "Value of affected transactions (Annex I 3.11)"), what is missing, and whom to ask.
One entry per field. The backend adds a generic entry for any unknown field you leave
out, and removes duplicates.
