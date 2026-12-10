import type { RegulatoryCase } from '../domain/regulatoryCase';

export type { RegulatoryCase };

export type Section<T> = { ok: true; value: T } | { ok: false; error: string };

export interface IncidentInfo {
  key: string;
  summary: string;
  /** Jira datetime string, e.g. 2026-03-10T10:00:00.000+0200 */
  created: string;
  priority: string | null;
}

export interface RunbookLink {
  id: string;
  title: string;
  url: string;
}

export interface PanelData {
  incident: Section<IncidentInfo>;
  /** null when no regulatory case has been opened for the issue yet. */
  regulatoryCase: Section<RegulatoryCase | null>;
  runbooks: Section<RunbookLink[]>;
}

/** Result of the open/classify mutations; the frontend merges it into PanelData. */
export type CaseResult = Section<RegulatoryCase>;
