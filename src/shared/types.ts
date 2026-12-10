import type { RegulatoryCase } from '../domain/regulatoryCase';
// Type-only: evidence.ts uses node:crypto, which must not reach the UI Kit bundle.
import type { Evidence, EvidenceRecord, EvidenceSource, EvidenceWarning } from '../domain/evidence';
import type { FieldStatus, InitialNotification, ReportField, ReportVersion } from '../domain/report';

export type { RegulatoryCase, Evidence, EvidenceRecord, EvidenceSource, EvidenceWarning };
export type { FieldStatus, InitialNotification, ReportField, ReportVersion };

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
  /** null when evidence has not been collected for the issue yet. */
  evidence: Section<EvidenceRecord | null>;
  /** Latest regulatory report version, null when none has been drafted. */
  report: Section<ReportVersion | null>;
}

/** Result of getReport (null: no draft yet) and generateSkeleton (always a version). */
export type ReportResult = Section<ReportVersion | null>;

/** Result of the open/classify mutations; the frontend merges it into PanelData. */
export type CaseResult = Section<RegulatoryCase>;

/** Result of collectEvidence. durationMs is the resolver's own timing, not stored. */
export type EvidenceResult =
  | { ok: true; value: EvidenceRecord; durationMs: number }
  | { ok: false; error: string };
