import { Injectable, computed, effect, inject, signal, untracked } from '@angular/core';
import { firstValueFrom, type Observable } from 'rxjs';
import type { AnswerKind, Decision, Idea, IdeaDraft, NewProject, Person, Project, ProjectDetail, TagInfo } from './models';
import { QUESTIONS, scorecard, similarIdeas, suggestionsFor } from './scorecard';
import { OVERLAP_AT } from './engine';
import { Api, errorMessage, type DeliveryForm, type EvaluationSnapshot, type MetricsForm, type OverlapSnapshot } from './api.service';
import { ToastService } from './toast.service';
import { AuthService } from './auth.service';

export type LoadState = 'loading' | 'ready' | 'error';

/**
 * App state backed by the IdeaSphere API (FastAPI + Supabase PostgreSQL). Ideas and projects load after login
 * and are cleared on logout. Everyone sees every shared idea (the API leaves out other people's drafts).
 * The AI engine runs here in the browser: its scorecard and closest overlap are sent to the API to be stored.
 */
@Injectable({ providedIn: 'root' })
export class IdeaStore {
  private readonly api = inject(Api);
  private readonly toast = inject(ToastService);
  private readonly auth = inject(AuthService);

  private readonly list = signal<Idea[]>([]);
  private readonly projectList = signal<Project[]>([]);
  private readonly peopleList = signal<Person[]>([]);

  readonly ideas = this.list.asReadonly();
  readonly projects = this.projectList.asReadonly();
  /** Active accounts (for owners, teams and assignees). Loaded on first use. */
  readonly people = this.peopleList.asReadonly();
  readonly loadState = signal<LoadState>('loading');
  readonly loadError = signal('');

  /** The logged-in user's own ideas, drafts included. */
  readonly mine = computed(() => {
    const name = this.auth.user()?.name.toLowerCase();
    return name ? this.list().filter((i) => i.submittedBy.toLowerCase() === name) : [];
  });
  /** Ideas everyone can see (no drafts). */
  readonly shared = computed(() => this.list().filter((i) => i.status !== 'Draft'));
  /** Waiting for a reviewer: Submitted or Under Review. */
  readonly pendingCount = computed(() => this.list().filter((i) => i.status === 'Submitted' || i.status === 'Under Review').length);

  constructor() {
    // Load when someone logs in, clear when they log out (another user must not see the old lists).
    const who = computed(() => this.auth.user()?.name ?? '');
    effect(() => {
      const name = who();
      untracked(() => {
        this.list.set([]);
        this.projectList.set([]);
        this.peopleList.set([]);
        if (name) {
          void this.load();
          void this.loadProjects();
        } else this.loadState.set('loading');
      });
    });
  }

  async load(): Promise<void> {
    this.loadState.set('loading');
    try {
      this.list.set(await firstValueFrom(this.api.ideas()));
      this.loadState.set('ready');
    } catch (e) {
      this.loadError.set(errorMessage(e));
      this.loadState.set('error');
    }
  }

  async loadProjects(): Promise<void> {
    try {
      this.projectList.set(await firstValueFrom(this.api.projects()));
    } catch (e) {
      this.toast.error(errorMessage(e));
    }
  }

  async loadPeople(): Promise<Person[]> {
    if (!this.peopleList().length) {
      try {
        this.peopleList.set(await firstValueFrom(this.api.people()));
      } catch (e) {
        this.toast.error(errorMessage(e));
      }
    }
    return this.peopleList();
  }

  /** Reloads ideas quietly (e.g. after a project added entries to their timelines). */
  async refresh(): Promise<void> {
    try {
      this.list.set(await firstValueFrom(this.api.ideas()));
    } catch {
      /* the next action or reload shows the error */
    }
  }

  byId(id: string | null | undefined): Idea | undefined {
    return this.list().find((i) => i.id === id);
  }

  isMine(idea: Idea): boolean {
    return idea.submittedBy.toLowerCase() === (this.auth.user()?.name ?? '').toLowerCase();
  }

  // ---------- idea actions (each resolves to null / false when the API refuses; the error is shown as a toast) ----------

