import React, { createContext, useContext, useEffect, useState } from 'react';
import ForgeReconciler, {
  Box,
  Button,
  Checkbox,
  Code,
  DatePicker,
  ErrorMessage,
  Heading,
  Icon,
  Inline,
  Label,
  Link,
  List,
  ListItem,
  Lozenge,
  ProgressTracker,
  Select,
  SectionMessage,
  Spinner,
  Stack,
  Text,
  TextArea,
  Textfield,
  TimePicker,
  Tooltip,
  xcss,
} from '@forge/react';
import { invoke, showFlag } from '@forge/bridge';
import {
  deadlineState,
  formatAdjustment,
  formatOverdue,
  formatRemaining,
  resolveReportingCalendarConfig,
  type DeadlineAdjustment,
  type DeadlineBasis,
  type DeadlineResult,
  type ReportingCalendarConfig,
  INITIAL_BOUND_TEXT,
} from '../domain/deadlines';
import { holidayCalendar } from '../domain/holidays';
import {
  caseDeadlines,
  deadlineFor,
  defaultSubmissionTime,
  draftKind,
  firstSubmission,
  isSubmittedLate,
  nextReport,
  stageProgress,
  REGULATOR_REFERENCE_MAX,
  REGULATOR_REFERENCE_REQUIRED_MESSAGE,
  submissionFor,
  submissionNeedsLateReason,
  type Submission,
} from '../domain/submission';
import { parseJiraDateTime } from '../domain/jiraDate';
import {
  ART_8_1_ERROR,
  ART_9_5_B_LABEL,
  MAJOR_CRITERIA,
  meetsArt81,
  panelState,
  type MajorCriterionId,
} from '../domain/regulatoryCase';
import {
  backendSourceText,
  DURATION_FIELD_KEYS,
  durationText,
  fieldOf,
  INTERMEDIATE_ANNEX,
  isCountryCodeList,
  isFactOnly,
  NOT_APPLICABLE_TEXT,
  NOT_IN_MVP_TEXT,
  REPORT_FIELDS,
  REPORT_KIND_LABEL,
  statusCounts,
  TIME_FIELD_KEYS,
  valueWithSpecification,
  kindVersionNumber,
  type ReportKind,
  type VersionKinds,
} from '../domain/reportFields';
import { EDIT_PERMISSION_MESSAGE, FOUR_EYES_MESSAGE, LATE_REASON_MIN } from '../domain/approval';
import {
  approvedChain,
  chainSummary,
  defaultComparePair,
  diffReports,
  historyStatus,
  isLongChange,
  preview,
  shortHash,
} from '../domain/diff';
import { DEFAULT_TIME_ZONE, utcFromDateAndTime } from '../domain/time';
import type {
  CaseResult,
  DemoOptions,
  DemoResult,
  Evidence,
  EvidenceRecord,
  EvidenceResult,
  EvidenceSource,
  IncidentInfo,
  FieldStatus,
  HistoryResult,
  PanelData,
  RegulatoryCase,
  ReportField,
  ReportResult,
  ReportVersion,
  SubmitResult,
  ApproveResult,
  VerifyResult,
} from '../shared/types';

/** Entity time zone, deadline calendar, accountId -> name and versionId -> kind, from getPanelData. */
const Display = createContext<{
  timeZone: string;
  calendar: ReportingCalendarConfig;
  people: Record<string, string>;
  versionKinds: VersionKinds;
}>({
  timeZone: DEFAULT_TIME_ZONE,
  calendar: resolveReportingCalendarConfig({}),
  people: {},
  versionKinds: {},
});
/** "Initial v1" / "Intermediate v1": per-kind number; the stored versionId is unchanged. */
const displayVersionLabel = (v: { versionId: string; kind: ReportKind }, kinds: VersionKinds): string => {
  const kind = v.kind === 'initial' ? 'Initial' : 'Intermediate';
  return `${kind} v${kindVersionNumber(v.versionId, v.kind, kinds)}`;
};

const useVersionLabel = () => {
  const { versionKinds } = useContext(Display);
  return (v: { versionId: string; kind: ReportKind }) => displayVersionLabel(v, versionKinds);
};
const toDate = (t: Date | string | undefined | null): Date | null => {
  if (t == null || t === '') return null;
  if (t instanceof Date) return Number.isNaN(t.getTime()) ? null : t;
  const parsed = parseJiraDateTime(t) ?? new Date(t);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
};

const utcStamp = (d: Date): string => {
  const iso = d.toISOString();
  return `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`;
};

