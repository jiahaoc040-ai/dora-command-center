import { describe, expect, it } from 'vitest';
import { DEFAULT_TIME_ZONE, formatDualIso, formatDualTime, resolveTimeZone, utcFromDateAndTime } from './time';

describe('formatDualTime', () => {
  it('winter: UTC then CET', () => {
    expect(formatDualTime(new Date('2026-12-10T09:40:00Z'), 'Europe/Berlin')).toBe('2026-12-10 09:40 UTC (10:40 CET)');
  });

  it('summer: CEST', () => {
    expect(formatDualTime(new Date('2026-07-10T09:40:00Z'), 'Europe/Berlin')).toBe('2026-07-10 09:40 UTC (11:40 CEST)');
  });

  it('repeats the local date when it differs from the UTC date', () => {
    expect(formatDualTime(new Date('2026-12-10T23:30:00Z'), 'Europe/Berlin')).toBe(
      '2026-12-10 23:30 UTC (2026-12-11 00:30 CET)',
    );
  });

  it('UTC entities get a single time', () => {
    expect(formatDualTime(new Date('2026-12-10T09:40:00Z'), 'UTC')).toBe('2026-12-10 09:40 UTC');
  });

  it('formatDualIso falls back to the raw value', () => {
    expect(formatDualIso('not a date', 'Europe/Berlin')).toBe('not a date');
    expect(formatDualIso(undefined, 'Europe/Berlin')).toBe('—');
  });
});

describe('resolveTimeZone', () => {
  it('accepts IANA names and defaults to Europe/Berlin', () => {
    expect(resolveTimeZone('Europe/Paris')).toBe('Europe/Paris');
    expect(resolveTimeZone(undefined)).toBe(DEFAULT_TIME_ZONE);
    expect(resolveTimeZone('Mars/Olympus')).toBe(DEFAULT_TIME_ZONE);
    expect(DEFAULT_TIME_ZONE).toBe('Europe/Berlin');
  });
});

describe('utcFromDateAndTime', () => {
  it('reads both inputs as UTC', () => {
    expect(utcFromDateAndTime('2026-12-10', '09:40')).toBe('2026-12-10T09:40:00.000Z');
  });

  it('rejects malformed or rolled-over values', () => {
    expect(utcFromDateAndTime('2026-02-30', '09:40')).toBeNull();
    expect(utcFromDateAndTime('2026-12-10', '24:10')).toBeNull();
    expect(utcFromDateAndTime('10/12/2026', '09:40')).toBeNull();
    expect(utcFromDateAndTime('2026-12-10', '9:40')).toBeNull();
  });
});
