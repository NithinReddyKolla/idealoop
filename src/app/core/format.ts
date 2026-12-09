/** Small display helpers shared by the pages (money, people, colours). */
import type { IdeaStatus, ProjectHealth } from './models';

export function money(n: number): string {
  const v = Number(n || 0);
  if (Math.abs(v) >= 1000) return '$' + (v / 1000).toFixed(v >= 100000 ? 0 : 1).replace(/\.0$/, '') + 'k';
  return '$' + v.toLocaleString('en-US');
}

export const moneyFull = (n: number) => '$' + Math.round(Number(n || 0)).toLocaleString('en-US');

export function initials(name: string): string {
  return (
    String(name || '?')
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((p) => p[0].toUpperCase())
      .join('') || '?'
  );
}

const AVATAR_COLORS = ['#2563eb', '#7c3aed', '#0891b2', '#059669', '#d97706', '#db2777', '#4f46e5', '#0f766e', '#b45309', '#475569'];
export function avatarColor(name: string): string {
  let h = 0;
  for (const c of String(name || '')) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return AVATAR_COLORS[h % AVATAR_COLORS.length];
}

/** Chart palette (validated reference palette from the design). */
export const C = {
  s1: '#257de0',
  s2: '#f47230',
  s3: '#00b894',
  good: '#0aac23',
  warn: '#fbb315',
  serious: '#f18a59',
  crit: '#dc3c3d',
  neutral: '#94a3b8',
  track: '#e8edf5',
};

export const STATUS_COLOR: Record<string, string> = {
  Submitted: C.s1,
  'Under Review': C.warn,
  'Needs Revision': C.serious,
  Approved: C.good,
  Rejected: C.crit,
  Parked: C.neutral,
};
export const HEALTH_COLOR: Record<ProjectHealth, string> = { 'On Track': C.good, 'At Risk': C.warn, Delayed: C.crit };

const DEPT_TONE: Record<string, string> = {
  QA: 'blue', Dev: 'violet', DevOps: 'amber', DBA: 'orange', PMO: 'slate', Admin: 'slate', Finance: 'green', Product: 'violet', Security: 'red', HR: 'green',
};
const DEPT_ICON: Record<string, string> = {
  QA: 'bulb', Dev: 'layers', DevOps: 'gear', DBA: 'table', PMO: 'calendar', Admin: 'home', Finance: 'dollar', Product: 'target', Security: 'shield', HR: 'users',
};
export const deptTone = (d: string) => `tone-${DEPT_TONE[d] ?? 'blue'}`;
export const deptIcon = (d: string) => DEPT_ICON[d] ?? 'bulb';

/** green / amber / red / slate for a score out of 10 (null = not scored). */
export function scoreTone(score10: number | null | undefined): 'green' | 'amber' | 'red' | 'slate' {
  if (score10 == null) return 'slate';
  if (score10 >= 7.5) return 'green';
  if (score10 >= 5.5) return 'amber';
  return 'red';
}
export const TONE_COLOR = { green: C.good, amber: C.warn, red: C.crit, slate: C.neutral };

export const isPending = (s: IdeaStatus) => s === 'Submitted' || s === 'Under Review';
