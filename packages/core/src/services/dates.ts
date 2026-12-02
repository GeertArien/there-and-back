// Plain dates ("2026-07-04"), kept as UTC midnight so no time zone can shift
// them by a day.

const PLAIN_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** UTC midnight of a `YYYY-MM-DD` string, or null when it is not a real date. */
export function parsePlainDate(value: string): Date | null {
  const m = PLAIN_DATE.exec(value);
  if (!m) return null;
  const date = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  // Date.UTC rolls 2026-02-30 over to March; a real date survives the round trip.
  return formatPlainDate(date) === value ? date : null;
}

export function formatPlainDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export function addDays(date: Date, days: number): Date {
  return new Date(date.getTime() + days * 86_400_000);
}
