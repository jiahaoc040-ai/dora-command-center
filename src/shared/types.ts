export type Section<T> = { ok: true; value: T } | { ok: false; error: string };

export interface IncidentInfo {
  key: string;
  summary: string;
  /** Jira datetime string, e.g. 2026-03-10T10:00:00.000+0200 */
  created: string;
  priority: string | null;
  /** customfield_XXXXX if a field named "Major classified at" exists on the issue */
  majorClassifiedFieldId: string | null;
  majorClassifiedAt: string | null;
}

export interface RunbookLink {
  id: string;
  title: string;
  url: string;
}

export interface PanelData {
  incident: Section<IncidentInfo>;
  runbooks: Section<RunbookLink[]>;
}
