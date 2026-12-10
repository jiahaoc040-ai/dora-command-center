import React, { useEffect, useState } from 'react';
import ForgeReconciler, {
  Button,
  Checkbox,
  Code,
  Heading,
  Inline,
  Label,
  Link,
  List,
  ListItem,
  Lozenge,
  SectionMessage,
  Spinner,
  Stack,
  Strong,
  Text,
  TextArea,
  Textfield,
  Tooltip,
} from '@forge/react';
import { invoke } from '@forge/bridge';
import { computeDeadlines, formatRemaining, msRemaining } from '../domain/deadlines';
import { parseJiraDateTime } from '../domain/jiraDate';
import { MAJOR_CRITERIA, panelState, type MajorCriterionId } from '../domain/regulatoryCase';
import { REPORT_FIELDS } from '../domain/reportFields';
import type {
  CaseResult,
  Evidence,
  EvidenceRecord,
  EvidenceResult,
  EvidenceSource,
  IncidentInfo,
  FieldStatus,
  PanelData,
  RegulatoryCase,
  ReportField,
  ReportResult,
  ReportVersion,
  RunbookLink,
} from '../shared/types';

const fmtUtc = (d: Date) => `${d.toISOString().slice(0, 16).replace('T', ' ')} UTC`;

/** Re-render every 30s so countdowns move without refetching. */
function useNow(intervalMs = 30_000): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), intervalMs);
    return () => clearInterval(id);
  }, [intervalMs]);
  return now;
}

const Countdown = ({ label, deadline, now, note }: { label: string; deadline: Date; now: Date; note?: string }) => {
  const ms = msRemaining(deadline, now);
  const appearance = ms < 0 ? 'removed' : ms < 4 * 3600_000 ? 'moved' : 'success';
  return (
    <Inline space="space.100" alignBlock="center">
      <Strong>{label}</Strong>
      <Text>{fmtUtc(deadline)}</Text>
      <Lozenge appearance={appearance}>{formatRemaining(ms)}</Lozenge>
      {note ? <Text>({note})</Text> : null}
    </Inline>
  );
};

const Deadlines = ({ regulatoryCase, now }: { regulatoryCase: RegulatoryCase; now: Date }) => {
  const awarenessAt = parseJiraDateTime(regulatoryCase.awarenessAt);
  const classifiedMajorAt = parseJiraDateTime(regulatoryCase.classifiedMajorAt);
  if (!awarenessAt || !classifiedMajorAt) {
    return (
      <SectionMessage appearance="error">
        <Text>
          Cannot parse case timestamps: awarenessAt={regulatoryCase.awarenessAt},
          classifiedMajorAt={regulatoryCase.classifiedMajorAt ?? 'not set'}
        </Text>
      </SectionMessage>
    );
  }
  const r = computeDeadlines({ awarenessAt, classifiedMajorAt });
  return (
    <Stack space="space.100">
      <Countdown label="Initial" deadline={r.initialDeadline} now={now} note={r.initialBoundBy} />
      <Countdown label="Intermediate" deadline={r.intermediateDeadline} now={now} note={r.intermediateBasis} />
      <Countdown label="Final" deadline={r.finalDeadline} now={now} note={r.finalBasis} />
    </Stack>
  );
};

const criterionLabel = (id: MajorCriterionId): string =>
  MAJOR_CRITERIA.find((c) => c.id === id)?.label ?? id;

/**
 * Panel state machine:
 *   no case -> confirm awarenessAt -> Open regulatory case
 *   open, unclassified -> criteria + rationale -> Classify as major
 *   classified -> deadlines + classification record
 */
