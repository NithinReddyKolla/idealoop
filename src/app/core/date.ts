/** Dates from the API: timestamps are local "YYYY-MM-DD HH:mm", dates are "YYYY-MM-DD". */
const MONTHS = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ');
const pad = (n: number) => String(n).padStart(2, '0');

export function parseDate(s: string | null | undefined): Date | null {
  const m = (s ?? '').match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2}))?/);
  return m ? new Date(+m[1], +m[2] - 1, +m[3], +(m[4] ?? 0), +(m[5] ?? 0)) : null;
}

/** Today as "YYYY-MM-DD" (local). */
export function today(): string {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function addDays(date: string, days: number): string {
  const d = parseDate(date) ?? new Date();
  const x = new Date(d.getFullYear(), d.getMonth(), d.getDate() + days);
  return `${x.getFullYear()}-${pad(x.getMonth() + 1)}-${pad(x.getDate())}`;
}

/** "Dec 09, 2026" (or "Dec 09" with short). */
export function formatDate(s: string | null | undefined, short = false): string {
  const d = parseDate(s);
  if (!d) return s || '—';
  return short ? `${MONTHS[d.getMonth()]} ${pad(d.getDate())}` : `${MONTHS[d.getMonth()]} ${pad(d.getDate())}, ${d.getFullYear()}`;
}

export function formatDateTime(s: string): string {
  const d = parseDate(s);
  if (!d || s.length < 16) return formatDate(s);
  const h = d.getHours();
  return `${formatDate(s)} ${h % 12 || 12}:${pad(d.getMinutes())} ${h >= 12 ? 'PM' : 'AM'}`;
}

/** "just now", "5m ago", "3h ago", "2d ago", else the date. */
export function ago(s: string): string {
  const d = parseDate(s);
  if (!d) return s;
  const sec = (Date.now() - d.getTime()) / 1000;
  if (sec < 0) return formatDate(s);
  if (sec < 60) return 'just now';
  if (sec < 3600) return `${Math.floor(sec / 60)}m ago`;
  if (sec < 86400) return `${Math.floor(sec / 3600)}h ago`;
  if (sec < 86400 * 7) return `${Math.floor(sec / 86400)}d ago`;
  return formatDate(s);
}

/** "2026-12" -> "Dec". */
export const monthLabel = (key: string) => MONTHS[Number(key.slice(5, 7)) - 1] ?? key;

/** Before today (a due date that has passed). */
export const isPast = (date: string) => !!date && date < today();

/** Working days (Mon–Fri) from a date until today; 0 on the same day. The brief promises a decision within 5. */
export function workingDaysSince(s: string | null | undefined): number {
  const d = parseDate(s);
  if (!d) return 0;
  const day = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const now = new Date();
  const end = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  let n = 0;
  for (let x = new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1); x <= end; x.setDate(x.getDate() + 1)) {
    if (x.getDay() !== 0 && x.getDay() !== 6) n++;
  }
  return n;
}
