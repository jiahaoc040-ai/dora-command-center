import { describe, expect, it } from 'vitest';
import { easterSunday, germanHolidays, holidayCalendar, resolveHolidayConfig } from './holidays';

describe('easterSunday', () => {
  it('known Easter Sundays', () => {
    expect([2024, 2025, 2026, 2027, 2028, 2029, 2030].map(easterSunday)).toEqual([
      '2024-03-31',
      '2025-04-20',
      '2026-04-05',
      '2027-03-28',
      '2028-04-16',
      '2029-04-01',
      '2030-04-21',
    ]);
  });
});

/** Gesetzliche Feiertage in Hessen (Hessisches Feiertagsgesetz): nationwide holidays plus Fronleichnam. */
const HESSE: Record<number, Array<[string, string]>> = {
  2026: [
    ['2026-01-01', 'Neujahr'],
    ['2026-04-03', 'Karfreitag'],
    ['2026-04-06', 'Ostermontag'],
    ['2026-05-01', 'Tag der Arbeit'],
    ['2026-05-14', 'Christi Himmelfahrt'],
    ['2026-05-25', 'Pfingstmontag'],
    ['2026-06-04', 'Fronleichnam'],
    ['2026-10-03', 'Tag der Deutschen Einheit'],
    ['2026-12-25', '1. Weihnachtstag'],
    ['2026-12-26', '2. Weihnachtstag'],
  ],
  2027: [
    ['2027-01-01', 'Neujahr'],
    ['2027-03-26', 'Karfreitag'],
    ['2027-03-29', 'Ostermontag'],
    ['2027-05-01', 'Tag der Arbeit'],
    ['2027-05-06', 'Christi Himmelfahrt'],
    ['2027-05-17', 'Pfingstmontag'],
    ['2027-05-27', 'Fronleichnam'],
    ['2027-10-03', 'Tag der Deutschen Einheit'],
    ['2027-12-25', '1. Weihnachtstag'],
    ['2027-12-26', '2. Weihnachtstag'],
  ],
  2028: [
    ['2028-01-01', 'Neujahr'],
    ['2028-04-14', 'Karfreitag'],
    ['2028-04-17', 'Ostermontag'],
    ['2028-05-01', 'Tag der Arbeit'],
    ['2028-05-25', 'Christi Himmelfahrt'],
    ['2028-06-05', 'Pfingstmontag'],
    ['2028-06-15', 'Fronleichnam'],
    ['2028-10-03', 'Tag der Deutschen Einheit'],
    ['2028-12-25', '1. Weihnachtstag'],
    ['2028-12-26', '2. Weihnachtstag'],
  ],
};

describe('German public holidays', () => {
  for (const year of [2026, 2027, 2028]) {
    it(`DE-HE ${year}: every holiday, nothing else`, () => {
      expect(germanHolidays(year, 'DE-HE').map((h) => [h.date, h.name])).toEqual(HESSE[year]);
    });

    it(`nationwide ${year}: DE-HE without Fronleichnam`, () => {
      expect(germanHolidays(year, null).map((h) => [h.date, h.name])).toEqual(
        HESSE[year].filter(([, name]) => name !== 'Fronleichnam'),
      );
    });
  }

  it('state holidays of other regions', () => {
    const names = (year: number, region: Parameters<typeof germanHolidays>[1]) =>
      germanHolidays(year, region).map((h) => `${h.date} ${h.name}`);
    expect(names(2026, 'DE-BY')).toEqual(
      expect.arrayContaining(['2026-01-06 Heilige Drei Könige', '2026-06-04 Fronleichnam', '2026-11-01 Allerheiligen']),
    );
    expect(names(2026, 'DE-BE')).toContain('2026-03-08 Internationaler Frauentag');
    expect(names(2026, 'DE-SN')).toEqual(expect.arrayContaining(['2026-10-31 Reformationstag', '2026-11-18 Buß- und Bettag']));
    expect(names(2027, 'DE-SN')).toContain('2027-11-17 Buß- und Bettag');
    expect(names(2028, 'DE-SN')).toContain('2028-11-22 Buß- und Bettag');
    expect(names(2026, 'DE-TH')).toContain('2026-09-20 Weltkindertag');
    expect(names(2026, 'DE-SL')).toContain('2026-08-15 Mariä Himmelfahrt');
    expect(names(2026, 'DE-HH')).toContain('2026-10-31 Reformationstag');
    expect(names(2017, 'DE-HH')).not.toContain('2017-10-31 Reformationstag');
    expect(names(2026, 'DE-HE')).not.toContain('2026-10-31 Reformationstag');
  });
});

describe('holidayCalendar', () => {
  it('defaults to DE / DE-HE', () => {
    expect(resolveHolidayConfig(undefined, '')).toEqual({ country: 'DE', region: 'DE-HE' });
    expect(resolveHolidayConfig(' de ', 'de-by')).toEqual({ country: 'DE', region: 'DE-BY' });
    const cal = holidayCalendar(resolveHolidayConfig(undefined, undefined));
    expect(cal.holidayName('2026-12-26')).toBe('2. Weihnachtstag');
    expect(cal.holidayName('2026-06-04')).toBe('Fronleichnam');
    expect(cal.holidayName('2026-12-24')).toBeNull();
    expect(cal.warning).toBeUndefined();
  });

  it('an unknown region keeps the nationwide holidays, with a warning', () => {
    const cal = holidayCalendar({ country: 'DE', region: 'DE-XX' });
    expect(cal.holidayName('2026-12-25')).toBe('1. Weihnachtstag');
    expect(cal.holidayName('2026-06-04')).toBeNull();
    expect(cal.warning).toMatch(/Unknown German region DE-XX/);
  });

  it('another country: no holidays, with a warning', () => {
    const cal = holidayCalendar({ country: 'FR', region: 'DE-HE' });
    expect(cal.holidayName('2026-12-25')).toBeNull();
    expect(cal.warning).toMatch(/No bank holiday calendar for FR/);
  });
});
