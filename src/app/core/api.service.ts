import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { map, type Observable } from 'rxjs';
import type {
  AnswerKind,
  Dashboard,
  DateRange,
  Decision,
  ImpactPeriod,
  Idea,
  IdeaDraft,
  ImplStatus,
  MyTask,
  NewProject,
  Notifications,
  Person,
  Priority,
  Project,
  ProjectDetail,
  ProjectHealth,
  ProjectStatus,
  Reports,
  TagInfo,
  TaskStatus,
} from './models';

/** Base URL of the FastAPI backend. In development, proxy.conf.json forwards /api to http://localhost:8000. */
export const API_BASE = '/api';

/** Scorecard computed in the browser by the AI engine; the backend only stores it. */
export interface EvaluationSnapshot {
  overallScore: number;
  verdict: string;
  confidence: 'High' | 'Medium' | 'Low';
  answerCount: number;
  criteria: Array<{ name: string; value: number; caption: string; pending: boolean }>;
  gaps: Record<string, boolean>;
  suggestions: Array<{ kind: string; text: string }>;
  signals?: unknown;
  model?: string;
}

/** Closest existing idea found by the browser engine at submit time; the backend links the two. */
export interface OverlapSnapshot {
  ideaId: string;
  similarity: number;
  label: 'Likely duplicate' | 'Overlapping' | 'Loosely related';
  shared: string[];
  onlyThis: string[];
  onlyOther: string[];
}

/** The Delivery tracker form ("Save delivery update"). */
export interface DeliveryForm {
  owner: string;
  status: ImplStatus;
  resources: number;
  duration: string;
  milestones: Array<{ id: number; done: boolean }>;
}

/** Planned vs realised impact. */
export interface MetricsForm {
  period: ImpactPeriod;
  metrics: Array<{ id: number; planned: number; actual: number }>;
}

export interface NewIdea extends IdeaDraft {
  /** "Save draft": only the author sees it until they submit it for final review. */
  draft: boolean;
  evaluation?: EvaluationSnapshot;
  overlap?: OverlapSnapshot;
}

export interface TaskForm {
  title: string;
  assignee: string;
  due: string;
  priority: Priority;
  status: TaskStatus;
}

export interface ProjectUpdate {
  status?: ProjectStatus;
  health?: ProjectHealth;
  budgetSpent?: number;
  targetDate?: string;
}

export interface Profile {
  name: string;
  role: 'Submitter' | 'Reviewer';
  department: string;
  email: string;
}

/**
 * Client for the IdeaSphere API. Idea writes return the ideas they changed (same shape as GET /ideas);
 * project writes return the whole project page.
 */
@Injectable({ providedIn: 'root' })
export class Api {
  private readonly http = inject(HttpClient);
  private readonly base = API_BASE;

  // ---------- ideas ----------
  ideas(): Observable<Idea[]> {
    return this.http.get<Idea[]>(`${this.base}/ideas`);
  }
  submit(body: NewIdea): Observable<Idea[]> {
    return this.http.post<Idea[]>(`${this.base}/ideas`, body);
  }
  revise(id: string, body: IdeaDraft & { evaluation: EvaluationSnapshot }): Observable<Idea[]> {
    return this.http.put<Idea[]>(`${this.base}/ideas/${id}`, body);
  }
  answer(id: string, kind: AnswerKind, question: string, answer: string, questionId?: string): Observable<Idea[]> {
    return this.http.post<Idea[]>(`${this.base}/ideas/${id}/answers`, { kind, question, answer, questionId });
  }
  saveEvaluation(id: string, evaluation: EvaluationSnapshot): Observable<Idea[]> {
    return this.http.post<Idea[]>(`${this.base}/ideas/${id}/evaluations`, evaluation);
  }
  like(id: string): Observable<{ likes: number; liked: boolean }> {
    return this.http.post<{ likes: number; liked: boolean }>(`${this.base}/ideas/${id}/like`, {});
  }
  link(id: string, otherId: string): Observable<Idea[]> {
    return this.http.post<Idea[]>(`${this.base}/ideas/${id}/links`, { otherId });
  }
  merge(id: string, otherId: string): Observable<Idea[]> {
    return this.http.post<Idea[]>(`${this.base}/ideas/${id}/merge`, { otherId });
  }
  /** D2: the one Submit button (Draft -> Submitted). */
  submitDraft(id: string): Observable<Idea[]> {
    return this.http.post<Idea[]>(`${this.base}/ideas/${id}/submit`, {});
  }
  discardDraft(id: string): Observable<void> {
    return this.http.delete<void>(`${this.base}/ideas/${id}`);
  }
  comment(id: string, text: string): Observable<Idea[]> {
    return this.http.post<Idea[]>(`${this.base}/ideas/${id}/comments`, { text });
  }
  /** D7: the author withdraws the idea (it becomes Parked, "Withdrawn by author"). */
  withdraw(id: string): Observable<Idea[]> {
    return this.http.post<Idea[]>(`${this.base}/ideas/${id}/withdraw`, {});
  }
  /** D10: one month's impact figures. */
  reportImpact(id: string, body: { period: string; values: Array<{ metricId: number; value: number }>; note: string }): Observable<Idea[]> {
    return this.http.post<Idea[]>(`${this.base}/ideas/${id}/impact`, body);
  }
  startReview(id: string): Observable<Idea[]> {
    return this.http.post<Idea[]>(`${this.base}/ideas/${id}/start-review`, {});
  }
  decide(id: string, decision: Decision, rationale: string): Observable<Idea[]> {
    return this.http.post<Idea[]>(`${this.base}/ideas/${id}/decision`, { decision, rationale });
  }
  saveDelivery(id: string, form: DeliveryForm): Observable<Idea[]> {
    return this.http.put<Idea[]>(`${this.base}/ideas/${id}/delivery`, { ...form, owner: form.owner || null });
  }
  saveMetrics(id: string, form: MetricsForm): Observable<Idea[]> {
    return this.http.put<Idea[]>(`${this.base}/ideas/${id}/metrics`, form);
  }

