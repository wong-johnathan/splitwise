import { parseScheduleDate, nextOccurrence, todayUtc } from '../recurring-dates';

describe('recurring calendar dates', () => {
  it('validates real, unambiguous calendar dates', () => {
    for (const date of ['2026-02-29', '2026-04-31', '2026-1-15', '2026-13-01', '2026-01-01T23:00:00Z', 'not a date']) {
      expect(() => parseScheduleDate(date)).toThrow('valid date');
    }
    expect(parseScheduleDate('2028-02-29')).toBe('2028-02-29');
  });
  it('advances weekly across months and years without local timezone shifts', () => {
    expect(nextOccurrence('2026-12-28', 'weekly', 28, 12)).toBe('2027-01-04');
  });
  it('preserves the monthly anchor when a shorter month clamps the occurrence', () => {
    expect(nextOccurrence('2027-01-31', 'monthly', 31, 1)).toBe('2027-02-28');
    expect(nextOccurrence('2027-02-28', 'monthly', 31, 1)).toBe('2027-03-31');
    expect(nextOccurrence('2028-01-31', 'monthly', 31, 1)).toBe('2028-02-29');
  });
  it('preserves the yearly leap-day anchor', () => {
    expect(nextOccurrence('2028-02-29', 'yearly', 29, 2)).toBe('2029-02-28');
    expect(nextOccurrence('2031-02-28', 'yearly', 29, 2)).toBe('2032-02-29');
    expect(todayUtc(new Date('2027-01-01T00:00:00Z'))).toBe('2027-01-01');
  });
});