  /** Submits the idea for AI review, or saves it as a draft. Resolves to the new idea's id. */
  async submitIdea(draft: IdeaDraft, asDraft: boolean): Promise<string | null> {
    const asIdea = this.preview(draft);
    const top = asDraft ? undefined : similarIdeas(asIdea, this.shared())[0];
    const overlap: OverlapSnapshot | undefined =
      top && top.score >= OVERLAP_AT
        ? { ideaId: top.idea.id, similarity: Math.min(1, Number(top.score.toFixed(3))), label: top.label, shared: top.shared, onlyThis: top.onlyA, onlyOther: top.onlyB }
        : undefined;
    const saved = await this.send(this.api.submit({ ...draft, draft: asDraft, evaluation: this.snapshot(asIdea, 0), overlap }));
    return saved ? saved[0].id : null;
  }

  /** D1 autosave: creates the draft the first time, then updates it. Resolves to the draft's id. */
  async saveDraft(draft: IdeaDraft, id: string | null): Promise<string | null> {
    if (!id) return this.submitIdea(draft, true);
    return (await this.reviseIdea(id, draft)) ? id : null;
  }

  /** D2: Draft -> Submitted; the backend starts the full AI review. */
  async submitDraft(id: string): Promise<boolean> {
    return !!(await this.send(this.api.submitDraft(id)));
  }

  /** Throws the author's own draft away (e.g. they added their input to an existing idea instead). */
  async discardDraft(id: string): Promise<boolean> {
    try {
      await firstValueFrom(this.api.discardDraft(id)); // 204: no body, so not through call() (null = failure there)
    } catch (e) {
      this.toast.error(errorMessage(e));
      return false;
    }
    this.list.update((list) => list.filter((i) => i.id !== id));
    return true;
  }

  /** An unsaved idea, for scoring the Submit form live. */
  preview(draft: IdeaDraft): Idea {
    return {
      ...draft,
      id: 'NEW',
      submittedAt: '',
      submittedBy: this.auth.user()?.name ?? '',
      status: 'Draft',
      answers: [],
      evaluatedAnswers: 0,
      comments: [],
      activity: [],
      links: [],
      mergedInto: null,
      likedBy: [],
      decisionRationale: '',
      revision: 1,
    };
  }

  /** Adjust & reshare with AI: saves the new text and its new scorecard. Resolves to the score change. */
  async reviseIdea(id: string, draft: IdeaDraft): Promise<{ before: number; after: number } | null> {
    const idea = this.byId(id);
    if (!idea) return null;
    const before = scorecard(idea).overall;
    const next: Idea = { ...idea, ...draft, evaluatedAnswers: idea.answers.length };
    const after = scorecard(next).overall;
    const saved = await this.send(this.api.revise(id, { ...draft, evaluation: this.snapshot(next, idea.answers.length) }));
    return saved ? { before, after } : null;
  }

  /** `question` is the text that was asked (e.g. Claude's clarifying question); defaults to the built-in one. */
  /** Saves one answer. No AI review starts; the author clicks "Update my review" when ready. */
  async answerFollowUp(id: string, kind: AnswerKind, answer: string, question?: string, questionId?: string): Promise<boolean> {
    question ??= kind === 'detail' ? 'Anything else reviewers should know?' : QUESTIONS[kind];
    return !!(await this.send(this.api.answer(id, kind, question, answer, questionId)));
  }

  /** Rescores with every answer so far and stores the new scorecard. Resolves to the score change. */
  async updateEvaluation(id: string): Promise<{ before: number; after: number } | null> {
    const idea = this.byId(id);
    if (!idea) return null;
    const before = scorecard(idea).overall;
    const after = scorecard(idea, idea.answers.length).overall;
    const saved = await this.send(this.api.saveEvaluation(id, this.snapshot(idea, idea.answers.length)));
    return saved ? { before, after } : null;
  }

  /** Support (like) an idea, or take the support back. */
  async like(id: string): Promise<boolean> {
    const r = await this.call(this.api.like(id));
    if (!r) return false;
    const me = this.auth.user()?.name ?? '';
    this.list.update((list) =>
      list.map((i) => (i.id === id ? { ...i, likedBy: r.liked ? [...i.likedBy.filter((n) => n !== me), me] : i.likedBy.filter((n) => n !== me) } : i)),
    );
    return true;
  }

  async linkIdeas(id: string, otherId: string): Promise<boolean> {
    return !!(await this.send(this.api.link(id, otherId)));
  }

