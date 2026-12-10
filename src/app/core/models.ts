export type IdeaStatus = 'Draft' | 'Submitted' | 'Under Review' | 'Approved' | 'Needs Revision' | 'Rejected' | 'Parked';
/** Statuses a shared (non-draft) idea can have, in workflow order. */
export const STATUS_OPTIONS: IdeaStatus[] = ['Submitted', 'Under Review', 'Needs Revision', 'Approved', 'Rejected', 'Parked'];
export const DEPARTMENTS = ['QA', 'Dev', 'DevOps', 'DBA', 'PMO', 'Admin', 'Finance', 'Product', 'Security', 'HR'];
export type Decision = 'Approved' | 'Needs Revision' | 'Rejected' | 'Parked';
export type ImplStatus = 'Not started' | 'In progress' | 'At risk' | 'Completed';
export const IMPL_STATUSES: ImplStatus[] = ['Not started', 'In progress', 'At risk', 'Completed'];
export type AnswerKind = 'problem' | 'impact' | 'cost' | 'strategy' | 'detail';
/** 'ai' is used for comments IdeaSphere AI posts (e.g. merges); people post as reviewer, author or contributor. */
export type CommentRole = 'reviewer' | 'author' | 'contributor' | 'ai';
export const MAX_DESCRIPTION_WORDS = 500;

export interface FollowUpAnswer {
  kind: AnswerKind;
  /** Set for answers to an AI question (one answer per question; saving again replaces it). */
  questionId?: string | null;
  question: string;
  answer: string;
  askedAt: string;
  answeredAt: string;
}

export interface Comment {
  author: string;
  role: CommentRole;
  text: string;
  at: string;
}

export interface ActivityEntry {
  text: string;
  at: string;
  by: string;
}

export interface Milestone {
  id: number;
  name: string;
  due: string;
  done: boolean;
}

export interface Metric {
  id: number;
  name: string;
  planned: number;
  actual: number;
  /** "hours" metrics are worth money (D10); counts are not. */
  unit?: string;
}

/** D10: one month's value of one metric. */
export interface ImpactReading {
  metricId: number;
  period: string; // YYYY-MM
  value: number;
}

export type ImpactPeriod = 'Demo month' | 'Q1 Pilot' | 'Full Rollout';
export const IMPACT_PERIODS: ImpactPeriod[] = ['Demo month', 'Q1 Pilot', 'Full Rollout'];

export interface Implementation {
  owner: string;
  status: ImplStatus;
  /** People working on it. */
  resources: number;
  duration: string;
  /** Period the impact metrics cover. */
  period: ImpactPeriod;
  milestones: Milestone[];
  metrics: Metric[];
  readings?: ImpactReading[];
  /** D10: the latest reported month, its hours and rupees, and the rupees of every month so far. */
  impact?: { period: string; hours: number; inr: number; totalInr: number } | null;
}

export type TagFacet = 'type' | 'priority' | 'topic' | 'tech' | 'beneficiary';
export const TAG_FACETS: Array<[TagFacet, string]> = [
  ['type', 'Type'],
  ['priority', 'Company priority'],
  ['topic', 'Topic'],
  ['tech', 'Technology'],
  ['beneficiary', 'Who benefits'],
];

/** A tag on an idea. `ai` = suggested by AI Triage (replaced when it re-runs); author/reviewer = a person's choice. */
export interface IdeaTag {
  slug: string;
  label: string;
  facet: TagFacet;
  source: 'ai' | 'author' | 'reviewer';
}

/** An entry of the fixed tag list. */
export interface TagInfo {
  slug: string;
  label: string;
  facet: TagFacet;
}

