import { describe, expect, it } from 'vitest';
import { parseJiraDateTime } from './jiraDate';

describe('parseJiraDateTime', () => {
  it('parses Jira offset without colon', () => {
    expect(parseJiraDateTime('2026-03-10T10:00:00.000+0200')?.toISOString()).toBe('2026-03-10T08:00:00.000Z');
    expect(parseJiraDateTime('2026-03-10T01:00:00.000-0500')?.toISOString()).toBe('2026-03-10T06:00:00.000Z');
  });
  it('parses ISO offsets and Z', () => {
    expect(parseJiraDateTime('2026-03-10T10:00:00+02:00')?.toISOString()).toBe('2026-03-10T08:00:00.000Z');
    expect(parseJiraDateTime('2026-03-10T10:00:00Z')?.toISOString()).toBe('2026-03-10T10:00:00.000Z');
  });
  it('reads date-only values as UTC midnight', () => {
    expect(parseJiraDateTime('2026-03-10')?.toISOString()).toBe('2026-03-10T00:00:00.000Z');
  });
  it('returns null for empty or garbage input, and never assumes local time', () => {
    expect(parseJiraDateTime(null)).toBeNull();
    expect(parseJiraDateTime('')).toBeNull();
    expect(parseJiraDateTime('10/03/2026')).toBeNull();
    expect(parseJiraDateTime('2026-03-10T10:00:00')).toBeNull(); // no zone -> refuse
  });
});
