import { ChangeDetectionStrategy, Component, computed, effect, inject, signal, untracked, type OnDestroy } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { toObservable, toSignal } from '@angular/core/rxjs-interop';
import { debounceTime } from 'rxjs';
import { AiService, type SimilarHit } from '../../core/ai.service';
import { Api } from '../../core/api.service';
import { IdeaStore } from '../../core/idea-store.service';
import { ToastService } from '../../core/toast.service';
import { DEPARTMENTS, wordCount, type IdeaDraft } from '../../core/models';
import { ConfirmService, IconComponent } from '../../ui/ui';

const AUTOSAVE_MS = 2500;

/**
 * Submit page (D1). Three fields, optional title, autosaved draft. Live similar ideas offer "Add my input to
 * IDEA-xxx instead". One Submit button (D2): the author then lands on the idea page, where the AI review runs and
 * its questions are talked through.
 */
@Component({
  selector: 'app-submit-idea',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormsModule, RouterLink, IconComponent],
  template: `
    <div class="page-head">
      <div class="row" style="gap: 14px">
        <span class="title-icon"><svg icon="bulb" class="lg"></svg></span>
        <div><h1>Submit a New Idea</h1><div class="sub">Three short answers are enough. The AI helps with the rest.</div></div>
      </div>
    </div>

    <div class="grid g-main-side">
      <form class="card" novalidate (ngSubmit)="submit()">
        <div class="form-grid">
          <div class="field full">
            <label for="problem">Problem statement <span class="req">*</span></label>
            <textarea class="textarea" id="problem" name="problem" rows="3" maxlength="2000"
                      placeholder="e.g. QA engineers overwrite each other's staging deployments during regression runs, losing about 5 hours a week."
                      [class.invalid]="tried() && !problem().trim()" [ngModel]="problem()" (ngModelChange)="problem.set($event)"></textarea>
          </div>
          <div class="field full">
            <label for="solution">Proposed solution <span class="req">*</span></label>
            <textarea class="textarea" id="solution" name="solution" rows="4" maxlength="4000"
                      placeholder="e.g. A Teams bot that books a staging environment for 2 hours and releases it automatically when idle."
                      [class.invalid]="tried() && !solution().trim()" [ngModel]="solution()" (ngModelChange)="solution.set($event)"></textarea>
          </div>
          <div class="field full">
            <label for="impact">Expected impact <span class="muted small">(optional)</span></label>
            <input class="input" id="impact" name="impact" maxlength="1000"
                   placeholder="e.g. No overwritten deployments; about 5 hours a week saved across 4 squads."
                   [ngModel]="impact()" (ngModelChange)="impact.set($event)" />
          </div>
          <div class="field">
            <label for="title">Title <span class="muted small">(optional: the AI suggests one)</span></label>
            <input class="input" id="title" name="title" maxlength="120" placeholder="e.g. Staging environment booking bot"
                   [ngModel]="title()" (ngModelChange)="title.set($event)" />
          </div>
          <div class="field">
            <label for="department">Department</label>
            <select class="select" id="department" name="department" [ngModel]="department()" (ngModelChange)="department.set($event)">
              @for (d of departments; track d) {
                <option [value]="d">{{ d }}</option>
              }
            </select>
            @if (deptGuide(); as g) {
              <span class="hint row top gap-4"><svg icon="bulb" class="sm" style="flex: none; margin-top: 2px"></svg>
                <span>{{ g.name }} ideas usually aim at {{ g.focus }}. For example: <i>{{ g.example }}</i></span></span>
            }
          </div>
        </div>
        <hr class="sep" style="margin: 20px 0 16px" />
        <div class="row between wrap">
          <span class="xs muted row gap-4">
            @switch (saveState()) {
              @case ('saving') { <span class="spinner" style="width: 10px; height: 10px"></span> Saving draft… }
              @case ('saved') { <svg icon="check_circle" class="sm" style="color: var(--good-ink)"></svg> Draft saved{{ draftId() ? ' (' + draftId() + ')' : '' }} }
              @case ('error') { <svg icon="alert" class="sm" style="color: var(--bad-ink)"></svg> Could not save the draft }
              @default { Your draft saves automatically. }
            }
          </span>
          <div class="row">
            <a class="btn" routerLink="/dashboard">Cancel</a>
            <button type="submit" class="btn primary" [disabled]="busy()"><svg icon="send"></svg> Submit</button>
          </div>
        </div>
        <div class="xs muted mt-12 row gap-4"><svg icon="sparkles" class="sm"></svg> Your idea is reviewed by an AI model ({{ provider() }}); personal data is masked first.</div>
      </form>

      <aside class="col gap-16">
        <div class="card">
          <div class="card-head"><h3>Checklist</h3></div>
          <div class="col gap-6">
            @for (c of checks(); track c.label) {
              <div class="row small" style="gap: 8px" [style.color]="c.ok ? 'var(--good-ink)' : 'var(--muted)'"><svg [icon]="c.ok ? 'check_circle' : 'info'" class="sm"></svg>{{ c.label }}</div>
            }
          </div>
        </div>

        <div class="card">
          <div class="card-head"><h3 class="row gap-6"><svg icon="search"></svg> Similar ideas</h3></div>
          @if (similar(); as sem) {
            @if (sem.hits.length) {
              @if (sem.hint) {
                <div class="callout warn mb-8" style="padding: 8px 10px"><svg icon="alert" class="sm"></svg><span class="small">{{ sem.hint }}</span></div>
              }
              @for (h of sem.hits; track h.idea_id) {
                <div class="list-item" style="padding: 8px 0; align-items: flex-start">
                  <span class="list-icon tone-amber"><svg icon="link"></svg></span>
                  <div class="grow">
                    <a class="small bold" [routerLink]="['/ideas', h.idea_id]" target="_blank">{{ h.idea_id }} · {{ h.title }}</a>
                    <div class="xs muted">{{ h.department }} · {{ h.status }}</div>
                    <button type="button" class="btn xs mt-4" [disabled]="busy()" (click)="addInputTo(h)"><svg icon="message" class="sm"></svg> Add my input to {{ h.idea_id }} instead</button>
                  </div>
                </div>
              }
            } @else {
              <div class="small row gap-6"><svg icon="check_circle" class="sm" style="color: var(--good-ink)"></svg> No similar ideas so far.</div>
            }
          } @else {
            <div class="small muted">Start describing the problem: similar ideas show up here as you type.</div>
          }
        </div>
      </aside>
    </div>
  `,
})
export class SubmitIdeaComponent implements OnDestroy {
  private readonly store = inject(IdeaStore);
  private readonly api = inject(Api);
  private readonly toast = inject(ToastService);
  private readonly router = inject(Router);
  private readonly ai = inject(AiService);
  private readonly confirm = inject(ConfirmService);

