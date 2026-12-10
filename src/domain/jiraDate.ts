/**
 * Jira Cloud returns datetimes as "2026-03-10T10:00:00.000+0200": the offset has no
 * colon, which is not ISO 8601 extended format. Do not rely on `new Date()` accepting it;
 * insert the colon and parse. Date-only values ("2026-03-10", from a Date Picker field)
 * are read as 00:00 UTC.
 */
const JIRA_DATETIME = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?)(Z|[+-]\d{2}:?\d{2})$/;
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

export function parseJiraDateTime(value: string | null | undefined): Date | null {
  if (!value) return null;
  const s = value.trim();
  let isoString: string;
  if (DATE_ONLY.test(s)) {
    isoString = `${s}T00:00:00Z`;
  } else {
    const m = JIRA_DATETIME.exec(s);
    if (!m) return null;
    const offset = m[2] === 'Z' ? 'Z' : m[2].replace(/^([+-]\d{2}):?(\d{2})$/, '$1:$2');
    isoString = m[1] + offset;
  }
  const d = new Date(isoString);
  return Number.isNaN(d.getTime()) ? null : d;
}
