/**
 * KVS access shared by the panel resolvers and the Rovo actions.
 * Keys: case:{issueKey}, evidence:{issueKey}, report:{issueKey}:{versionId}.
 */
import { kvs } from '@forge/kvs';
import { evidenceKey, isEvidenceRecord, repairStoredUrls, type EvidenceRecord } from './domain/evidence';
import { caseKey, isRegulatoryCase, type RegulatoryCase } from './domain/regulatoryCase';
import {
  newReportVersion,
  nextVersionId,
  reportKey,
  type DraftedBy,
  type InitialNotification,
  type ReportVersion,
} from './domain/report';
import type { Section } from './shared/types';

export async function getRegulatoryCase(issueKey: string): Promise<Section<RegulatoryCase | null>> {
  const stored = await kvs.get<unknown>(caseKey(issueKey));
  if (stored === undefined || stored === null) return { ok: true, value: null };
  if (!isRegulatoryCase(stored)) {
    return { ok: false, error: `Stored regulatory case for ${issueKey} has an unexpected shape` };
  }
  return { ok: true, value: stored };
}

export async function getEvidence(issueKey: string): Promise<Section<EvidenceRecord | null>> {
  const stored = await kvs.get<unknown>(evidenceKey(issueKey));
  if (stored === undefined || stored === null) return { ok: true, value: null };
  if (!isEvidenceRecord(stored)) {
    return { ok: false, error: `Stored evidence for ${issueKey} has an unexpected shape` };
  }
  // Records from before site-relative URLs linked to api.atlassian.com (404):
  // repair the links on read. Titles, excerpts and hashes are left as captured.
  return { ok: true, value: repairStoredUrls(stored, issueKey) };
}

/** The newest report version, or null when none has been saved. */
export async function getLatestReport(
  issueKey: string,
  regulatoryCase: RegulatoryCase | null,
): Promise<Section<ReportVersion | null>> {
  const latest = regulatoryCase?.reportVersionIds?.at(-1);
  if (!latest) return { ok: true, value: null };
  const stored = await kvs.get<ReportVersion>(reportKey(issueKey, latest));
  if (!stored) return { ok: false, error: `Report version ${latest} for ${issueKey} is missing from storage` };
  return { ok: true, value: stored };
}

/**
 * Stores a validated body as a new draft version and appends its id to the
 * case, in one KVS transaction.
 */
export async function saveReportVersion(
  issueKey: string,
  regulatoryCase: RegulatoryCase,
  body: InitialNotification,
  draftedBy: DraftedBy,
  createdBy?: string,
): Promise<ReportVersion> {
  const existing = regulatoryCase.reportVersionIds ?? [];
  const versionId = nextVersionId(existing);
  const version = newReportVersion(versionId, body, draftedBy, new Date().toISOString(), createdBy);
  const updatedCase: RegulatoryCase = { ...regulatoryCase, reportVersionIds: [...existing, versionId] };
  await kvs
    .transact()
    .set(reportKey(issueKey, versionId), version)
    .set(caseKey(issueKey), updatedCase)
    .execute();
  return version;
}