  // ---------- tags ----------
  tags(): Observable<TagInfo[]> {
    return this.http.get<TagInfo[]>(`${this.base}/tags`);
  }
  addTag(id: string, slug: string): Observable<Idea[]> {
    return this.http.post<Idea[]>(`${this.base}/ideas/${id}/tags`, { slug });
  }
  removeTag(id: string, slug: string): Observable<Idea[]> {
    return this.http.delete<Idea[]>(`${this.base}/ideas/${id}/tags/${encodeURIComponent(slug)}`);
  }

  // ---------- projects ----------
  projects(): Observable<Project[]> {
    return this.http.get<Project[]>(`${this.base}/projects`);
  }
  project(id: string): Observable<ProjectDetail> {
    return this.http.get<ProjectDetail>(`${this.base}/projects/${id}`);
  }
  createProject(body: NewProject): Observable<ProjectDetail> {
    return this.http.post<ProjectDetail>(`${this.base}/projects`, body);
  }
  updateProject(id: string, body: ProjectUpdate): Observable<ProjectDetail> {
    return this.http.put<ProjectDetail>(`${this.base}/projects/${id}`, body);
  }
  addTask(id: string, body: TaskForm): Observable<ProjectDetail> {
    return this.http.post<ProjectDetail>(`${this.base}/projects/${id}/tasks`, body);
  }
  updateTask(id: string, taskId: number, body: Partial<TaskForm>): Observable<ProjectDetail> {
    return this.http.put<ProjectDetail>(`${this.base}/projects/${id}/tasks/${taskId}`, body);
  }
  deleteTask(id: string, taskId: number): Observable<ProjectDetail> {
    return this.http.delete<ProjectDetail>(`${this.base}/projects/${id}/tasks/${taskId}`);
  }
  addMilestone(id: string, name: string, due: string): Observable<ProjectDetail> {
    return this.http.post<ProjectDetail>(`${this.base}/projects/${id}/milestones`, { name, due });
  }
  toggleMilestone(id: string, milestoneId: number): Observable<ProjectDetail> {
    return this.http.post<ProjectDetail>(`${this.base}/projects/${id}/milestones/${milestoneId}/toggle`, {});
  }
  addRisk(id: string, text: string, severity: Priority): Observable<ProjectDetail> {
    return this.http.post<ProjectDetail>(`${this.base}/projects/${id}/risks`, { text, severity });
  }
  updateRisk(id: string, riskId: number, status: 'open' | 'resolved'): Observable<ProjectDetail> {
    return this.http.put<ProjectDetail>(`${this.base}/projects/${id}/risks/${riskId}`, { status });
  }
  myTasks(): Observable<MyTask[]> {
    return this.http.get<MyTask[]>(`${this.base}/my-tasks`);
  }
  people(): Observable<Person[]> {
    return this.http.get<Person[]>(`${this.base}/people`);
  }

  // ---------- notifications ----------
  notifications(): Observable<Notifications> {
    return this.http.get<Notifications>(`${this.base}/notifications`);
  }
  readAll(): Observable<Notifications> {
    return this.http.post<Notifications>(`${this.base}/notifications/read-all`, {});
  }
  read(id: number): Observable<Notifications> {
    return this.http.post<Notifications>(`${this.base}/notifications/${id}/read`, {});
  }

  // ---------- insights ----------
  dashboard(range: DateRange): Observable<Dashboard> {
    return this.http.get<Dashboard>(`${this.base}/dashboard`, { params: { range } });
  }
  reports(range: DateRange): Observable<Reports> {
    return this.http.get<Reports>(`${this.base}/reports`, { params: { range } });
  }

  // ---------- profile ----------
  profile(): Observable<Profile> {
    return this.http.get<Profile>(`${this.base}/me`);
  }
  updateProfile(body: { department?: string; email?: string }): Observable<Profile> {
    return this.http.put<Profile>(`${this.base}/me`, body);
  }
  /** Emits true once the password is changed (the API answers 204 with no body). */
  changePassword(current: string, next: string): Observable<boolean> {
    return this.http.put(`${this.base}/me/password`, { current, new: next }).pipe(map(() => true));
  }
}

/** Turns an HTTP error into a short message for a toast. */
export function errorMessage(e: unknown): string {
  if (e instanceof HttpErrorResponse) {
    if (e.status === 0) return 'Cannot reach the IdeaSphere API. Is the backend running?';
    const detail = e.error?.detail;
    if (typeof detail === 'string') return detail;
    if (Array.isArray(detail) && detail.length) {
      const d = detail[0];
      const field = Array.isArray(d.loc) ? d.loc[d.loc.length - 1] : '';
      return field ? `${field}: ${d.msg}` : d.msg;
    }
    return `Request failed (${e.status})`;
  }
  return e instanceof Error ? e.message : 'Something went wrong';
}
