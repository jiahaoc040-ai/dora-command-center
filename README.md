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
Adding the `storage:app` scope requires reinstalling/upgrading the app on the site
(`forge install --upgrade -p jira --site <you>.atlassian.net`) before KVS calls succeed.

## Layout

| Path | What |
|---|---|
| `manifest.yml` | issue panel, resolver, scopes, Jira + Confluence compatibility |
| `src/index.ts` | function entry (`index.handler`) |
| `src/resolvers/index.ts` | `getPanelData`, `openRegulatoryCase`, `classifyAsMajor`: Jira issue, KVS case, Confluence CQL search |
| `src/frontend/index.tsx` | UI Kit panel (case state machine) |
| `src/domain/deadlines.ts` | pure deadline engine (UTC) |
| `src/domain/regulatoryCase.ts` | pure case lifecycle: open -> classify as major, validation |
| `src/domain/jiraDate.ts` | parser for Jira's `+0200` offset format |
| `src/shared/types.ts` | types shared by resolver and frontend |