const localStamp = (d: Date, timeZone: string): string => {
  if (timeZone === 'UTC' || timeZone === 'Etc/UTC') return utcStamp(d);
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
      timeZoneName: 'short',
    })
      .formatToParts(d)
      .map((p) => [p.type, p.value]),
  );
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute} ${parts.timeZoneName}`;
};

/** UTC on the page; entity local time (Europe/Berlin by default) in a tooltip. */
const Timestamp = ({
  value,
  timeOnly = false,
  color,
}: {
  value: Date | string | undefined | null;
  timeOnly?: boolean;
  color?: 'color.text.subtle';
}) => {
  const { timeZone } = useContext(Display);
  const d = toDate(value);
  if (!d) return <Text color={color}>—</Text>;
  const label = timeOnly ? `${d.toISOString().slice(11, 16)} UTC` : utcStamp(d);
  return (
    <Tooltip content={localStamp(d, timeZone)}>
      <Text color={color}>{label}</Text>
    </Tooltip>
  );
};

/** UTC string for places that cannot host a Tooltip (diff values, previews). */
const useFmt = () => (t: Date | string | undefined | null) => {
  const d = toDate(t);
  return d ? utcStamp(d) : t ? String(t) : '—';
};

const pluralize = (n: number, singular: string, plural: string): string => (n === 1 ? singular : plural);

const Bold = ({ children }: { children: React.ReactNode }) => (
  <Text as="span" weight="bold">
    {children}
  </Text>
);
/** Display name, falling back to the accountId when the user API could not resolve it. */
const useName = () => {
  const { people } = useContext(Display);
  return (accountId: string | undefined) => (accountId ? (people[accountId] ?? accountId) : 'unknown');
};

/** Preview line under a UTC input: the converted time, or why it is invalid. */
const TimePreview = ({ iso }: { iso: string | null }) => {
  const fmt = useFmt();
  const d = iso ? parseJiraDateTime(iso) : null;
  return <Text>{d ? `= ${fmt(d)}` : 'Not a valid UTC timestamp'}</Text>;
};

/** Re-render every 30s so countdowns move without refetching. */
function useNow(intervalMs = 30_000): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), intervalMs);
    return () => clearInterval(id);
  }, [intervalMs]);
  return now;
}

const hoursMinutes = (ms: number): string => {
  const totalMin = Math.floor(Math.abs(ms) / 60_000);
  return `${Math.floor(totalMin / 60)}h ${totalMin % 60}m`;
};

const BASIS_TEXT: Record<DeadlineBasis, string> = {
  submitted: 'based on actual submission',
  projected: 'projected — previous report not yet submitted',
};

const deadlineNameCol = xcss({ minWidth: 'size.1000' });

const remainingAppearance = (remainingMs: number): 'default' | 'moved' | 'removed' =>
  remainingMs < 24 * 3600_000 ? 'moved' : 'default';

/**
 * One deadline row: countdown while pending, red "Overdue by Xh Ym" once it
 * has passed without an approved report, "Approved" once approved.
 */
const DeadlineRow = ({
  label,
  deadline,
  now,
  basis,
  labelHint,
  approvedAt,
  submittedAt,
  adjustment,
}: {
  label: string;
  deadline: Date;
  now: Date;
  basis?: DeadlineBasis;
  /** Extra explanation on the row label (e.g. which initial bound applied). */
  labelHint?: string;
  approvedAt?: Date | null;
  submittedAt?: Date | null;
  /** Set when the time limit fell on a weekend day or bank holiday (Art. 5(4)). */
  adjustment?: DeadlineAdjustment;
}) => {
  const { timeZone } = useContext(Display);
  const state = deadlineState(deadline, now, approvedAt, submittedAt);
  const name = labelHint ? (
    <Tooltip content={labelHint}>
      <Bold>{label}</Bold>
    </Tooltip>
  ) : (
    <Bold>{label}</Bold>
  );
  const submittedClock =
    submittedAt instanceof Date ? `${submittedAt.toISOString().slice(11, 16)} UTC` : null;
  const deltaMs = submittedAt instanceof Date ? submittedAt.getTime() - deadline.getTime() : null;
  return (
    <Inline space="space.100" alignBlock="start">
      <Box xcss={deadlineNameCol}>{name}</Box>
      <Stack space="space.050">
        <Inline space="space.100" alignBlock="center" shouldWrap>
          <Timestamp value={deadline} />
          {state.kind === 'submitted' ? (
            <VersionStatus status={state.late ? 'submitted-late' : 'submitted'} />
          ) : state.kind === 'approved' ? (
            <VersionStatus status="approved" />
          ) : state.kind === 'overdue' ? (
            <Lozenge appearance="removed" isBold maxWidth={400}>
              {formatOverdue(state.overdueMs)}
            </Lozenge>
          ) : (
            <Lozenge appearance={remainingAppearance(state.remainingMs)} maxWidth={400}>
              {formatRemaining(state.remainingMs)}
            </Lozenge>
          )}
        </Inline>
        {basis ? (
          <Tooltip
            content={
              basis === 'submitted'
                ? 'Counted from the previous report’s recorded submission time.'
                : 'Previous report has not been submitted yet; this deadline is projected.'
            }
          >
            <Text color="color.text.subtle">{BASIS_TEXT[basis]}</Text>
          </Tooltip>
        ) : null}
        {state.kind === 'submitted' && submittedClock && deltaMs !== null ? (
          state.late ? (
            <Inline space="space.100" alignBlock="center">
              <Text color="color.text.subtle">submitted {submittedClock}</Text>
              <Lozenge appearance="removed">{hoursMinutes(deltaMs)} late</Lozenge>
            </Inline>
          ) : (
            <Text color="color.text.subtle">
              submitted {submittedClock} · {hoursMinutes(deltaMs)} early
            </Text>
          )
        ) : null}
        {adjustment ? (
          <Inline space="space.100" alignBlock="center" shouldWrap>
            <Lozenge appearance={adjustment.extendedTo ? 'inprogress' : 'default'}>
              {adjustment.extendedTo ? 'Extended: weekend / bank holiday' : 'Not extended'}
            </Lozenge>
            <Text color="color.text.subtle">{formatAdjustment(adjustment, timeZone)}</Text>
          </Inline>
        ) : null}
      </Stack>
    </Inline>
  );
};

const Deadlines = ({
  regulatoryCase,
  now,
  approvedReport,
}: {
  regulatoryCase: RegulatoryCase;
  now: Date;
  /** The newest approved version, if any. */
  approvedReport?: ReportVersion | null;
}) => {
  const { calendar } = useContext(Display);
  // Intermediate = first initial submission + 72h, final = latest intermediate submission + 1 month, once recorded;
  // extended to noon of the next working day where Art. 5(4) applies.
  const r = caseDeadlines(regulatoryCase, calendar);
  if (!r) {
    return (
      <SectionMessage appearance="error">
        <Text>
          Cannot parse case timestamps: awarenessAt={regulatoryCase.awarenessAt},
          classifiedMajorAt={regulatoryCase.classifiedMajorAt ?? 'not set'}
        </Text>
      </SectionMessage>
    );
  }
  const calendarWarning = holidayCalendar(calendar).warning;
  const approvedAt = (kind: ReportKind) =>
    approvedReport?.kind === kind && approvedReport.approvedAt ? new Date(approvedReport.approvedAt) : null;
  const submittedAt = (kind: ReportKind) => {
    const first = firstSubmission(regulatoryCase.submissions, kind);
    return first ? new Date(first.submittedAt) : null;
  };
  return (
    <Stack space="space.100">
      <DeadlineRow
        label="Initial"
        deadline={r.initialDeadline}
        now={now}
        labelHint={INITIAL_BOUND_TEXT[r.initialBoundBy]}
        approvedAt={approvedAt('initial')}
        submittedAt={submittedAt('initial')}
        adjustment={r.adjustments.initial}
      />
      <DeadlineRow
        label="Intermediate"
        deadline={r.intermediateDeadline}
        now={now}
        basis={r.intermediateBasis}
        approvedAt={approvedAt('intermediate')}
        submittedAt={submittedAt('intermediate')}
        adjustment={r.adjustments.intermediate}
      />
      <DeadlineRow
        label="Final"
        deadline={r.finalDeadline}
        now={now}
        basis={r.finalBasis}
        adjustment={r.adjustments.final}
      />
      {calendarWarning ? <Text color="color.text.warning">{calendarWarning}</Text> : null}
    </Stack>
  );
};

/**
 * "Load NovaBank demo scenario": creates a demo incident with related issues,
 * timeline comments and (optionally) Confluence pages in this project, with
 * its case opened, classified and evidence collected.
 */
const DemoLoader = () => {
  const [options, setOptions] = useState<DemoOptions | null>(null);
  const [spaceId, setSpaceId] = useState<string>('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<DemoResult | null>(null);

  const loadOptions = async () => {
    setBusy(true);
    try {
      setOptions((await invoke<DemoOptions>('getDemoOptions')) as DemoOptions);
    } catch (e) {
      setOptions({ ok: false, error: String(e) });
    } finally {
      setBusy(false);
    }
  };
  const create = async () => {
    setBusy(true);
    try {
      setResult((await invoke<DemoResult>('loadDemoScenario', spaceId ? { spaceId } : {})) as DemoResult);
    } catch (e) {
      setResult({ ok: false, error: String(e) });
    } finally {
      setBusy(false);
    }
  };

  const openLink = (key: string) => (
    <Link href={`/browse/${key}`} openNewTab={false}>
      Open the demo incident {key} →
    </Link>
  );

  if (result?.ok) {
    return (
      <SectionMessage appearance={result.value.warnings.length ? 'warning' : 'success'} title="NovaBank demo scenario">
        <Stack space="space.100">
          <Text>
            {result.value.existing
              ? 'A demo incident already exists in this project; nothing new was created.'
              : 'Demo incident created: case opened, classified as major and evidence collected.'}
          </Text>
          {result.value.notices.map((n, i) => (
            <SectionMessage key={`n${i}`} appearance="information">
              <Text>{n}</Text>
            </SectionMessage>
          ))}
          {result.value.warnings.map((w, i) => (
            <Text key={i}>{w}</Text>
          ))}
          {openLink(result.value.issueKey)}
        </Stack>
      </SectionMessage>
    );
  }

  return (
    <Stack space="space.100">
      {!options ? (
        <Inline space="space.100" alignBlock="center">
          <Button isDisabled={busy} onClick={loadOptions}>
            Load NovaBank demo scenario
          </Button>
          {busy ? <Spinner size="small" label="Checking project" /> : null}
        </Inline>
      ) : null}
      {options && !options.ok ? <Text>Demo scenario unavailable: {options.error}</Text> : null}
      {options?.ok && options.value.existingIssueKey ? (
        <Stack space="space.050">
          <Text>A NovaBank demo incident already exists in {options.value.projectKey}.</Text>
          {openLink(options.value.existingIssueKey)}
        </Stack>
      ) : null}
      {options?.ok && !options.value.existingIssueKey ? (
        <SectionMessage appearance="information" title="NovaBank demo scenario">
          <Stack space="space.100">
            <Text>
              Creates in project {options.value.projectKey}: an incident, 3 related issues and 4 timeline comments
              (alert 105 min ago, classified major 80 min ago), then opens the case, classifies it and collects
              evidence.
            </Text>
            {options.value.confluence.available ? (
              <Stack space="space.050">
                <Label labelFor="demo-space">Confluence space for the Runbook, Service Overview and Policy pages</Label>
                <Select
                  id="demo-space"
                  placeholder="Do not create Confluence pages"
                  isClearable
                  options={options.value.confluence.spaces.map((sp) => ({ label: `${sp.name} (${sp.key})`, value: sp.id }))}
                  onChange={(o: { value?: string } | null) => setSpaceId(o?.value ?? '')}
                />
              </Stack>
            ) : (
              <Text>
                Confluence is not available to this app ({options.value.confluence.reason}); the Confluence pages
                are skipped.
              </Text>
            )}
            <Inline space="space.100" alignBlock="center">
              <Button appearance="primary" isDisabled={busy} onClick={create}>
                Create demo incident
              </Button>
              {busy ? <Spinner size="small" label="Creating the demo scenario" /> : null}
            </Inline>
            {result && !result.ok ? <Text>Could not load the demo scenario: {result.error}</Text> : null}
          </Stack>
        </SectionMessage>
      ) : null}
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
  onCaseChange,
}: {
  incident: IncidentInfo;
  regulatoryCase: RegulatoryCase | null;
  onCaseChange: (regulatoryCase: RegulatoryCase, people?: Record<string, string>) => void;
}) => {
  const state = panelState(regulatoryCase);
  const [awarenessInput, setAwarenessInput] = useState<string | null>(null);
  const [criteria, setCriteria] = useState<MajorCriterionId[]>([]);
  const [dataLossesArt95b, setDataLossesArt95b] = useState(false);
  const [rationale, setRationale] = useState('');
  // Classification time, entered as UTC date + time; defaults to now.
  const [classifiedDate, setClassifiedDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [classifiedTime, setClassifiedTime] = useState(() => new Date().toISOString().slice(11, 16));
  const classifiedMajorAt = utcFromDateAndTime(classifiedDate, classifiedTime);
  const fmt = useFmt();
  const name = useName();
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
        onCaseChange(result.value, result.people);
      } else {
        setError(result.error);
      }
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  const toggleCriterion = (id: MajorCriterionId, checked: boolean) => {
    if (id === 'data-losses' && !checked) setDataLossesArt95b(false);
    setCriteria((prev) => (checked ? [...prev, id] : prev.filter((c) => c !== id)));
  };
  const isMajor = meetsArt81(criteria, dataLossesArt95b);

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
          <TimePreview iso={awarenessValue} />
          <Button
            appearance="primary"
            isDisabled={busy}
            onClick={() =>
              run(() => invoke<CaseResult>('openRegulatoryCase', { awarenessAt: awarenessValue }) as Promise<CaseResult>)
            }
          >
            Open regulatory case
          </Button>
          <DemoLoader />
        </Stack>
      ) : null}

      {state === 'open' && regulatoryCase ? (
        <Stack space="space.100">
          <Text>
            Case {regulatoryCase.entityIncidentCode} opened. Awareness: {fmt(regulatoryCase.awarenessAt)}. Not
            classified as major yet.
          </Text>
          <Text>Select the DORA major-incident criteria that apply:</Text>
          {MAJOR_CRITERIA.map((criterion) => (
            <React.Fragment key={criterion.id}>
              <Checkbox
                label={criterion.label}
                value={criterion.id}
                isChecked={criteria.includes(criterion.id)}
                onChange={(e) => toggleCriterion(criterion.id, e.target.checked === true)}
              />
              {criterion.id === 'data-losses' ? (
                <Box xcss={xcss({ paddingInlineStart: 'space.300' })}>
                  <Checkbox
                    label={ART_9_5_B_LABEL}
                    value="data-losses-art-9-5-b"
                    isChecked={dataLossesArt95b}
                    isDisabled={!criteria.includes('data-losses')}
                    onChange={(e) => setDataLossesArt95b(e.target.checked === true)}
                  />
                </Box>
              ) : null}
            </React.Fragment>
          ))}
          {criteria.length > 0 && !isMajor ? (
            <SectionMessage appearance="warning">
              <Text>{ART_8_1_ERROR}</Text>
            </SectionMessage>
          ) : null}
          <Label labelFor="classification-rationale">Rationale</Label>
          <TextArea
            id="classification-rationale"
            name="rationale"
            value={rationale}
            placeholder="Why is this a major ICT-related incident?"
            onChange={(e) => setRationale(String(e.target.value ?? ''))}
          />
          <Label labelFor="classified-date">Classified as major at (UTC)</Label>
          <Inline space="space.100" alignBlock="center">
            <DatePicker
              id="classified-date"
              value={classifiedDate}
              dateFormat="YYYY-MM-DD"
              onChange={(v) => setClassifiedDate(String(v ?? ''))}
            />
            <TimePicker
              id="classified-time"
              value={classifiedTime}
              timeIsEditable
              timeFormat="HH:mm"
              onChange={(v) => setClassifiedTime(String(v ?? ''))}
            />
            <Text>UTC</Text>
          </Inline>
          <TimePreview iso={classifiedMajorAt} />
          <Text>Not before the awareness time and not in the future.</Text>
          <Button
            appearance="primary"
            isDisabled={busy || !isMajor || rationale.trim() === '' || classifiedMajorAt === null}
            onClick={() =>
              run(
                () =>
                  invoke<CaseResult>('classifyAsMajor', {
                    criteria,
                    dataLossesArt95b: criteria.includes('data-losses') && dataLossesArt95b,
                    rationale,
                    classifiedMajorAt,
                  }) as Promise<CaseResult>,
              )
            }
          >
            Classify as major
          </Button>
        </Stack>
      ) : null}

      {state === 'classified' && regulatoryCase?.classification ? (
        <Stack space="space.100">
          <Text>
            Case {regulatoryCase.entityIncidentCode}. Aware at {fmt(regulatoryCase.awarenessAt)}.
          </Text>
          <Text>
            Classified as major at {fmt(regulatoryCase.classifiedMajorAt)} by{' '}
            <Bold>{name(regulatoryCase.classification.decidedBy)}</Bold> (recorded{' '}
            {fmt(regulatoryCase.classification.decidedAt)}).
          </Text>
          <Text>
            Criteria: {regulatoryCase.classification.criteria.map(criterionLabel).join('; ')}
          </Text>
          <Text>Rationale: {regulatoryCase.classification.rationale}</Text>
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

const firstSentence = (text: string): string => {
  const m = text.match(/^[^.!?\n]+[.!?]?/);
  return (m?.[0] ?? text).trim();
};

/** Stored comment titles: "Comment by {author} · posted {YYYY-MM-DD HH:MM UTC (HH:MM CET)}". */
const COMMENT_META =
  /^Comment by .+? · posted \d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC(?: \([^)]+\))?\s*[—–-]?\s*/i;

const stripCommentMeta = (text: string): string => text.replace(COMMENT_META, '').trim();

const commentPostedIso = (title: string): string | null => {
  const m = /posted (\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}) UTC/.exec(title);
  return m ? `${m[1]}T${m[2]}:00.000Z` : null;
};

const commentSentence = (e: Evidence): string => {
  const body = stripCommentMeta(e.excerpt || '');
  return body ? shorten(firstSentence(body), 60) : '';
};

const STATUS_CATEGORY_LABEL: Record<string, string> = {
  new: 'To Do',
  indeterminate: 'In Progress',
  done: 'Done',
};

const evidenceStatusLabel = (e: Evidence): string | null => {
  const extra = e as Evidence & { statusCategory?: { key?: string } | string };
  const key = typeof extra.statusCategory === 'string' ? extra.statusCategory : extra.statusCategory?.key;
  if (key && STATUS_CATEGORY_LABEL[key]) return STATUS_CATEGORY_LABEL[key];
  return e.status ?? null;
};

/**
 * One evidence item on two wrapping lines so nothing is clipped by the panel edge.
 * The E-id toggles the excerpt; the source URL is a separate link.
 */
const EvidenceRow = ({ evidence: e }: { evidence: Evidence }) => {
  const [open, setOpen] = useState(false);
  const canToggle = Boolean(e.excerpt);
  const statusLabel = evidenceStatusLabel(e);
  const postedAt = e.source === 'jira-comment' ? commentPostedIso(e.title) : null;
  const when = postedAt ?? e.capturedAt;
  const sentence = e.source === 'jira-comment' ? commentSentence(e) : null;
  const title = e.source === 'jira-comment' ? null : e.title;
  const shownTitle = title ? shorten(title) : null;
  return (
    <Inline space="space.100" alignBlock="start" shouldWrap>
      <Button
        appearance="subtle"
        spacing="compact"
        onClick={() => {
          if (canToggle) setOpen((v) => !v);
        }}
      >
        {e.id}
      </Button>
      <Lozenge appearance={SOURCE_LABEL[e.source].appearance} maxWidth={400}>
        {SOURCE_LABEL[e.source].text}
      </Lozenge>
      <Stack space="space.050">
        <Inline space="space.100" alignBlock="center" shouldWrap>
          {e.source === 'jira-comment' ? (
            <Text>Comment{sentence ? ` — ${sentence}` : ''}</Text>
          ) : shownTitle !== title && title ? (
            <Tooltip content={title}>
              <Text>{shownTitle}</Text>
            </Tooltip>
          ) : (
            <Text>{shownTitle}</Text>
          )}
          {e.url ? (
            <Tooltip content="Open source">
              <Link href={e.url} openNewTab>
                <Icon glyph="shortcut" label="Open source" size="small" />
              </Link>
            </Tooltip>
          ) : null}
        </Inline>
        <Inline space="space.100" alignBlock="center" shouldWrap>
          {statusLabel ? <Text color="color.text.subtle">{statusLabel}</Text> : null}
          <Text color="color.text.subtle">hash {e.contentHash.slice(0, 8)}</Text>
          {e.source === 'jira-comment' && postedAt ? (
            <Inline space="space.050" alignBlock="center">
              <Text color="color.text.subtle">posted</Text>
              <Timestamp value={postedAt} timeOnly color="color.text.subtle" />
            </Inline>
          ) : when ? (
            <Timestamp value={when} color="color.text.subtle" />
          ) : null}
        </Inline>
        {open && e.excerpt ? <Text>{e.excerpt}</Text> : null}
      </Stack>
    </Inline>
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
  const [expanded, setExpanded] = useState(false);
  const fmt = useFmt();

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
          <Inline space="space.100" alignBlock="center">
            <Heading size="small">Evidence (not collected yet)</Heading>
            <Button appearance="primary" isDisabled={busy} onClick={collect}>
              Collect evidence
            </Button>
            {busy ? <Spinner size="small" label="Collecting evidence" /> : null}
          </Inline>
          <Text>No evidence has been collected for this incident yet.</Text>
        </Stack>
      ) : (
        <Stack space="space.100">
          <Inline space="space.100" alignBlock="center">
            <Heading size="small">
              Evidence ({evidence.items.length} {evidence.items.length === 1 ? 'item' : 'items'})
            </Heading>
            <Button appearance="default" onClick={() => setExpanded((v) => !v)}>
              {expanded ? 'Hide' : 'Show'}
            </Button>
            <Button isDisabled={busy} onClick={collect}>
              Refresh evidence
            </Button>
            {busy ? <Spinner size="small" label="Refreshing evidence" /> : null}
          </Inline>
          <Text>
            Collected at {fmt(evidence.collectedAt)}
            {lastDurationMs !== null ? ` in ${(lastDurationMs / 1000).toFixed(1)} s` : ''}
          </Text>

          {expanded ? (
            <Stack space="space.100">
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
            </Stack>
          ) : null}
        </Stack>
      )}
    </Stack>
  );
};

type FieldStatusDisplay = FieldStatus | 'not-assessed';

const FIELD_STATUS_UI: Record<FieldStatusDisplay, { text: string; appearance: 'success' | 'moved' | 'default' }> = {
  verified: { text: 'Verified', appearance: 'success' },
  inferred: { text: 'Inferred', appearance: 'moved' },
  unknown: { text: 'Unknown', appearance: 'default' },
  'not-applicable': { text: 'Not applicable', appearance: 'default' },
  'not-assessed': { text: 'Not assessed', appearance: 'default' },
};

const FieldStatusBadge = ({ status }: { status: FieldStatusDisplay }) => (
  <Inline>
    <Lozenge appearance={FIELD_STATUS_UI[status].appearance}>{FIELD_STATUS_UI[status].text}</Lozenge>
  </Inline>
);

const fieldValueText = (
  key: string,
  value: ReportField<unknown>['value'],
  fmt: (t: string) => string,
): string => {
  if (value === null || value === undefined) return '—';
  if (TIME_FIELD_KEYS.has(key) && typeof value === 'string') return fmt(value);
  if (DURATION_FIELD_KEYS.has(key) && typeof value === 'string') return durationText(value);
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (typeof value === 'number') return key.endsWith('Percent') ? `${value} %` : value.toLocaleString('en-US');
  if (Array.isArray(value)) {
    const items = key === 'classificationCriteria' ? value.map((v) => criterionLabel(v as MajorCriterionId)) : value;
    if (items.length === 0) return '—';
    return items.join(isCountryCodeList(items) ? ', ' : '; ');
  }
  return String(value);
};

const missingNoteFor = (
  annex: string,
  label: string,
  key: string,
  missing: readonly string[],
): string | undefined => {
  const byNumber = new RegExp(`annex i ${annex.replace('.', '\\.')}(?![0-9])`, 'i');
  return missing.find((m) => {
    const l = m.toLowerCase();
    return l.includes(key.toLowerCase()) || l.includes(label.toLowerCase()) || byNumber.test(l);
  });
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

const VERSION_STATUS_UI: Record<string, { text: string; appearance: 'default' | 'moved' | 'inprogress' | 'success' | 'removed' }> = {
  draft: { text: 'Draft', appearance: 'default' },
  'changes-requested': { text: 'Changes requested', appearance: 'moved' },
  superseded: { text: 'Superseded', appearance: 'default' },
  approved: { text: 'Approved', appearance: 'inprogress' },
  submitted: { text: 'Submitted', appearance: 'success' },
  'submitted-late': { text: 'Submitted late', appearance: 'removed' },
};

/** Shared version-status lozenge. Unknown backend values keep their raw text. */
const VersionStatus = ({ status }: { status: string }) => {
  const mapped = VERSION_STATUS_UI[status] ?? { text: status, appearance: 'default' as const };
  return (
    <Lozenge appearance={mapped.appearance} maxWidth={400}>
      {mapped.text}
    </Lozenge>
  );
};

/**
 * Annex I fields with status, cited evidence and inference notes, then missing
 * information. Intermediate reports list every Annex I field 3.1-3.35; those
 * outside the MVP are shown as not assessed.
 */
const FactOnlyNote = () => (
  <Text color="color.text.subtle">Fact-only — cannot be inferred</Text>
);

const NotAssessedField = ({
  annex,
  label,
  factOnly,
}: {
  annex: string;
  label: string;
  factOnly: boolean;
}) => (
  <Stack space="space.050">
    <Bold>
      {annex} {label}
    </Bold>
    <FieldStatusBadge status="not-assessed" />
    <Text>{NOT_IN_MVP_TEXT}</Text>
    {factOnly ? <FactOnlyNote /> : null}
  </Stack>
);

const ReportBody = ({
  report,
  evidence,
  versionStatus,
}: {
  report: ReportVersion;
  evidence: Evidence[];
  versionStatus: string;
}) => {
  const fmt = useFmt();
  const { versionKinds } = useContext(Display);
  const [showOutOfScope, setShowOutOfScope] = useState(false);
  const entries: ReadonlyArray<{ key?: string; label: string; annex: string; inferenceAllowed?: false }> =
    report.kind === 'intermediate' ? INTERMEDIATE_ANNEX : REPORT_FIELDS;
  const unknownAnnexes = entries
    .filter((entry) => entry.key && fieldOf(report.body, entry.key).status === 'unknown')
    .map((entry) => entry.annex);
  const inScope = entries.filter((entry) => entry.key);
  const outOfScope = entries.filter((entry) => !entry.key);
  return (
  <Stack space="space.150">
    {unknownAnnexes.length > 0 ? (
      versionStatus === 'draft' || versionStatus === 'changes-requested' ? (
        <SectionMessage
          appearance="warning"
          title={`${unknownAnnexes.length} ${pluralize(unknownAnnexes.length, 'field needs', 'fields need')} input before approval`}
        >
          <Text>Fields: {unknownAnnexes.join(', ')}</Text>
        </SectionMessage>
      ) : (
        <SectionMessage appearance="information">
          <Text>
            {versionStatus === 'approved' ? 'Approved' : 'Submitted'} with {unknownAnnexes.length}{' '}
            {pluralize(unknownAnnexes.length, 'field', 'fields')} still unknown: {unknownAnnexes.join(', ')}. Complete{' '}
            {pluralize(unknownAnnexes.length, 'it', 'them')} in the next report.
          </Text>
        </SectionMessage>
      )
    ) : null}
    {inScope.map((entry) => {
      const { key, label, annex } = entry;
      if (!key) return null;
      const field = fieldOf(report.body, key);
      if (field.status === 'not-applicable') {
        return (
          <Stack key={key} space="space.050">
            <Bold>
              {annex} {label}
            </Bold>
            <FieldStatusBadge status="not-applicable" />
            <Text color="color.text.subtlest">{NOT_APPLICABLE_TEXT}</Text>
          </Stack>
        );
      }
      // Prefer the resolver helper; fall back to the Annex I system-field list when it is silent.
      const source =
        backendSourceText(report.kind, key, field, versionKinds) ??
        (report.kind === 'initial' && ['incidentReferenceCode', 'detectedAt', 'classifiedMajorAt', 'classificationCriteria'].includes(key)
          ? 'Source: regulatory case record'
          : report.kind === 'intermediate' && ['competentAuthorityReference', 'duration'].includes(key)
            ? 'Source: regulatory case record'
            : null);
      const unknownNote =
        field.status === 'unknown'
          ? (missingNoteFor(annex, label, key, report.body.missingInformation) ?? 'Needs input — no evidence found')
          : null;
      const valueText =
        field.status === 'unknown' && unknownNote
          ? unknownNote.startsWith('Needs input')
            ? unknownNote
            : `Needs input: ${unknownNote}`
          : fieldValueText(key, valueWithSpecification(field) as ReportField<unknown>['value'], fmt);
      return (
        <Stack key={key} space="space.050">
          <Bold>
            {annex} {label}
          </Bold>
          <FieldStatusBadge status={field.status} />
          {field.status !== 'unknown' &&
          TIME_FIELD_KEYS.has(key) &&
          typeof field.value === 'string' &&
          field.value ? (
            <Timestamp value={field.value} />
          ) : (
            <Text>{valueText}</Text>
          )}
          {isFactOnly(entry) ? <FactOnlyNote /> : null}
          {field.status === 'inferred' && field.note ? (
            <Text color="color.text.subtle">Inferred from: {field.note}</Text>
          ) : null}
          {source ? (
            <Text color="color.text.subtle">{source}</Text>
          ) : field.evidenceIds.length > 0 ? (
            <EvidenceRefs ids={field.evidenceIds} evidence={evidence} />
          ) : null}
        </Stack>
      );
    })}
    {outOfScope.length > 0 ? (
      <Stack space="space.100">
        <Inline space="space.100" alignBlock="center">
          <Heading size="small">
            {outOfScope.length} {pluralize(outOfScope.length, 'field', 'fields')} outside MVP scope
          </Heading>
          <Button appearance="default" onClick={() => setShowOutOfScope((v) => !v)}>
            {showOutOfScope ? 'Hide' : 'Show'}
          </Button>
        </Inline>
        {showOutOfScope
          ? outOfScope.map((entry) => (
              <NotAssessedField
                key={entry.annex}
                annex={entry.annex}
                label={entry.label}
                factOnly={isFactOnly(entry)}
              />
            ))
          : null}
      </Stack>
    ) : null}
  </Stack>
  );
};

/**
 * Certificate of an approved version, with Verify integrity: the resolver
 * re-reads the version from KVS and recomputes the SHA-256.
 */
/** Where the late reason comes from: the submission record, else the approval. */
const lateReasonText = (submission: Submission, approvalReason: string | undefined): string =>
  submission.lateSubmissionReason
    ? `Reason (from submission): ${submission.lateSubmissionReason}`
    : `Reason (from approval): ${approvalReason ?? 'none recorded'}`;

/** Submission recorded for a version: who, when, reference, hash, and late flag with the approval's late reason. */
const SubmissionInfo = ({ submission, late, lateReason }: { submission: Submission; late: boolean; lateReason?: string }) => {
  const name = useName();
  const fmt = useFmt();
  return (
    <Stack space="space.050">
      <Text>
        Submitted to the regulator by {name(submission.submittedBy)} at {fmt(submission.submittedAt)} · Reference:{' '}
        {submission.regulatorReference} · Submission hash: {submission.submissionHash}
      </Text>
      {late ? <Text>{lateReasonText(submission, lateReason)}</Text> : null}
    </Stack>
  );
};

/** Mark as submitted: regulator reference (required) and submission time (UTC, default now). */
const SubmitForm = ({
  report,
  submissions,
  deadlines,
  onSubmitted,
}: {
  report: ReportVersion;
  submissions: Submission[];
  deadlines: DeadlineResult | null;
  onSubmitted: (regulatoryCase: RegulatoryCase, people: Record<string, string>, warning?: string) => void;
}) => {
  const deadline = deadlines ? deadlineFor(report.kind, deadlines) : null;
  const [open, setOpen] = useState(false);
  const [reference, setReference] = useState('');
  const [referenceTouched, setReferenceTouched] = useState(false);
  const referenceMissing = reference.trim() === '';
  // Initial values: max(now, approvedAt) rounded up to the minute (never before the approval).
  const [defaultAt] = useState(() => defaultSubmissionTime(new Date(), report.approvedAt).toISOString());
  const [date, setDate] = useState(defaultAt.slice(0, 10));
  const [time, setTime] = useState(defaultAt.slice(11, 16));
  const submittedAt = utcFromDateAndTime(date, time);
  // Same rule as the resolver: first submission after the deadline without an approval reason.
  const needsReason =
    submittedAt !== null && submissionNeedsLateReason(report, submissions, new Date(submittedAt), deadline);
  const [lateReason, setLateReason] = useState('');
  const lateReasonOk = !needsReason || lateReason.trim().length >= LATE_REASON_MIN;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = (await invoke<SubmitResult>('submitReport', {
        versionId: report.versionId,
        regulatorReference: reference,
        submittedAt,
        ...(needsReason ? { lateReason } : {}),
      })) as SubmitResult;
      if (r.ok) {
        showFlag({
          id: `dora-submitted-${report.versionId}`,
          title: 'Submission recorded',
          description: 'Audit comment posted to Jira. Refresh the issue to see it.',
          appearance: 'success',
          isAutoDismiss: true,
        });
        onSubmitted(r.value, r.people, r.warning);
      } else setError(r.error);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  if (!open) {
    return (
      <Button appearance="primary" onClick={() => setOpen(true)}>
        Mark as submitted
      </Button>
    );
  }
  return (
    <Stack space="space.100">
      <Heading size="small">Record submission to the regulator</Heading>
      {error ? (
        <SectionMessage appearance="error" title={error === EDIT_PERMISSION_MESSAGE ? 'Not allowed' : 'Not recorded'}>
          <Text>{error}</Text>
        </SectionMessage>
      ) : null}
      <Label labelFor="regulator-reference">Regulator reference (required)</Label>
      <Textfield
        id="regulator-reference"
        name="regulatorReference"
        value={reference}
        maxLength={REGULATOR_REFERENCE_MAX}
        isRequired
        isInvalid={referenceTouched && referenceMissing}
        onChange={(e) => setReference(String(e.target.value ?? ''))}
        onBlur={() => setReferenceTouched(true)}
      />
      {referenceTouched && referenceMissing ? <ErrorMessage>{REGULATOR_REFERENCE_REQUIRED_MESSAGE}</ErrorMessage> : null}
      <Label labelFor="submitted-date">Submitted at (UTC)</Label>
      <Inline space="space.100" alignBlock="center">
        <DatePicker id="submitted-date" value={date} dateFormat="YYYY-MM-DD" onChange={(v) => setDate(String(v ?? ''))} />
        <TimePicker
          id="submitted-time"
          value={time}
          timeIsEditable
          timeFormat="HH:mm"
          onChange={(v) => setTime(String(v ?? ''))}
        />
        <Text>UTC</Text>
      </Inline>
      <TimePreview iso={submittedAt} />
      <Text>Not before the approval time and not in the future.</Text>
      {needsReason ? (
        <Stack space="space.050">
          <Label labelFor="submission-late-reason">
            Reason for late submission (required, at least {LATE_REASON_MIN} characters)
          </Label>
          <TextArea
            id="submission-late-reason"
            name="lateReason"
            value={lateReason}
            placeholder={`Why is the ${REPORT_KIND_LABEL[report.kind]} submitted after its deadline?`}
            onChange={(e) => setLateReason(String(e.target.value ?? ''))}
          />
        </Stack>
      ) : null}
      <Inline space="space.100" alignBlock="center">
        <Button
          appearance="primary"
          isDisabled={busy || referenceMissing || submittedAt === null || !lateReasonOk}
          onClick={submit}
        >
          Record submission
        </Button>
        <Button appearance="subtle" isDisabled={busy} onClick={() => setOpen(false)}>
          Cancel
        </Button>
        {busy ? <Spinner size="small" label="Recording submission" /> : null}
      </Inline>
    </Stack>
  );
};

const Certificate = ({
  report,
  submissions,
  deadlines,
  canSubmit,
  onSubmitted,
}: {
  report: ReportVersion;
  submissions: Submission[];
  deadlines: DeadlineResult | null;
  /** The newest approved version: it can be marked as submitted. */
  canSubmit: boolean;
  onSubmitted: (regulatoryCase: RegulatoryCase, people: Record<string, string>, warning?: string) => void;
}) => {
  const name = useName();
  const fmt = useFmt();
  const label = useVersionLabel();
  const submission = submissionFor(submissions, report.versionId);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<VerifyResult | null>(null);

  const verify = async () => {
    setBusy(true);
    try {
      setResult((await invoke<VerifyResult>('verifyReport', { versionId: report.versionId })) as VerifyResult);
    } catch (e) {
      setResult({ ok: false, error: String(e) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Stack space="space.100">
      <Heading size="small">Certificate: {label(report)}</Heading>
      <Text color="color.text.subtle">internal id {report.versionId}</Text>
      <Text>
        Approved by <Bold>{name(report.approvedBy)}</Bold> at {fmt(report.approvedAt)}
      </Text>
      {report.lateSubmissionReason ? (
        <Text>
          <Bold>Late submission.</Bold> Reason: {report.lateSubmissionReason}
        </Text>
      ) : null}
      <Text>SHA-256 (select to copy):</Text>
      <Code>{report.hash ?? 'missing'}</Code>
      {report.prevHash ? (
        <>
          <Text>Previous hash:</Text>
          <Code>{report.prevHash}</Code>
        </>
      ) : (
        <Text>Previous hash: — (first approved version)</Text>
      )}
      {submission ? (
        <SubmissionInfo
          submission={submission}
          late={isSubmittedLate(submission, submissions, deadlines)}
          lateReason={report.lateSubmissionReason}
        />
      ) : canSubmit ? (
        <SubmitForm report={report} submissions={submissions} deadlines={deadlines} onSubmitted={onSubmitted} />
      ) : null}
      <Inline space="space.100" alignBlock="center">
        <Button isDisabled={busy} onClick={verify}>
          Verify integrity
        </Button>
        {busy ? <Spinner size="small" label="Verifying" /> : null}
      </Inline>
        {result && !result.ok ? <Text>Verification failed to run: {result.error}</Text> : null}
        {result && result.ok && result.value.verified ? (
          <Text>
            ✅ Verified: the stored content still hashes to {result.value.computedHash.slice(0, 16)}…
            {result.value.submission ? ' and the submission record to its submission hash.' : ''}
          </Text>
        ) : null}
        {result && result.ok && !result.value.verified ? (
          <Stack space="space.050">
            <Text>❌ Mismatch</Text>
            <Text>Recomputed: {result.value.computedHash}</Text>
            {result.value.mismatchedFields.length > 0 ? (
              <Text>Changed since approval: {result.value.mismatchedFields.join(', ')}</Text>
            ) : null}
            {!result.value.prevHashMatches ? (
              <Text>prevHash no longer matches the previous approved version.</Text>
            ) : null}
            {result.value.submission && !result.value.submission.verified ? (
              <Text>
                Submission record changed: recomputed submission hash {result.value.submission.computedHash}
                {result.value.submission.versionHashMatches ? '' : '; it no longer names this version’s hash'}
              </Text>
            ) : null}
          </Stack>
        ) : null}
    </Stack>
  );
};

/** Approve (with the unknown-field acknowledgement) or Request changes (with a reason). */
const ReviewControls = ({
  report,
  late,
  onReviewed,
}: {
  report: ReportVersion;
  /** Approving now would be a late submission (the kind's deadline passed, nothing of that kind approved yet). */
  late: boolean;
  onReviewed: (version: ReportVersion, people: Record<string, string>, warning?: string) => void;
}) => {
  const unknown = statusCounts(report.body).unknown;
  const [acknowledged, setAcknowledged] = useState(false);
  const [lateReason, setLateReason] = useState('');
  const lateReasonOk = !late || lateReason.trim().length >= LATE_REASON_MIN;
  const [requesting, setRequesting] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async (name: 'approveReport' | 'requestReportChanges', payload: Record<string, unknown>) => {
    setBusy(true);
    setError(null);
    try {
      const r = (await invoke<ApproveResult>(name, { versionId: report.versionId, ...payload })) as ApproveResult;
      if (r.ok) {
        if (name === 'approveReport') {
          showFlag({
            id: `dora-approved-${report.versionId}`,
            title: 'Report approved',
            description: 'Audit comment posted to Jira. Refresh the issue to see it.',
            appearance: 'success',
            isAutoDismiss: true,
          });
        }
        onReviewed(r.value, r.people, r.warning);
      } else setError(r.error);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Stack space="space.100">
      {error ? (
        <SectionMessage appearance="error" title={error === FOUR_EYES_MESSAGE || error === EDIT_PERMISSION_MESSAGE ? 'Not allowed' : 'Review failed'}>
          <Text>{error}</Text>
        </SectionMessage>
      ) : null}
      {unknown > 0 ? (
        <Checkbox
          label={`I acknowledge ${unknown} ${pluralize(unknown, 'field is', 'fields are')} unknown and will be reported later`}
          value="acknowledge-unknown"
          isChecked={acknowledged}
          onChange={(e) => setAcknowledged(e.target.checked === true)}
        />
      ) : null}
      {late && !requesting ? (
        <Stack space="space.050">
          <Label labelFor="late-reason">Reason for late submission (required, at least {LATE_REASON_MIN} characters)</Label>
          <TextArea
            id="late-reason"
            name="lateReason"
            value={lateReason}
            placeholder={`Why is the ${REPORT_KIND_LABEL[report.kind]} submitted after its deadline?`}
            onChange={(e) => setLateReason(String(e.target.value ?? ''))}
          />
        </Stack>
      ) : null}
      {requesting ? (
        <Stack space="space.100">
          <Label labelFor="changes-reason">Reason for requesting changes</Label>
          <TextArea
            id="changes-reason"
            name="reason"
            value={reason}
            placeholder="What must change before this can be approved?"
            onChange={(e) => setReason(String(e.target.value ?? ''))}
          />
        </Stack>
      ) : null}
      <Inline space="space.100" alignBlock="center">
        <Button
          appearance="primary"
          isDisabled={busy || requesting || (unknown > 0 && !acknowledged) || !lateReasonOk}
          onClick={() =>
            run('approveReport', {
              acknowledgedUnknown: unknown > 0 && acknowledged ? unknown : 0,
              ...(late ? { lateReason } : {}),
            })
          }
        >
          Approve
        </Button>
        {requesting ? (
          <>
            <Button
              appearance="warning"
              isDisabled={busy || reason.trim() === ''}
              onClick={() => run('requestReportChanges', { reason })}
            >
              Send change request
            </Button>
            <Button appearance="subtle" isDisabled={busy} onClick={() => setRequesting(false)}>
              Cancel
            </Button>
          </>
        ) : (
          <Button isDisabled={busy} onClick={() => setRequesting(true)}>
            Request changes
          </Button>
        )}
        {busy ? <Spinner size="small" label="Saving review" /> : null}
      </Inline>
    </Stack>
  );
};

/**
 * Regulatory report, shown once evidence is collected, under the stage
 * progress (Initial -> Intermediate -> Final, from the recorded submissions):
 *   no draft / changes requested / initial submitted -> how to draft the next
 *     report with Rovo, or Generate skeleton (no AI)
 *   draft    -> fields + Approve / Request changes (four-eyes rule enforced by the resolver)
 *   approved -> fields + certificate (hash chain) + Verify integrity
 */
const ReportSection = ({
  report,
  approvedReport,
  evidence,
  approvalWouldBeLate,
  submissions,
  deadlines,
  onReportChange,
  onCaseChange,
}: {
  report: ReportVersion | null;
  approvedReport: ReportVersion | null;
  evidence: Evidence[];
  approvalWouldBeLate: boolean;
  submissions: Submission[];
  deadlines: DeadlineResult | null;
  onReportChange: (version: ReportVersion | null, people?: Record<string, string>) => void;
  onCaseChange: (regulatoryCase: RegulatoryCase, people: Record<string, string>) => void;
}) => {
  const name = useName();
  const fmt = useFmt();
  const label = useVersionLabel();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [warning, setWarning] = useState<string | null>(null);

  const run = async (call: 'generateSkeleton' | 'getReport') => {
    setBusy(true);
    setError(null);
    setWarning(null);
    try {
      const result = (await invoke<ReportResult>(call)) as ReportResult;
      if (result.ok) onReportChange(result.value);
      else setError(result.error);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  const next = nextReport(submissions);
  const kindToDraft = draftKind(submissions);
  // The final report is not implemented: nothing is drafted once an intermediate report is submitted.
  const canDraft =
    next !== 'final' &&
    (report === null ||
      report.status === 'changes-requested' ||
      (report.status === 'approved' && report.kind === 'initial' && kindToDraft === 'intermediate'));
  const drafter =
    report?.draftedBy === 'rovo-agent'
      ? `Rovo agent, requested by ${name(report.requestedBy ?? report.createdBy)}`
      : `skeleton generator, triggered by ${name(report?.createdBy)}`;
  const reportSubmission = report ? submissionFor(submissions, report.versionId) : null;
  const reportStatus = reportSubmission
    ? isSubmittedLate(reportSubmission, submissions, deadlines)
      ? 'submitted-late'
      : 'submitted'
    : report?.status;

  return (
    <Stack space="space.150">
      <Inline space="space.100" alignBlock="center">
        <Heading size="small">Regulatory report</Heading>
        <Tooltip content="Fetch the latest saved draft or approved version">
          <Button appearance="default" isDisabled={busy} onClick={() => run('getReport')}>
            Reload latest version
          </Button>
        </Tooltip>
      </Inline>
      <ProgressTracker
        label="Reporting stage"
        items={stageProgress(next).map((st) => ({
          id: st.id,
          label: st.label,
          status: st.status,
          percentageComplete: st.status === 'visited' ? 100 : st.status === 'current' ? 0 : 0,
        }))}
      />
      {next === 'final' ? (
        <Text>
          Next: final report due {fmt(deadlines?.finalDeadline ?? null)} — drafting the final report is outside this
          MVP.
        </Text>
      ) : null}
      {error ? (
        <SectionMessage appearance="error" title="Report action failed">
          <Text>{error}</Text>
        </SectionMessage>
      ) : null}
      {warning ? (
        <SectionMessage appearance="warning">
          <Text>{warning}</Text>
        </SectionMessage>
      ) : null}

      {report ? (
        <Stack space="space.150">
          <Inline space="space.100" alignBlock="center">
            <Bold>
              {label(report)}
            </Bold>
            {reportStatus ? <VersionStatus status={reportStatus} /> : null}
          </Inline>
          <Text>
            Drafted by {drafter} at {fmt(report.createdAt)}
          </Text>
          {report.status === 'changes-requested' && report.review ? (
            <SectionMessage appearance="warning" title="Changes requested">
              <Text>
                {name(report.review.reviewer)} at {fmt(report.review.reviewedAt)}: {report.review.reason}
              </Text>
            </SectionMessage>
          ) : null}
          <ReportBody report={report} evidence={evidence} versionStatus={reportStatus ?? report.status} />
          {report.status === 'approved' ? (
            <Certificate
              report={report}
              submissions={submissions}
              deadlines={deadlines}
              canSubmit={report.versionId === approvedReport?.versionId}
              onSubmitted={(c, people, w) => {
                setWarning(w ?? null);
                onCaseChange(c, people);
              }}
            />
          ) : null}
          {report.status === 'draft' ? (
            <ReviewControls
              report={report}
              late={approvalWouldBeLate}
              onReviewed={(version, people, w) => {
                setWarning(w ?? null);
                onReportChange(version, people);
              }}
            />
          ) : null}
        </Stack>
      ) : null}

      {approvedReport && approvedReport.versionId !== report?.versionId ? (
        <Certificate
          report={approvedReport}
          submissions={submissions}
          deadlines={deadlines}
          canSubmit
          onSubmitted={(c, people, w) => {
            setWarning(w ?? null);
            onCaseChange(c, people);
          }}
        />
      ) : null}

      {canDraft ? (
        <Text>
          {report?.kind === kindToDraft ? 'Draft a new version: ' : ''}Open Rovo → DORA Reporting Officer → "Draft
          the DORA {REPORT_KIND_LABEL[kindToDraft]}", then reload. Without Rovo, generate a skeleton: fields that can be
          determined from the case are filled, the rest are marked unknown.
        </Text>
      ) : null}
      <Inline space="space.100" alignBlock="center">
        {canDraft ? (
          <Button isDisabled={busy} onClick={() => run('generateSkeleton')}>
            Generate {REPORT_KIND_LABEL[kindToDraft]} skeleton
          </Button>
        ) : null}
        {busy ? <Spinner size="small" label="Working" /> : null}
      </Inline>
    </Stack>
  );
};

/** A long value: the first characters with Show full / Show less. */
const LongValue = ({ title, text }: { title: string; text: string }) => {
  const [full, setFull] = useState(false);
  const p = preview(text);
  return (
    <Stack space="space.025">
      <Bold>{title}</Bold>
      <Text>{full ? text : p.text}</Text>
      {p.truncated ? (
        <Button appearance="subtle" spacing="compact" onClick={() => setFull(!full)}>
          {full ? 'Show less' : 'Show full'}
        </Button>
      ) : null}
    </Stack>
  );
};

/** Value change: "old → new" on one line, or Before / After blocks when either side is long. */
const ValueChange = ({ from, to }: { from: string; to: string }) =>
  isLongChange(from, to) ? (
    <Stack space="space.050">
      <LongValue title="Before" text={from} />
      <LongValue title="After" text={to} />
    </Stack>
  ) : (
    <Text>
      Value: {from} → {to}
    </Text>
  );

type ComparePair = { from: string; to: string };

const CompareSelect = ({
  ids,
  pair,
  setPair,
  labelOf,
}: {
  ids: string[];
  pair: ComparePair;
  setPair: (p: ComparePair) => void;
  labelOf: (versionId: string) => string;
}) => {
  const options = ids.map((id) => ({ label: labelOf(id), value: id }));
  return (
    <Inline space="space.100" alignBlock="center">
      <Bold>Compare</Bold>
      <Select
        id="compare-from"
        options={options}
        value={{ label: labelOf(pair.from), value: pair.from }}
        onChange={(o: { value?: string } | null) => o?.value && setPair({ ...pair, from: o.value })}
      />
      <Text>→</Text>
      <Select
        id="compare-to"
        options={options}
        value={{ label: labelOf(pair.to), value: pair.to }}
        onChange={(o: { value?: string } | null) => o?.value && setPair({ ...pair, to: o.value })}
      />
    </Inline>
  );
};

/** Compare: fields that changed between two versions of the same kind (value, status, evidence ids). */
const VersionCompare = ({ versions }: { versions: ReportVersion[] }) => {
  const fmt = useFmt();
  const kinds: VersionKinds = Object.fromEntries(versions.map((v) => [v.versionId, v.kind]));
  const labelOf = (id: string) => (kinds[id] ? displayVersionLabel({ versionId: id, kind: kinds[id] }, kinds) : id);
  const ids = versions.map((v) => v.versionId);
  const [pair, setPair] = useState(() => defaultComparePair(versions));
  if (!pair) return null;
  const from = versions.find((v) => v.versionId === pair.from);
  const to = versions.find((v) => v.versionId === pair.to);
  const changes = from && to ? diffReports(from.body, to.body) : [];
  if (changes === null) {
    return (
      <Stack space="space.100">
        <CompareSelect ids={ids} pair={pair} setPair={setPair} labelOf={labelOf} />
        <Text>
          {labelOf(pair.from)} and {labelOf(pair.to)} are different report types and are not compared field by field.
        </Text>
      </Stack>
    );
  }
  const valueText = (key: string, v: unknown) => fieldValueText(key, v as ReportField<unknown>['value'], fmt);

  return (
    <Stack space="space.100">
      <CompareSelect ids={ids} pair={pair} setPair={setPair} labelOf={labelOf} />
      {changes.length === 0 ? <Text>No field changes</Text> : null}
      {changes.map((c) => (
        <Stack key={c.key} space="space.025">
          <Bold>
            {c.annex} {c.label}
          </Bold>
          {c.value ? <ValueChange from={valueText(c.key, c.value.from)} to={valueText(c.key, c.value.to)} /> : null}
          {c.status ? (
            <Inline space="space.050" alignBlock="center">
              <Text>Status:</Text>
              <FieldStatusBadge status={c.status.from} />
              <Text>→</Text>
              <FieldStatusBadge status={c.status.to} />
            </Inline>
          ) : null}
          {c.evidenceAdded.length || c.evidenceRemoved.length ? (
            <Text>
              Evidence: {[...c.evidenceAdded.map((id) => `+${id}`), ...c.evidenceRemoved.map((id) => `−${id}`)].join(' ')}
            </Text>
          ) : null}
        </Stack>
      ))}
    </Stack>
  );
};

/**
 * Version history (collapsed by default): every version with how it was
 * drafted and reviewed, the approved hash chain, and Compare.
 */
const VersionHistory = ({
  count,
  submissions,
  deadlines,
}: {
  count: number;
  submissions: Submission[];
  deadlines: DeadlineResult | null;
}) => {
  const name = useName();
  const fmt = useFmt();
  const { versionKinds } = useContext(Display);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [history, setHistory] = useState<HistoryResult | null>(null);

  const show = async () => {
    setOpen(true);
    if (history?.ok) return;
    setBusy(true);
    try {
      setHistory((await invoke<HistoryResult>('getReportHistory')) as HistoryResult);
    } catch (e) {
      setHistory({ ok: false, error: String(e) });
    } finally {
      setBusy(false);
    }
  };

  const who = (id: string | undefined) => (id && history?.ok ? (history.people[id] ?? name(id)) : name(id));
  const chain = history?.ok ? approvedChain(history.value) : null;
  const kinds: VersionKinds = history?.ok ? { ...versionKinds, ...Object.fromEntries(history.value.map((v) => [v.versionId, v.kind])) } : versionKinds;
  const historyLabel = (v: ReportVersion) => displayVersionLabel(v, kinds);
  const labelOf = (versionId: string) =>
    kinds[versionId] ? displayVersionLabel({ versionId, kind: kinds[versionId] }, kinds) : versionId;

  return (
    <Stack space="space.150">
      <Inline space="space.100" alignBlock="center">
        <Heading size="small">History</Heading>
        <Button appearance="default" onClick={open ? () => setOpen(false) : show}>
          {open ? 'Hide history' : `Show history (${count})`}
        </Button>
        {busy ? <Spinner size="small" label="Loading history" /> : null}
      </Inline>
      {open && history && !history.ok ? <Text>Could not load the history: {history.error}</Text> : null}
      {open && chain ? (
        <Text color={chain.broken ? 'color.text.danger' : undefined}>{chainSummary(chain, submissions, labelOf)}</Text>
      ) : null}
      {open && history?.ok
        ? [...history.value].reverse().map((v) => {
            const sub = submissionFor(submissions, v.versionId);
            const status = historyStatus(v, history.value.at(-1)?.versionId, !!sub);
            return (
            <Stack key={v.versionId} space="space.025">
              <Inline space="space.100" alignBlock="center" shouldWrap>
                <Bold>{historyLabel(v)}</Bold>
                <Text color="color.text.subtle">internal id {v.versionId}</Text>
                <VersionStatus
                  status={
                    sub && isSubmittedLate(sub, submissions, deadlines)
                      ? 'submitted-late'
                      : status
                  }
                />
              </Inline>
              <Text>
                {v.draftedBy === 'rovo-agent'
                  ? `Rovo, requested by ${who(v.requestedBy ?? v.createdBy)}`
                  : `Skeleton, triggered by ${who(v.createdBy)}`}{' '}
                · {fmt(v.createdAt)}
              </Text>
              {v.status === 'changes-requested' && v.review ? (
                <Text>
                  Changes requested by {who(v.review.reviewer)} at {fmt(v.review.reviewedAt)}: {v.review.reason}
                </Text>
              ) : null}
              {v.status === 'approved' ? (
                <Text>
                  Approved by {who(v.approvedBy)} at {fmt(v.approvedAt)} · hash {shortHash(v.hash)} · prev{' '}
                  {v.prevHash ? shortHash(v.prevHash) : '— (first approved version)'}
                </Text>
              ) : null}
              {sub ? (
                <Text>
                  Submitted by {who(sub.submittedBy)} at {fmt(sub.submittedAt)} · ref {sub.regulatorReference} ·
                  submission hash {shortHash(sub.submissionHash)}
                </Text>
              ) : null}
              {sub && isSubmittedLate(sub, submissions, deadlines) ? (
                <Text>{lateReasonText(sub, v.lateSubmissionReason)}</Text>
              ) : null}
            </Stack>
            );
          })
        : null}
      {open && history?.ok && history.value.length > 1 ? <VersionCompare versions={history.value} /> : null}
    </Stack>
  );
};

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
  if (!data) {
    return (
      <Box xcss={xcss({ padding: 'space.200' })}>
        <Inline space="space.100" alignBlock="center">
          <Spinner size="medium" label="Loading DORA case…" />
          <Text>Loading DORA case…</Text>
        </Inline>
      </Box>
    );
  }

  const { incident, regulatoryCase, evidence, report, approvedReport, timeZone, calendar, people } = data;
  // Kinds read with the panel, plus versions saved since (a Rovo draft after Reload, a skeleton).
  const versionKinds: VersionKinds = {
    ...data.versionKinds,
    ...(report.ok && report.value ? { [report.value.versionId]: report.value.kind } : {}),
    ...(approvedReport.ok && approvedReport.value ? { [approvedReport.value.versionId]: approvedReport.value.kind } : {}),
  };
  const classified = regulatoryCase.ok && panelState(regulatoryCase.value) === 'classified';
  const deadlines = regulatoryCase.ok && regulatoryCase.value ? caseDeadlines(regulatoryCase.value, calendar) : null;
  // Same rule as the resolver (isLateSubmission): only the first approval of a report kind can be late,
  // i.e. when the newest approved version is not already of the draft's kind.
  const draft = report.ok ? report.value : null;
  const draftDeadline = deadlines && draft ? deadlineFor(draft.kind, deadlines) : null;
  const approvalWouldBeLate =
    !!draftDeadline &&
    !(approvedReport.ok && approvedReport.value?.kind === draft?.kind) &&
    now.getTime() > draftDeadline.getTime();
  // Versions in the case, plus the latest report when it was saved after the case was read (Rovo draft + Reload).
  const caseVersionIds = regulatoryCase.ok ? (regulatoryCase.value?.reportVersionIds ?? []) : [];
  const versionCount =
    report.ok && report.value && !caseVersionIds.includes(report.value.versionId)
      ? caseVersionIds.length + 1
      : caseVersionIds.length;
  const addPeople = (prev: PanelData, more?: Record<string, string>): PanelData =>
    more ? { ...prev, people: { ...prev.people, ...more } } : prev;
  return (
    <Display.Provider value={{ timeZone, calendar, people, versionKinds }}>
    <Stack space="space.200">
      {incident.ok ? (
        regulatoryCase.ok && regulatoryCase.value ? (
          <Stack space="space.100">
            <Heading size="small">Incident</Heading>
            <Text>
              {regulatoryCase.value.entityIncidentCode} · {regulatoryCase.value.entity.name} ({regulatoryCase.value.entity.type.replace(/-/g, ' ')}) · Aware{' '}
              {(() => {
                const d = toDate(regulatoryCase.value.awarenessAt);
                return d ? utcStamp(d) : '—';
              })()}
            </Text>
          </Stack>
        ) : null
      ) : (
        <ErrorBox title="Could not read the issue" error={incident.error} />
      )}

      <Heading size="small">Regulatory case</Heading>
      {incident.ok && regulatoryCase.ok ? (
        <RegulatoryCaseSection
          incident={incident.value}
          regulatoryCase={regulatoryCase.value}
          onCaseChange={(updated, more) =>
            setData((prev) => (prev ? addPeople({ ...prev, regulatoryCase: { ok: true, value: updated } }, more) : prev))
          }
        />
      ) : (
        <ErrorBox
          title="Could not read the regulatory case"
          error={regulatoryCase.ok ? 'Incident unavailable.' : regulatoryCase.error}
        />
      )}

      {classified && regulatoryCase.ok && regulatoryCase.value ? (
        <Stack space="space.100">
          <Heading size="small">Deadlines</Heading>
          <Deadlines
            regulatoryCase={regulatoryCase.value}
            now={now}
            approvedReport={approvedReport.ok ? approvedReport.value : null}
          />
        </Stack>
      ) : null}

      {classified && evidence.ok && evidence.value && evidence.value.items.length > 0 ? (
        <>
          {report.ok ? (
            <ReportSection
              report={report.value}
              approvedReport={approvedReport.ok ? approvedReport.value : null}
              evidence={evidence.value.items}
              approvalWouldBeLate={approvalWouldBeLate}
              submissions={regulatoryCase.ok ? (regulatoryCase.value?.submissions ?? []) : []}
              deadlines={deadlines}
              onCaseChange={(c, more) =>
                setData((prev) => (prev ? addPeople({ ...prev, regulatoryCase: { ok: true, value: c } }, more) : prev))
              }
              onReportChange={(version, more) =>
                setData((prev) =>
                  prev
                    ? addPeople(
                        {
                          ...prev,
                          report: { ok: true, value: version },
                          ...(version?.status === 'approved'
                            ? { approvedReport: { ok: true as const, value: version } }
                            : {}),
                        },
                        more,
                      )
                    : prev,
                )
              }
            />
          ) : (
            <ErrorBox title="Could not read the report" error={report.error} />
          )}
        </>
      ) : null}

      {classified ? (
        evidence.ok ? (
          <EvidenceSection
            evidence={evidence.value}
            onEvidenceChange={(record) =>
              setData((prev) => (prev ? { ...prev, evidence: { ok: true, value: record } } : prev))
            }
          />
        ) : (
          <ErrorBox title="Could not read stored evidence" error={evidence.error} />
        )
      ) : null}

      {classified && evidence.ok && evidence.value && evidence.value.items.length > 0 && versionCount > 0 ? (
        <VersionHistory
          key={report.ok && report.value ? `${report.value.versionId}:${report.value.status}` : 'none'}
          count={versionCount}
          submissions={regulatoryCase.ok ? (regulatoryCase.value?.submissions ?? []) : []}
          deadlines={deadlines}
        />
      ) : null}
    </Stack>
    </Display.Provider>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
