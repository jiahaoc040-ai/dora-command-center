/**
 * Time display for the panel and the approval comment: UTC first, then the
 * entity's local time, e.g. "2026-12-10 09:40 UTC (10:40 CET)". Intl only, so
 * it runs in both the browser bundle and the Forge runtime.
 */

/** Forge variable holding the entity's IANA time zone. */
export const TIME_ZONE_ENV = 'ENTITY_TIMEZONE';
export const DEFAULT_TIME_ZONE = 'Europe/Berlin';

export function isValidTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-GB', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** The configured zone if it is a valid IANA name, else Europe/Berlin. */
export function resolveTimeZone(value: unknown): string {
  return typeof value === 'string' && value.trim() !== '' && isValidTimeZone(value.trim())
    ? value.trim()
    : DEFAULT_TIME_ZONE;
}

/**
 * "2026-12-10 09:40 UTC (10:40 CET)". The local date is repeated only when it
 * differs from the UTC date: "2026-12-10 23:30 UTC (2026-12-11 00:30 CET)".
 */
export function formatDualTime(d: Date, timeZone: string): string {
  const iso = d.toISOString();
  const utcDate = iso.slice(0, 10);
  const utc = `${utcDate} ${iso.slice(11, 16)} UTC`;
  if (timeZone === 'UTC' || timeZone === 'Etc/UTC') return utc;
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
  const localDate = `${parts.year}-${parts.month}-${parts.day}`;
  const localTime = `${parts.hour}:${parts.minute} ${parts.timeZoneName}`;
  return `${utc} (${localDate === utcDate ? localTime : `${localDate} ${localTime}`})`;
}

/** formatDualTime for an ISO string; the raw value if it cannot be parsed. */
export function formatDualIso(iso: string | undefined | null, timeZone: string): string {
  if (!iso) return '—';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : formatDualTime(d, timeZone);
}

/**
 * Combines a DatePicker value (YYYY-MM-DD) and a TimePicker value (HH:mm),
 * both meant as UTC, into an ISO string. Null when either is malformed.
 */
export function utcFromDateAndTime(date: string, time: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}$/.test(time)) return null;
  const d = new Date(`${date}T${time}:00.000Z`);
  if (Number.isNaN(d.getTime())) return null;
  const iso = d.toISOString();
  // Reject values Date silently rolls over (2026-02-30, 24:10).
  return iso.slice(0, 10) === date && iso.slice(11, 16) === time ? iso : null;
}
