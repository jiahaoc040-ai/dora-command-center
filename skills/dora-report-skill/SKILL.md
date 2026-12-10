---
name: dora-report-skill
description: Drafts the DORA initial notification (Annex I fields 2.1-2.10) for a major ICT-related incident as JSON, with an evidence-backed status for every field, and saves it with save-report-draft.
allowed-tools: get-case-context save-report-draft
---

# DORA initial notification draft

Use this skill when the user asks to draft, redraft or fix the DORA initial notification for the
incident in context.

## Steps

1. Call `get-case-context`. If `ok` is false, report `message` to the user and stop.
2. Build one JSON object that matches `references/schema.json`. `references/example-report.json`
   shows a complete, valid draft.
3. Call `save-report-draft` with `reportJson` set to that JSON as a string.
4. If the result is `SCHEMA_INVALID`, fix every entry in `errors` and call it again, at most 2 more times.

## Fields

Every field is an object `{ "value", "evidenceIds", "status", "note"? }`.

| Key | Annex I | value type | Who fills it |
| --- | --- | --- | --- |
| incidentReferenceCode | 2.1 | string | backend (case record) |
| detectedAt | 2.2 | string | backend (case record) |
| classifiedMajorAt | 2.3 | string | backend (case record) |
| description | 2.4 | string | you |
| classificationCriteria | 2.5 | string[] | backend (case record) |
| geographicalSpread | 2.6 | string[] (Member States) | you |
| discovery | 2.7 | string | you |
| originatesFromThirdParty | 2.8 | boolean | you |
| bcpActivated | 2.9 | boolean | you |
| otherInformation | 2.10 | string | you |

The backend overwrites the four backend fields from the case record. You may omit them or copy
them from `get-case-context`; do not compute dates yourself.

## Status rules (enforced by save-report-draft)

- `verified`: the cited evidence states the value. `evidenceIds` has at least one id.
- `inferred`: the value follows from the cited evidence. At least one id and a one-sentence `note`
  with the reasoning.
- `unknown`: `value` is `null` and `evidenceIds` is `[]`.
- Evidence ids must be ids returned by `get-case-context` (`E1`, `E2`, ...). Any other id is rejected.
- Never invent numbers, countries, providers, times or root causes.

## missingInformation

A list of strings. For every unknown field, add one entry: the field name with its Annex I number,
what is missing, and whom to ask. The backend adds a generic entry for any unknown field you leave
out, and removes duplicates.
