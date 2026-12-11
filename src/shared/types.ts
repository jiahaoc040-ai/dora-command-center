import type { ReportingCalendarConfig } from '../domain/deadlines';
import type { RegulatoryCase } from '../domain/regulatoryCase';
// Type-only: evidence.ts uses node:crypto, which must not reach the UI Kit bundle.
import type { Evidence, EvidenceRecord, EvidenceSource, EvidenceWarning } from '../domain/evidence';
import type { FieldStatus, InitialNotification, ReportField, ReportReview, ReportStatus, ReportVersion, VersionKinds } from '../domain/reportFields';
import type { VerifyOutcome } from '../domain/certificate';

export type { RegulatoryCase, Evidence, EvidenceRecord, EvidenceSource, EvidenceWarning };
export type { FieldStatus, InitialNotification, ReportField, ReportReview, ReportStatus, ReportVersion, VerifyOutcome };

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
  /** Newest approved version (its certificate), null when none is approved. */
  approvedReport: Section<ReportVersion | null>;
  /** Entity time zone for display (ENTITY_TIMEZONE, default Europe/Berlin). */
  timeZone: string;
  /** Weekend / bank holiday calendar for the deadlines (Art. 5(4)-(6) of Delegated Regulation (EU) 2025/301). */
  calendar: ReportingCalendarConfig;
  /** accountId -> display name, for the ids that could be resolved. */
  people: Record<string, string>;
  /** versionId -> kind of every report version, for "Intermediate report v1" labels. */
  versionKinds: VersionKinds;
}

/** Result of getReport (null: no draft yet) and generateSkeleton (always a version). */
export type ReportResult = Section<ReportVersion | null>;

/** Result of the open/classify mutations; the frontend merges it into PanelData. */
/** people: display name of the decider after classification. */
export type CaseResult =
  | { ok: true; value: RegulatoryCase; people?: Record<string, string> }
  | { ok: false; error: string };

/** Result of collectEvidence. durationMs is the resolver's own timing, not stored. */
export type EvidenceResult =
  | { ok: true; value: EvidenceRecord; durationMs: number }
  | { ok: false; error: string };

/** approveReport / requestReportChanges: the updated version, names for its people, and a non-fatal warning. */
export type ApproveResult =
  | { ok: true; value: ReportVersion; people: Record<string, string>; warning?: string }
  | { ok: false; error: string; errorCode?: 'FORBIDDEN' };

export type VerifyResult = Section<VerifyOutcome>;

/** submitReport: the case with the new submission, names for its people, and a non-fatal warning. */
export type SubmitResult =
  | { ok: true; value: RegulatoryCase; people: Record<string, string>; warning?: string }
  | { ok: false; error: string; errorCode?: 'FORBIDDEN' };

/** getReportHistory: every version of the case in version order, with names for their people. */
export type HistoryResult =
  | { ok: true; value: ReportVersion[]; people: Record<string, string> }
  | { ok: false; error: string };

/** getDemoOptions: where the demo would be created and whether Confluence pages can be added. */
export type DemoOptions = Section<{
  projectKey: string;
  /** Demo incident already created in this project. */
  existingIssueKey: string | null;
  confluence:
    | { available: true; spaces: Array<{ id: string; key: string; name: string }> }
    | { available: false; reason: string };
}>;

/**
 * loadDemoScenario: the demo incident (existing: it was created before), notices
 * (e.g. a Confluence page reused) and non-fatal problems.
 */
export type DemoResult = Section<{ issueKey: string; existing: boolean; notices: string[]; warnings: string[] }>;

