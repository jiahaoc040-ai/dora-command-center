import React, { useEffect, useState } from 'react';
import ForgeReconciler, {
  Heading,
  Inline,
  Link,
  List,
  ListItem,
  Lozenge,
  SectionMessage,
  Spinner,
  Stack,
  Strong,
  Text,
} from '@forge/react';
import { invoke } from '@forge/bridge';
import { computeDeadlines, formatRemaining, msRemaining } from '../domain/deadlines';
import { parseJiraDateTime } from '../domain/jiraDate';
import type { IncidentInfo, PanelData, RunbookLink } from '../shared/types';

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

const Deadlines = ({ incident, now }: { incident: IncidentInfo; now: Date }) => {
  // Spike assumption: awareness = issue creation time. Real flow needs an explicit field.
  const awarenessAt = parseJiraDateTime(incident.created);
  const classifiedMajorAt = parseJiraDateTime(incident.majorClassifiedAt);

  if (!awarenessAt) {
    return <SectionMessage appearance="error"><Text>Cannot parse created: {incident.created}</Text></SectionMessage>;
  }
  if (!incident.majorClassifiedFieldId) {
    return (
      <SectionMessage appearance="warning">
        <Text>No field named "Major classified at" on this issue. Add a Date Time custom field with that name to the screen.</Text>
      </SectionMessage>
    );
  }
  if (!classifiedMajorAt) {
    return (
      <SectionMessage appearance="information">
        <Text>Not classified as major yet ("Major classified at" is empty). No DORA clock running.</Text>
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

  const { incident, runbooks } = data;
  return (
    <Stack space="space.200">
      <Heading size="small">Incident</Heading>
      {incident.ok ? (
        <Stack space="space.050">
          <Text>
            <Strong>{incident.value.key}</Strong> {incident.value.summary}
          </Text>
          <Text>Priority: {incident.value.priority ?? 'none'}</Text>
          <Text>Created (awareness): {incident.value.created}</Text>
          <Text>Major classified at: {incident.value.majorClassifiedAt ?? 'not set'}</Text>
        </Stack>
      ) : (
        <ErrorBox title="Could not read the issue" error={incident.error} />
      )}

      <Heading size="small">DORA deadlines</Heading>
      {incident.ok ? <Deadlines incident={incident.value} now={now} /> : <Text>Unavailable.</Text>}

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
