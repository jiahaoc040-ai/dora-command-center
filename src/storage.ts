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
  type Drafter,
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
  drafter: Drafter,
): Promise<ReportVersion> {
  const existing = regulatoryCase.reportVersionIds ?? [];
  const versionId = nextVersionId(existing);
  const version = newReportVersion(versionId, body, draftedBy, new Date().toISOString(), drafter);
  const updatedCase: RegulatoryCase = { ...regulatoryCase, reportVersionIds: [...existing, versionId] };
  await kvs
    .transact()
    .set(reportKey(issueKey, versionId), version)
    .set(caseKey(issueKey), updatedCase)
    .execute();
  return version;
}

export async function getReportVersion(issueKey: string, versionId: string): Promise<ReportVersion | null> {
  return (await kvs.get<ReportVersion>(reportKey(issueKey, versionId))) ?? null;
}

/** Writes a reviewed version. Callers only pass versions that were drafts (approved ones are never rewritten). */
export async function putReportVersion(issueKey: string, version: ReportVersion): Promise<void> {
  await kvs.set(reportKey(issueKey, version.versionId), version);
}

/** The newest approved version created before versionId (or before the end, when versionId is omitted). */
export async function previousApproved(
  issueKey: string,
  regulatoryCase: RegulatoryCase,
  versionId?: string,
): Promise<ReportVersion | null> {
  const ids = regulatoryCase.reportVersionIds ?? [];
  const end = versionId === undefined ? ids.length : ids.indexOf(versionId);
  for (let i = end - 1; i >= 0; i--) {
    const v = await getReportVersion(issueKey, ids[i]);
    if (v?.status === 'approved') return v;
  }
  return null;
}