  /** Merges `id` into `otherId`: the idea is parked and points to the other one. */
  async merge(id: string, otherId: string): Promise<boolean> {
    return !!(await this.send(this.api.merge(id, otherId)));
  }

  // ---------- tags ----------

  /** The fixed tag list (loaded once, on first use). */
  readonly tagList = signal<TagInfo[]>([]);
  private tagsLoading = false;

  async loadTags(): Promise<void> {
    if (this.tagList().length || this.tagsLoading) return;
    this.tagsLoading = true;
    const tags = await this.call(this.api.tags());
    if (tags) this.tagList.set(tags);
    this.tagsLoading = false;
  }

  async addTag(id: string, slug: string): Promise<boolean> {
    return !!(await this.send(this.api.addTag(id, slug)));
  }

  /** Removed tags stay removed: AI Triage will not add them back. */
  async removeTag(id: string, slug: string): Promise<boolean> {
    return !!(await this.send(this.api.removeTag(id, slug)));
  }

  async addComment(id: string, text: string): Promise<boolean> {
    return !!(await this.send(this.api.comment(id, text)));
  }

  /** Moves the idea to Under Review: the author submits it for final review, or a reviewer starts the review. */
  async withdraw(id: string): Promise<boolean> {
    return !!(await this.send(this.api.withdraw(id)));
  }

  async reportImpact(id: string, body: { period: string; values: Array<{ metricId: number; value: number }>; note: string }): Promise<boolean> {
    return !!(await this.send(this.api.reportImpact(id, body)));
  }

  async startReview(id: string): Promise<boolean> {
    return !!(await this.send(this.api.startReview(id)));
  }

  async decide(id: string, decision: Decision, rationale: string): Promise<boolean> {
    return !!(await this.send(this.api.decide(id, decision, rationale)));
  }

  async saveDelivery(id: string, form: DeliveryForm): Promise<boolean> {
    return !!(await this.send(this.api.saveDelivery(id, form)));
  }

  async saveMetrics(id: string, form: MetricsForm): Promise<boolean> {
    return !!(await this.send(this.api.saveMetrics(id, form)));
  }

  // ---------- projects ----------

  async createProject(body: NewProject): Promise<ProjectDetail | null> {
    const p = await this.call(this.api.createProject(body));
    if (p) {
      this.upsertProject(p);
      void this.refresh(); // the linked ideas got a timeline entry
    }
    return p;
  }

  /** Keeps the portfolio list in step with a project page the API returned. */
  upsertProject(p: Project): void {
    this.projectList.update((list) => (list.some((x) => x.id === p.id) ? list.map((x) => (x.id === p.id ? p : x)) : [...list, p]));
  }

  /** Runs a request; on error shows a toast and resolves to null. */
  async call<T>(request: Observable<T>): Promise<T | null> {
    try {
      return await firstValueFrom(request);
    } catch (e) {
      this.toast.error(errorMessage(e));
      return null;
    }
  }

  // ---------- helpers ----------

  /** Runs an idea write and merges the returned ideas into state. */
  /** Replaces an idea's answers (e.g. after the AI saved one in the conversation). */
  setAnswers(id: string, answers: Idea['answers']): void {
    this.list.update((list) => list.map((i) => (i.id === id ? { ...i, answers } : i)));
  }

  private async send(request: Observable<Idea[]>): Promise<Idea[] | null> {
    const changed = await this.call(request);
    if (changed?.length) {
      this.list.update((list) => {
        const byId = new Map(changed.map((i) => [i.id, i]));
        const next = list.map((i) => byId.get(i.id) ?? i);
        for (const c of changed) if (!list.some((i) => i.id === c.id)) next.unshift(c);
        return next;
      });
    }
    return changed;
  }

  /** The scorecard the engine computes for the idea with its first `answerCount` answers, in the shape the API stores. */
  private snapshot(idea: Idea, answerCount: number): EvaluationSnapshot {
    const card = scorecard(idea, answerCount);
    const e = card.evaluation;
    return {
      overallScore: card.overall,
      verdict: e.verdict,
      confidence: e.confidence,
      answerCount,
      criteria: card.criteria.map((c) => ({ name: c.name, value: c.value, caption: c.caption, pending: c.pending })),
      gaps: card.gaps,
      suggestions: suggestionsFor({ ...idea, evaluatedAnswers: answerCount }, this.shared()),
      signals: e.signals,
      model: 'rules-v1',
    };
  }
}
