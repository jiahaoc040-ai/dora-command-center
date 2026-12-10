# DORA Command Center: technical spike

A Forge app (UI Kit, TypeScript) with one `jira:issuePanel` and one resolver. The panel shows:
- the JSM incident's summary, created time, priority, and "Major classified at" field
- countdowns to the DORA initial, intermediate and final report deadlines
- the pages in one Confluence space whose title contains "Runbook"

## Run on your machine

Requires a Forge account and a developer site with both Jira Service Management and Confluence.

```bash
npm install -g @forge/cli@latest
forge login
npm install
npm test                       # deadline engine, no Atlassian account needed
forge register dora-command-center   # replaces the placeholder app.id in manifest.yml
forge lint
forge deploy
forge variables set RUNBOOK_SPACE_KEY OPS   # your space key, then deploy again
forge deploy
forge install -p jira --site <you>.atlassian.net          # required app: Jira, first
forge install -p confluence --site <you>.atlassian.net    # optional app: Confluence
```

In Jira, create a "Date Time Picker" custom field named exactly `Major classified at` and add it to the
incident screen. Open an incident, click the app button above Activity, and approve the
"Allow access" prompt the first time (the resolver calls the APIs with `asUser()`).

## Layout

| Path | What |
|---|---|
| `manifest.yml` | issue panel, resolver, scopes, Jira + Confluence compatibility |
| `src/index.ts` | function entry (`index.handler`) |
| `src/resolvers/index.ts` | `getPanelData`: Jira issue + Confluence CQL search |
| `src/frontend/index.tsx` | UI Kit panel |
| `src/domain/deadlines.ts` | pure deadline engine (UTC) |
| `src/domain/jiraDate.ts` | parser for Jira's `+0200` offset format |
| `src/shared/types.ts` | types shared by resolver and frontend |
