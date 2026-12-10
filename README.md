# DORA Command Center

A Forge app (UI Kit, TypeScript) with one `jira:issuePanel` and one resolver. The panel shows:
- the JSM incident's summary, created time, and priority
- the regulatory case for the incident, stored in Forge KVS under `case:{issueKey}`:
  1. no case yet: confirm the awareness time (defaults to issue creation, editable) and
     click **Open regulatory case**
  2. case open: tick the DORA major-incident criteria that apply, write a rationale, and
     click **Classify as major** (`decidedBy` is the resolver context accountId, never a
     frontend-supplied value)
  3. classified: countdowns to the DORA initial, intermediate and final report deadlines
- the pages in one Confluence space whose title contains "Runbook"
- once classified as major, the **Evidence registry** (KVS key `evidence:{issueKey}`):
  **Collect evidence** snapshots the incident (summary + description), each comment,
  each linked issue (key, summary, status, description), and the Confluence pages in
  `RUNBOOK_SPACE_KEY` relevant to the incident (title, URL, search excerpt). Each item gets an
  id (E1, E2...), a 500-character excerpt (expandable in the panel) and a SHA-256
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
  - Limits: 50 comments, 20 linked issues, 10 + 5 pages (worst case ~155 KiB of the
    240 KiB KVS value limit).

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
```

Open an incident, click the app button above Activity, and approve the
"Allow access" prompt the first time (the resolver calls the APIs with `asUser()`).
Adding a scope (`storage:app` on Day 2, `read:space:confluence` on Day 3.1) is a major
version change: deploy with `forge deploy --approve MAJOR_VERSION_RULE`, then upgrade the
installation (`forge install --upgrade -p jira --site <you>.atlassian.net`).

## Layout

| Path | What |
|---|---|
| `manifest.yml` | issue panel, resolver, scopes, Jira + Confluence compatibility |
| `src/index.ts` | function entry (`index.handler`) |
| `src/resolvers/index.ts` | `getPanelData`, `openRegulatoryCase`, `classifyAsMajor`, `collectEvidence`: fetch + KVS only |
| `src/frontend/index.tsx` | UI Kit panel (case state machine) |
| `src/domain/deadlines.ts` | pure deadline engine (UTC) |
| `src/domain/regulatoryCase.ts` | pure case lifecycle: open -> classify as major, validation |
| `src/domain/evidence.ts` | pure evidence builder: API responses -> `Evidence[]` + warnings, SHA-256 |
| `src/domain/adf.ts` | Atlassian Document Format -> plain text |
| `src/domain/keywords.ts` | keyword extraction and relevance CQL for Confluence evidence |
| `src/resolvers/collectEvidence.test.ts` | resolver wiring test with Forge APIs mocked |
| `src/domain/jiraDate.ts` | parser for Jira's `+0200` offset format |
| `src/shared/types.ts` | types shared by resolver and frontend |