  protected readonly departments = DEPARTMENTS;
  protected readonly problem = signal('');
  protected readonly solution = signal('');
  protected readonly impact = signal('');
  protected readonly title = signal('');
  protected readonly department = signal(DEPARTMENTS[0]);
  /** The department's focus and example idea, from the team's department question banks. */
  protected readonly deptGuide = computed(() => this.ai.departmentGuides()[this.department()] ?? null);
  protected readonly busy = signal(false);
  protected readonly tried = signal(false);
  protected readonly provider = signal('the configured model');

  /** The autosaved draft (null until the first save). */
  protected readonly draftId = signal<string | null>(null);
  protected readonly saveState = signal<'idle' | 'saving' | 'saved' | 'error'>('idle');
  private lastSaved = '';
  private saving: Promise<string | null> | null = null;

  protected readonly similar = signal<{ hits: SimilarHit[]; hint: string | null } | null>(null);
  private similarSeq = 0;

  private readonly draft = computed<IdeaDraft>(() => ({
    title: this.title().trim(),
    department: this.department(),
    problem: this.problem().trim(),
    solution: this.solution().trim(),
    expectedImpact: this.impact().trim(),
  }));
  private readonly settled = toSignal(toObservable(this.draft).pipe(debounceTime(AUTOSAVE_MS)));

  protected readonly checks = computed(() => {
    const text = `${this.problem()} ${this.solution()} ${this.impact()}`;
    return [
      { label: 'Problem statement: who has it and how often', ok: wordCount(this.problem()) >= 8 },
      { label: 'Proposed solution: specific enough to estimate', ok: wordCount(this.solution()) >= 8 },
      { label: 'Expected impact: a measurable result (hours, %, ₹)', ok: /\d/.test(text) && /(hour|%|₹|rs|lakh|day|week|month|minute|cost|save)/i.test(text) },
    ];
  });

