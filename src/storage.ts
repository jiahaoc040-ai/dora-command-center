/**
 * KVS access shared by the panel resolvers and the Rovo actions.
 * Keys: case:{issueKey}, evidence:{issueKey}, report:{issueKey}:{versionId},
 * lastsave:{issueKey}:{accountId} (save-report-draft duplicate check).
 */
import { randomUUID } from 'node:crypto';
import { kvs } from '@forge/kvs';
import { evidenceKey, isEvidenceRecord, repairStoredUrls, type EvidenceRecord } from './domain/evidence';
import { caseKey, isRegulatoryCase, type RegulatoryCase } from './domain/regulatoryCase';
import {
  newReportVersion,
  nextVersionId,
  reportKey,
  type Drafter,
  type DraftedBy,
  type ReportBody,
  type ReportKind,
  type ReportVersion,
} from './domain/report';
import type { Section } from './shared/types';
import type { LastSave } from './domain/agentContext';
import type { VersionKinds } from './domain/reportFields';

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

export const CONCURRENT_UPDATE_MESSAGE =
  'The regulatory case was changed by someone else at the same moment and this change was not saved. Try again.';

/**
 * Read-modify-write of the case with optimistic concurrency.
 *
 * KVS transactions cannot check a plain key's current value (transact().check
 * works on Custom Entities only), so each write stamps the case with a random
 * `writeId`. The write uses returnValue: 'PREVIOUS', which returns the value it
 * replaced: if that is not the state this change was based on (another
 * writeId), another write landed in between and was overwritten, so the change
 * is applied again on top of it (one retry). If that also races, the value it
 * replaced is put back and an error is returned.
 *
 * Limit: this detects and repairs a lost update after the fact; a reader can
 * see the overwritten state for the moment between the two writes.
 *
 * mutate may be called twice and must only depend on its argument (it returns
 * an error to refuse the change).
 */
export async function updateCase(
  issueKey: string,
  mutate: (current: RegulatoryCase) => Section<RegulatoryCase>,
): Promise<Section<RegulatoryCase>> {
  const read = await getRegulatoryCase(issueKey);
  if (!read.ok) return read;
  if (!read.value) return { ok: false, error: `No regulatory case is open for ${issueKey}` };
  let base: RegulatoryCase = read.value;
  // writeId of the value this write expects to replace.
  let expected = base.writeId;
  for (let attempt = 0; attempt < 2; attempt++) {
    const next = mutate(base);
    if (!next.ok) return next;
    const written: RegulatoryCase = { ...next.value, writeId: randomUUID() };
    const replaced = await kvs.set<RegulatoryCase, unknown>(caseKey(issueKey), written, {
      keyPolicy: 'OVERRIDE',
      returnValue: 'PREVIOUS',
    });
    const previous = replaced?.value;
    if (isRegulatoryCase(previous) && previous.writeId === expected) return { ok: true, value: written };
    if (!isRegulatoryCase(previous)) {
      // The case was deleted or replaced by something else meanwhile: undo this write.
      if (previous === undefined) await kvs.delete(caseKey(issueKey));
      else await kvs.set(caseKey(issueKey), previous);
      return { ok: false, error: CONCURRENT_UPDATE_MESSAGE };
    }
    if (attempt === 1) {
      await kvs.set(caseKey(issueKey), previous);
      return { ok: false, error: CONCURRENT_UPDATE_MESSAGE };
    }
    // Re-apply the change on top of the other write; the next write replaces our own first one.
    base = previous;
    expected = written.writeId;
  }
  return { ok: false, error: CONCURRENT_UPDATE_MESSAGE };
}

/**
 * Stores a validated body as a new draft version: the version id is claimed
 * on the case first (updateCase, so a concurrent submission or draft is not
 * overwritten and two drafts never get the same id), then the version is written.
 */
export async function saveReportVersion(
  issueKey: string,
  body: ReportBody,
  draftedBy: DraftedBy,
  drafter: Drafter,
): Promise<ReportVersion> {
  let versionId = '';
  const updated = await updateCase(issueKey, (c) => {
    const existing = c.reportVersionIds ?? [];
    versionId = nextVersionId(existing);
    return { ok: true, value: { ...c, reportVersionIds: [...existing, versionId] } };
  });
  if (!updated.ok) throw new Error(updated.error);
  const version = newReportVersion(versionId, body, draftedBy, new Date().toISOString(), drafter);
  await kvs.set(reportKey(issueKey, versionId), version);
  return version;
}

export async function getReportVersion(issueKey: string, versionId: string): Promise<ReportVersion | null> {
  return (await kvs.get<ReportVersion>(reportKey(issueKey, versionId))) ?? null;
}

/** Writes a reviewed version. Callers only pass versions that were drafts (approved ones are never rewritten). */
export async function putReportVersion(issueKey: string, version: ReportVersion): Promise<void> {
  await kvs.set(reportKey(issueKey, version.versionId), version);
}

/** versionId -> kind of every stored version of the case, for the per-kind display numbers. */
export async function getVersionKinds(issueKey: string, regulatoryCase: RegulatoryCase | null): Promise<VersionKinds> {
  const ids = regulatoryCase?.reportVersionIds ?? [];
  const versions = await Promise.all(ids.map((id) => getReportVersion(issueKey, id)));
  return Object.fromEntries(versions.flatMap((v) => (v ? [[v.versionId, v.kind]] : [])));
}

/**
 * The newest approved version created before versionId (or before the end,
 * when versionId is omitted), of any kind: the hash chain runs across kinds.
 * With `kind`, only versions of that kind count.
 */
export async function previousApproved(
  issueKey: string,
  regulatoryCase: RegulatoryCase,
  versionId?: string,
  kind?: ReportKind,
): Promise<ReportVersion | null> {
  const ids = regulatoryCase.reportVersionIds ?? [];
  const end = versionId === undefined ? ids.length : ids.indexOf(versionId);
  for (let i = end - 1; i >= 0; i--) {
    const v = await getReportVersion(issueKey, ids[i]);
    if (v?.status === 'approved' && (kind === undefined || v.kind === kind)) return v;
  }
  return null;
}


const lastSaveKey = (issueKey: string, accountId: string) => `lastsave:${issueKey}:${accountId}`;

/** The user's last save-report-draft call on the issue (content hash and time). */
export async function getLastSave(issueKey: string, accountId: string): Promise<LastSave | null> {
  return (await kvs.get<LastSave>(lastSaveKey(issueKey, accountId))) ?? null;
}

/** Records a call; the TTL only cleans up, the check compares `at` (expired values may still be read). */
export async function setLastSave(issueKey: string, accountId: string, last: LastSave): Promise<void> {
  await kvs.set(lastSaveKey(issueKey, accountId), last, { ttl: { value: 1, unit: 'HOURS' } });
}