export interface Idea {
  id: string;
  title: string;
  department: string;
  problem: string;
  solution: string;
  expectedImpact: string;
  submittedAt: string;
  submittedBy: string;
  status: IdeaStatus;
  /** Answers given in the AI follow-up chat. */
  answers: FollowUpAnswer[];
  /** How many answers the current scorecard includes. */
  evaluatedAnswers: number;
  comments: Comment[];
  activity: ActivityEntry[];
  links: string[];
  /** The idea this one was merged into, if any. */
  mergedInto: string | null;
  /** Names of the people who support (like) the idea. */
  likedBy: string[];
  /** The reviewer's reason for the latest decision. */
  decisionRationale: string;
  /** 1 + times the idea was adjusted and reshared with AI. */
  revision: number;
  /** When the idea entered its current stage (Submitted + Under Review count as one: with the committee). */
  stageSince?: string;
  implementation?: Implementation | null;
  /** Active tags, AI-suggested and person-made (removed ones are not included). */
  tags?: IdeaTag[];
}

export interface IdeaDraft {
  title: string;
  department: string;
  problem: string;
  solution: string;
  expectedImpact: string;
}

/** One "Description" field holds problem and solution: it is stored in both (Problem is capped at 2000 characters). */
/**
 * D4: the status names submitters see; reviewers keep the internal names. The one place for this mapping (the
 * status pill uses it). Other statuses read the same for everyone.
 */
export const SUBMITTER_STATUS: Record<string, string> = {
  'Under Review': 'With committee',
  'Needs Revision': 'Needs your changes',
  Parked: 'On hold',
  Rejected: 'Not taken forward',
};

export function statusLabel(status: string, reviewer: boolean): string {
  return reviewer ? status : (SUBMITTER_STATUS[status] ?? status);
}

export function descriptionOf(idea: Pick<Idea, 'problem' | 'solution'>): string {
  const p = idea.problem.trim();
  const s = idea.solution.trim();
  if (!p || s.startsWith(p.slice(0, 1990))) return s;
  return `${p}\n\n${s}`;
}

export function draftFrom(title: string, department: string, description: string): IdeaDraft {
  const d = description.trim();
  return { title: title.trim(), department, problem: d.slice(0, 2000), solution: d, expectedImpact: '' };
}

export const wordCount = (text: string) => (text.trim() ? text.trim().split(/\s+/).length : 0);

/** Milestones done, as a whole percentage. */
export function progressOf(impl: Implementation | null | undefined): number {
  const ms = impl?.milestones ?? [];
  return ms.length ? Math.round((ms.filter((m) => m.done).length / ms.length) * 100) : 0;
}

// ---------- projects ----------

export type ProjectStatus = 'Planning' | 'In Progress' | 'On Hold' | 'Completed';
export const PROJECT_STATUS_OPTIONS: ProjectStatus[] = ['Planning', 'In Progress', 'On Hold', 'Completed'];
export type ProjectHealth = 'On Track' | 'At Risk' | 'Delayed';
export const PROJECT_HEALTH_OPTIONS: ProjectHealth[] = ['On Track', 'At Risk', 'Delayed'];
export const PROJECT_ROLES = ['PMO', 'Devs', 'QAs', 'DevOps', 'AI Engineers'] as const;
export type ProjectRole = (typeof PROJECT_ROLES)[number];
export type Priority = 'High' | 'Medium' | 'Low';
export const PRIORITIES: Priority[] = ['High', 'Medium', 'Low'];
export type TaskStatus = 'todo' | 'in_progress' | 'done';
export const TASK_COLUMNS: Array<[TaskStatus, string]> = [
  ['todo', 'To Do'],
  ['in_progress', 'In Progress'],
  ['done', 'Done'],
];

export interface RoleAllocation {
  count: number;
  hours: number;
}

export interface Costing {
  laborCost: number;
  infraCost: number;
  toolingCost: number;
  contingencyCost: number;
  totalCost: number;
}