const RegulatoryCaseSection = ({
  incident,
  regulatoryCase,
  now,
  onCaseChange,
}: {
  incident: IncidentInfo;
  regulatoryCase: RegulatoryCase | null;
  now: Date;
  onCaseChange: (regulatoryCase: RegulatoryCase) => void;
}) => {
  const state = panelState(regulatoryCase);
  const [awarenessInput, setAwarenessInput] = useState<string | null>(null);
  const [criteria, setCriteria] = useState<MajorCriterionId[]>([]);
  const [rationale, setRationale] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Default awareness to the issue creation time, shown as editable ISO UTC.
  const defaultAwareness = parseJiraDateTime(incident.created)?.toISOString() ?? incident.created;
  const awarenessValue = awarenessInput ?? defaultAwareness;

  const run = async (call: () => Promise<CaseResult>) => {
    setBusy(true);
    setError(null);
    try {
      const result = await call();
      if (result.ok) {
        onCaseChange(result.value);
      } else {
        setError(result.error);
      }
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  const toggleCriterion = (id: MajorCriterionId, checked: boolean) =>
    setCriteria((prev) => (checked ? [...prev, id] : prev.filter((c) => c !== id)));

  return (
    <Stack space="space.150">
      {error ? (
        <SectionMessage appearance="error">
          <Text>{error}</Text>
        </SectionMessage>
      ) : null}

      {state === 'no-case' ? (
        <Stack space="space.100">
          <Text>No regulatory case has been opened for this incident yet.</Text>
          <Label labelFor="awareness-at">Awareness time (UTC, ISO 8601)</Label>
          <Textfield
            id="awareness-at"
            name="awarenessAt"
            value={awarenessValue}
            onChange={(e) => setAwarenessInput(String(e.target.value ?? ''))}
          />
          <Button
            appearance="primary"
            isDisabled={busy}
            onClick={() =>
              run(() => invoke<CaseResult>('openRegulatoryCase', { awarenessAt: awarenessValue }) as Promise<CaseResult>)
            }
          >
            Open regulatory case
          </Button>
        </Stack>
      ) : null}

      {state === 'open' && regulatoryCase ? (
        <Stack space="space.100">
          <Text>
            Case {regulatoryCase.entityIncidentCode} opened. Awareness:{' '}
            {fmtUtc(new Date(regulatoryCase.awarenessAt))}. Not classified as major yet.
          </Text>
          <Text>Select the DORA major-incident criteria that apply:</Text>
          {MAJOR_CRITERIA.map((criterion) => (
            <Checkbox
              key={criterion.id}
              label={criterion.label}
              value={criterion.id}
              isChecked={criteria.includes(criterion.id)}
              onChange={(e) => toggleCriterion(criterion.id, e.target.checked === true)}
            />
          ))}
          <Label labelFor="classification-rationale">Rationale</Label>
          <TextArea
            id="classification-rationale"
            name="rationale"
            value={rationale}
            placeholder="Why is this a major ICT-related incident?"
            onChange={(e) => setRationale(String(e.target.value ?? ''))}
          />
          <Button
            appearance="primary"
            isDisabled={busy || criteria.length === 0 || rationale.trim() === ''}
            onClick={() =>
              run(() => invoke<CaseResult>('classifyAsMajor', { criteria, rationale }) as Promise<CaseResult>)
            }
          >
            Classify as major
          </Button>
        </Stack>
      ) : null}

      {state === 'classified' && regulatoryCase?.classification ? (
        <Stack space="space.100">
          <Text>
            Case {regulatoryCase.entityIncidentCode} classified as major at{' '}
            {fmtUtc(new Date(regulatoryCase.classification.decidedAt))} by{' '}
            {regulatoryCase.classification.decidedBy}.
          </Text>
          <Text>
            Criteria: {regulatoryCase.classification.criteria.map(criterionLabel).join('; ')}
          </Text>
          <Text>Rationale: {regulatoryCase.classification.rationale}</Text>
          <Heading size="small">DORA deadlines</Heading>
          <Deadlines regulatoryCase={regulatoryCase} now={now} />
        </Stack>
      ) : null}
    </Stack>
  );
};

const SOURCE_LABEL: Record<EvidenceSource, { text: string; appearance: 'default' | 'inprogress' | 'new' | 'success' }> = {
  'jira-issue': { text: 'Incident', appearance: 'inprogress' },
  'jira-comment': { text: 'Comment', appearance: 'default' },
  'jira-linked-issue': { text: 'Linked issue', appearance: 'new' },
  'confluence-page': { text: 'Confluence', appearance: 'success' },
};

/** Display-only shortening so title and hash stay on one line; the stored title is unchanged. */
const TITLE_DISPLAY_CHARS = 72;
const shorten = (s: string, max = TITLE_DISPLAY_CHARS) => {
  const chars = Array.from(s);
  return chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : s;
};

const STATUS_APPEARANCE = (status: string): 'success' | 'inprogress' | 'default' =>
  /done|closed|resolved|complete/i.test(status) ? 'success' : /progress|review|waiting/i.test(status) ? 'inprogress' : 'default';

/**
 * One evidence item: id, source, title link, status (linked issues) and hash
 * on one line; the excerpt is collapsed behind a toggle.
 */
const EvidenceRow = ({ evidence: e }: { evidence: Evidence }) => {
  const [open, setOpen] = useState(false);
  const shown = shorten(e.title);
  const title = e.url ? (
    <Link href={e.url} openNewTab>
      {shown}
    </Link>
  ) : (
    <Text>{shown}</Text>
  );
  return (
    <Stack space="space.050">
      <Inline space="space.100" alignBlock="center">
        <Strong>{e.id}</Strong>
        <Lozenge appearance={SOURCE_LABEL[e.source].appearance}>{SOURCE_LABEL[e.source].text}</Lozenge>
        {shown !== e.title ? <Tooltip content={e.title}>{title}</Tooltip> : title}
        {e.status ? <Lozenge appearance={STATUS_APPEARANCE(e.status)}>{e.status}</Lozenge> : null}
        <Code>{e.contentHash.slice(0, 8)}</Code>
        {e.excerpt ? (
          <Button appearance="subtle" spacing="compact" onClick={() => setOpen(!open)}>
            {open ? 'Hide excerpt' : 'Show excerpt'}
          </Button>
        ) : null}
      </Inline>
      {open && e.excerpt ? <Text>{e.excerpt}</Text> : null}
    </Stack>
  );
};

/**
 * Evidence Registry, shown once the case is classified as major:
 *   not collected -> Collect evidence
 *   collected     -> list + Refresh evidence (overwrites, new collectedAt)
 * Sources that failed are shown as warnings; the rest is still kept.
 */
const EvidenceSection = ({
  evidence,
  onEvidenceChange,
}: {
  evidence: EvidenceRecord | null;
  onEvidenceChange: (record: EvidenceRecord) => void;
}) => {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastDurationMs, setLastDurationMs] = useState<number | null>(null);

  const collect = async () => {
    setBusy(true);
    setError(null);
    try {
      const result = (await invoke<EvidenceResult>('collectEvidence')) as EvidenceResult;
      if (result.ok) {
        onEvidenceChange(result.value);
        setLastDurationMs(result.durationMs);
      } else {
        setError(result.error);
      }
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Stack space="space.100">
      {error ? (
        <SectionMessage appearance="error" title="Evidence collection failed">
          <Text>{error}</Text>
        </SectionMessage>
      ) : null}

      {evidence === null ? (
        <Stack space="space.100">
          <Text>No evidence has been collected for this incident yet.</Text>
          <Inline space="space.100" alignBlock="center">
            <Button appearance="primary" isDisabled={busy} onClick={collect}>
              Collect evidence
            </Button>
            {busy ? <Spinner size="small" label="Collecting evidence" /> : null}
          </Inline>
        </Stack>
      ) : (
        <Stack space="space.100">
          <Text>
            <Strong>
              Evidence ({evidence.items.length} items, collected at {fmtUtc(new Date(evidence.collectedAt))})
            </Strong>
            {lastDurationMs !== null ? ` in ${(lastDurationMs / 1000).toFixed(1)} s` : ''}
          </Text>

          {evidence.warnings.length > 0 ? (
            <SectionMessage appearance="warning" title="Some sources could not be collected">
              <List type="unordered">
                {evidence.warnings.map((w, i) => (
                  <ListItem key={`${w.source}-${w.ref ?? ''}-${i}`}>
                    <Text>
                      {SOURCE_LABEL[w.source].text}
                      {w.ref ? ` ${w.ref}` : ''}: {w.message}
                    </Text>
                  </ListItem>
                ))}
              </List>
            </SectionMessage>
          ) : null}

          {evidence.items.map((e) => (
            <EvidenceRow key={e.id} evidence={e} />
          ))}

          <Inline space="space.100" alignBlock="center">
            <Button isDisabled={busy} onClick={collect}>
              Refresh evidence
            </Button>
            {busy ? <Spinner size="small" label="Refreshing evidence" /> : null}
          </Inline>
        </Stack>
      )}
    </Stack>
  );
};

const FIELD_STATUS_APPEARANCE: Record<FieldStatus, 'success' | 'moved' | 'default'> = {
  verified: 'success',
  inferred: 'moved',
  unknown: 'default',
};

const fieldValueText = (key: string, value: ReportField<unknown>['value']): string => {
  if (value === null || value === undefined) return '—';
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (Array.isArray(value)) {
    const items = key === 'classificationCriteria' ? value.map((v) => criterionLabel(v as MajorCriterionId)) : value;
    return items.length > 0 ? items.join('; ') : '—';
  }
  return String(value);
};

/** Cited evidence ids, each linking to the evidence source with its title as tooltip. */
const EvidenceRefs = ({ ids, evidence }: { ids: string[]; evidence: Evidence[] }) => (
  <Inline space="space.050" alignBlock="center">
    {ids.map((id) => {
      const e = evidence.find((x) => x.id === id);
      if (!e?.url) return <Code key={id}>{id}</Code>;
      return (
        <Tooltip key={id} content={e.title}>
          <Link href={e.url} openNewTab>
            {id}
          </Link>
        </Tooltip>
      );
    })}
  </Inline>
);

/**
 * Regulatory report, shown once evidence is collected:
 *   no draft -> how to draft with Rovo, or Generate skeleton (no AI)
 *   draft    -> Annex I fields with status, cited evidence and missing information
 */
const ReportSection = ({
  report,
  evidence,
  onReportChange,
}: {
  report: ReportVersion | null;
  evidence: Evidence[];
  onReportChange: (version: ReportVersion | null) => void;
}) => {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async (name: 'generateSkeleton' | 'getReport') => {
    setBusy(true);
    setError(null);
    try {
      const result = (await invoke<ReportResult>(name)) as ReportResult;
      if (result.ok) onReportChange(result.value);
      else setError(result.error);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  const reload = (
    <Inline space="space.100" alignBlock="center">
      <Button isDisabled={busy} onClick={() => run('getReport')}>
        Reload report
      </Button>
      {busy ? <Spinner size="small" label="Loading report" /> : null}
    </Inline>
  );

  return (
    <Stack space="space.100">
      {error ? (
        <SectionMessage appearance="error" title="Report action failed">
          <Text>{error}</Text>
        </SectionMessage>
      ) : null}

      {report === null ? (
        <Stack space="space.100">
          <Text>
            Open Rovo → DORA Reporting Officer → "Draft the DORA initial notification", then reload. Without Rovo,
            generate a skeleton: fields that can be determined from the case are filled, the rest are marked unknown.
          </Text>
          <Inline space="space.100" alignBlock="center">
            <Button isDisabled={busy} onClick={() => run('generateSkeleton')}>
              Generate skeleton
            </Button>
            <Button appearance="subtle" isDisabled={busy} onClick={() => run('getReport')}>
              Reload report
            </Button>
            {busy ? <Spinner size="small" label="Working" /> : null}
          </Inline>
        </Stack>
      ) : (
        <Stack space="space.150">
          <Text>
            <Strong>Initial notification {report.versionId}</Strong> ({report.status}, drafted by {report.draftedBy}{' '}
            at {fmtUtc(new Date(report.createdAt))})
          </Text>
          {REPORT_FIELDS.map(({ key, label, annex }) => {
            const field = report.body[key] as ReportField<unknown>;
            return (
              <Stack key={key} space="space.050">
                <Inline space="space.100" alignBlock="center">
                  <Strong>
                    {annex} {label}
                  </Strong>
                  <Lozenge appearance={FIELD_STATUS_APPEARANCE[field.status]}>{field.status}</Lozenge>
                  {field.evidenceIds.length > 0 ? <EvidenceRefs ids={field.evidenceIds} evidence={evidence} /> : null}
                </Inline>
                <Text>{fieldValueText(key, field.value)}</Text>
                {field.status === 'inferred' && field.note ? <Text>Inference: {field.note}</Text> : null}
              </Stack>
            );
          })}
          {report.body.missingInformation.length > 0 ? (
            <SectionMessage appearance="warning" title="Missing information">
              <List type="unordered">
                {report.body.missingInformation.map((m, i) => (
                  <ListItem key={i}>
                    <Text>{m}</Text>
                  </ListItem>
                ))}
              </List>
            </SectionMessage>
          ) : null}
          {reload}
        </Stack>
      )}
    </Stack>
  );
};

const Runbooks = ({ runbooks }: { runbooks: RunbookLink[] }) =>
  runbooks.length === 0 ? (
    <Text>No pages with "Runbook" in the title in the configured space.</Text>
  ) : (
    <List type="unordered">
      {runbooks.map((r) => (
        <ListItem key={r.id}>
          <Link href={r.url} openNewTab>
            {r.title}
          </Link>
        </ListItem>
      ))}
    </List>
  );

const ErrorBox = ({ title, error }: { title: string; error: string }) => (
  <SectionMessage appearance="error" title={title}>
    <Text>{error}</Text>
  </SectionMessage>
);

const App = () => {
  const [data, setData] = useState<PanelData | null>(null);
  const [fatal, setFatal] = useState<string | null>(null);
  const now = useNow();

  useEffect(() => {
    invoke<PanelData>('getPanelData')
      // Without the metadata option, invoke resolves to the resolver's return value itself.
      .then((r) => setData(r as PanelData))
      .catch((e: unknown) => setFatal(String(e)));
  }, []);

  if (fatal) return <ErrorBox title="Resolver call failed" error={fatal} />;
  if (!data) return <Spinner label="Loading incident" />;

  const { incident, regulatoryCase, runbooks, evidence, report } = data;
  const classified = regulatoryCase.ok && panelState(regulatoryCase.value) === 'classified';
  return (
    <Stack space="space.200">
      <Heading size="small">Incident</Heading>
      {incident.ok ? (
        <Stack space="space.050">
          <Text>
            <Strong>{incident.value.key}</Strong> {incident.value.summary}
          </Text>
          <Text>Priority: {incident.value.priority ?? 'none'}</Text>
          <Text>Created: {incident.value.created}</Text>
        </Stack>
      ) : (
        <ErrorBox title="Could not read the issue" error={incident.error} />
      )}

      <Heading size="small">Regulatory case</Heading>
      {incident.ok && regulatoryCase.ok ? (
        <RegulatoryCaseSection
          incident={incident.value}
          regulatoryCase={regulatoryCase.value}
          now={now}
          onCaseChange={(updated) =>
            setData((prev) => (prev ? { ...prev, regulatoryCase: { ok: true, value: updated } } : prev))
          }
        />
      ) : (
        <ErrorBox
          title="Could not read the regulatory case"
          error={regulatoryCase.ok ? 'Incident unavailable.' : regulatoryCase.error}
        />
      )}

      {classified ? (
        <>
          <Heading size="small">Evidence registry</Heading>
          {evidence.ok ? (
            <EvidenceSection
              evidence={evidence.value}
              onEvidenceChange={(record) =>
                setData((prev) => (prev ? { ...prev, evidence: { ok: true, value: record } } : prev))
              }
            />
          ) : (
            <ErrorBox title="Could not read stored evidence" error={evidence.error} />
          )}
          {evidence.ok && evidence.value && evidence.value.items.length > 0 ? (
            <>
              <Heading size="small">Regulatory report</Heading>
              {report.ok ? (
                <ReportSection
                  report={report.value}
                  evidence={evidence.value.items}
                  onReportChange={(version) =>
                    setData((prev) => (prev ? { ...prev, report: { ok: true, value: version } } : prev))
                  }
                />
              ) : (
                <ErrorBox title="Could not read the report" error={report.error} />
              )}
            </>
          ) : null}
        </>
      ) : null}

      <Heading size="small">Runbooks</Heading>
      {runbooks.ok ? <Runbooks runbooks={runbooks.value} /> : <ErrorBox title="Could not read Confluence" error={runbooks.error} />}
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