  constructor() {
    void this.ai.loadDepartmentGuides();
    // Autosave (D1) and the live similar-ideas check (C5), once the form has settled.
    effect(() => {
      const d = this.settled();
      if (!d) return;
      untracked(() => {
        void this.autosave(d);
        void this.checkSimilar(d);
      });
    });
    void this.store.call(this.api.profile()).then((p) => {
      if (p && DEPARTMENTS.includes(p.department) && !this.problem() && !this.solution()) this.department.set(p.department);
    });
    void this.loadProvider();
  }

  private submitted = false;

  ngOnDestroy(): void {
    // After Submit the review keeps being watched, so the Library card can show "Reviewing…" until it lands.
    if (this.draftId() && !this.submitted) this.ai.stop(this.draftId()!);
  }

  private async loadProvider(): Promise<void> {
    try {
      const s = await this.ai.status();
      if (s?.model) this.provider.set(s.model.replace('openai/', 'OpenAI ').replace('ollama/', 'local ').replace('anthropic/', 'Anthropic '));
    } catch {
      /* keep the generic wording */
    }
  }

  /** Saves the draft if it changed. Resolves to its id. Concurrent calls share one save. */
  private async autosave(d: IdeaDraft): Promise<string | null> {
    if (!d.problem && !d.solution) return this.draftId();
    const key = JSON.stringify(d);
    if (key === this.lastSaved) return this.draftId();
    if (this.saving) await this.saving;
    if (key === this.lastSaved) return this.draftId();
    this.saveState.set('saving');
    // A blank title is sent as blank: the backend stores a placeholder and Triage's suggestion replaces it.
    this.saving = this.store.saveDraft(d, this.draftId());
    const id = await this.saving;
    this.saving = null;
    if (id) {
      this.draftId.set(id);
      this.lastSaved = key;
      this.saveState.set('saved');
    } else {
      this.saveState.set('error');
    }
    return id;
  }

  private async checkSimilar(d: IdeaDraft): Promise<void> {
    const seq = ++this.similarSeq;
    const text = `${d.problem} ${d.solution}`.trim();
    if (text.length < 15) return this.similar.set(null);
    try {
      const r = await this.ai.similar(d.title, `${d.problem}\n${d.solution}\n${d.expectedImpact}`);
      const hits = r.similarIdeas.filter((h) => h.idea_id !== this.draftId()).slice(0, 3);
      if (seq === this.similarSeq) this.similar.set({ hits, hint: r.likelyDuplicate ? r.hint : null });
    } catch {
      if (seq === this.similarSeq) this.similar.set(null);
    }
  }

  protected async addInputTo(hit: SimilarHit): Promise<void> {
    const ok = await this.confirm.ask(
      `Add your input to ${hit.idea_id}?`,
      `Your text is posted as a comment on "${hit.title}" and you are recorded as a contributor. This draft is then discarded.`,
      'Add my input',
    );
    if (!ok) return;
    const d = this.draft();
    const text = [d.problem && `Problem: ${d.problem}`, d.solution && `Idea: ${d.solution}`, d.expectedImpact && `Impact: ${d.expectedImpact}`]
      .filter(Boolean)
      .join('\n');
    this.busy.set(true);
    const posted = await this.store.call(this.api.comment(hit.idea_id, text.slice(0, 2000)));
    if (posted && this.draftId()) await this.store.discardDraft(this.draftId()!);
    this.busy.set(false);
    if (!posted) return;
    this.toast.show(`Your input was added to ${hit.idea_id}.`);
    void this.router.navigate(['/ideas', hit.idea_id]);
  }

  protected async submit(): Promise<void> {
    this.tried.set(true);
    if (!this.problem().trim() || !this.solution().trim()) return this.toast.error("Describe the problem and what you'd do.");
    this.busy.set(true);
    const id = await this.autosave(this.draft());
    const ok = id ? await this.store.submitDraft(id) : false;
    this.busy.set(false);
    if (!ok || !id) return;
    this.submitted = true;
    this.ai.expect(id); // the backend has started the full AI review; the idea page polls it until it lands
    this.toast.show(`Idea ${id} submitted. The AI is reviewing it: its questions appear on this page.`);
    // The next step is the conversation with the AI, so the author lands on the idea's own page.
    void this.router.navigate(['/ideas', id]);
  }
}