export interface Project {
  id: string;
  name: string;
  description: string;
  ideaIds: string[];
  owner: string;
  department: string;
  status: ProjectStatus;
  health: ProjectHealth;
  duration: string;
  startDate: string;
  targetDate: string;
  team: string[];
  /** % of tasks done (milestones when there are no tasks). */
  progress: number;
  tasksDone: number;
  tasksTotal: number;
  openRisks: number;
  roles: Record<ProjectRole, RoleAllocation>;
  totalResources: number;
  totalHours: number;
  costing: Costing;
  budgetSpent: number;
  expectedRoi: string;
  successMetrics: string;
  notes: string;
  createdBy: string;
  createdAt: string;
}

export interface Task {
  id: number;
  title: string;
  assignee: string;
  due: string;
  priority: Priority;
  status: TaskStatus;
}

export interface MyTask extends Task {
  projectId: string;
  projectName: string;
}

export interface Risk {
  id: number;
  text: string;
  severity: Priority;
  status: 'open' | 'resolved';
}

export interface ProjectDetail extends Project {
  canEdit: boolean;
  ideas: Array<{ id: string; title: string; status: IdeaStatus; author: string }>;
  tasks: Task[];
  milestones: Milestone[];
  risks: Risk[];
  /** Newest first. */
  activity: Array<{ text: string; actor: string; at: string }>;
  progressHistory: Array<{ date: string; value: number }>;
}

export interface NewProject {
  name: string;
  ideaIds: string[];
  description: string;
  owner: string;
  department: string;
  status: ProjectStatus;
  duration: string;
  startDate: string;
  targetDate: string;
  team: string[];
  roles: Record<ProjectRole, RoleAllocation>;
  costing: Omit<Costing, 'totalCost'>;
  successMetrics: string;
  expectedRoi: string;
}

/** Days until the target date (negative when late), or null without one. */
export function daysRemaining(targetDate: string): number | null {
  if (!targetDate) return null;
  const [y, m, d] = targetDate.split('-').map(Number);
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.round((new Date(y, m - 1, d).getTime() - today.getTime()) / 864e5);
}

// ---------- people, notifications, insights ----------

export interface Person {
  name: string;
  department: string;
  role: 'Submitter' | 'Reviewer';
}

export type NotificationKind = 'idea' | 'comment' | 'project' | 'risk' | 'system';

export interface AppNotification {
  id: number;
  kind: NotificationKind;
  text: string;
  link: string;
  at: string;
  read: boolean;
}

export interface Notifications {
  items: AppNotification[];
  unread: number;
}

export type DateRange = '1m' | '3m' | '6m' | '12m';

export interface IdeaSummary {
  id: string;
  title: string;
  department: string;
  author: string;
  status: IdeaStatus;
  /** Overall AI score out of 10, or null when not scored. */
  score: number | null;
  submittedAt: string;
}

export interface Dashboard {
  kpis: {
    totalIdeas: number;
    totalIdeasDelta: number | null;
    approved: number;
    approvedDelta: number | null;
    pendingReview: number;
    activeProjects: number;
    completedProjects: number;
  };
  statusBreakdown: Array<{ status: IdeaStatus; count: number }>;
  pipeline: Array<{ stage: string; count: number }>;
  projectHealth: Array<{ health: ProjectHealth; count: number }>;
  activeProjectsTotal: number;
  recentIdeas: IdeaSummary[];
  activity: Array<{ kind: 'idea' | 'project'; ref: string; text: string; actor: string; at: string }>;
}

export interface Reports {
  trend: Array<{ month: string; new: number; approved: number; cumulative: number }>;
  projectPerformance: { onTrackPct: number; breakdown: Array<{ health: ProjectHealth; count: number }>; active: number };
  topContributors: Array<{ name: string; ideas: number; approved: number }>;
  byDepartment: Array<{ department: string; count: number }>;
  criteria: Array<{ name: string; avg: number }>;
  impact: Array<{ ideaId: string; idea: string; metric: string; planned: number; actual: number }>;
  summary: { totalIdeas: number; approvalRate: number; avgScore: number; budgetTotal: number; budgetSpent: number; projects: number };
}
