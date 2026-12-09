import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { toObservable, toSignal } from '@angular/core/rxjs-interop';
import { debounceTime } from 'rxjs';
import { AiService, type SimilarHit } from '../../core/ai.service';
import { Api } from '../../core/api.service';
import { IdeaStore } from '../../core/idea-store.service';
import { ToastService } from '../../core/toast.service';
import { DEPARTMENTS, MAX_DESCRIPTION_WORDS, draftFrom, wordCount } from '../../core/models';
import { QUESTIONS, nextQuestion, score10, scorecard, similarIdeas, suggestionsFor } from '../../core/scorecard';
import { IconComponent } from '../../ui/ui';
import { ScoreRingComponent } from '../../ui/charts';

const TIPS: Array<[string, string, string]> = [
  ['target', 'Problem', 'Describe the pain point and why it matters.'],
  ['users', 'Beneficiaries', 'Who benefits: teams, customers or the business?'],
  ['trend_up', 'Measurable outcome', 'Include a metric: hours saved, % reduction, $ impact.'],
];

@Component({
  selector: 'app-submit-idea',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormsModule, RouterLink, IconComponent, ScoreRingComponent],
  template: `
    <div class="page-head">
      <div class="row" style="gap: 14px">
        <span class="title-icon"><svg icon="bulb" class="lg"></svg></span>
        <div><h1>Submit a New Idea</h1><div class="sub">Turn your ideas into real impact. Share your concept with the organization.</div></div>
      </div>
    </div>

    <div class="grid g-main-side">
      <form class="card" novalidate (ngSubmit)="submit(false)">
        <div class="form-grid">
          <div class="field">
            <label for="title">Title <span class="req">*</span></label>
            <input class="input" id="title" name="title" maxlength="120" placeholder="e.g. AI-powered regression test planning"
                   [class.invalid]="tried() && !title().trim()" [ngModel]="title()" (ngModelChange)="title.set($event)" />
          </div>
          <div class="field">
            <label for="department">Department <span class="req">*</span></label>
            <select class="select" id="department" name="department" [ngModel]="department()" (ngModelChange)="department.set($event)">
              @for (d of departments; track d) {
                <option [value]="d">{{ d }}</option>
              }
            </select>
          </div>
          <div class="field full">
            <label for="description">Description <span class="req">*</span></label>
            <textarea class="textarea" id="description" name="description" rows="10"
                      placeholder="Describe the problem, how your idea solves it, who benefits, and the impact you expect (e.g. saves ~6 hours/sprint across 4 squads)."
                      [class.invalid]="tried() && !description().trim()" [ngModel]="description()" (ngModelChange)="description.set($event)"></textarea>
            <span class="hint" [class.word-over]="words() > max">{{ words() }} / {{ max }} words</span>
          </div>
        </div>
        <hr class="sep" style="margin: 20px 0 16px" />
        <div class="row between wrap">
          <a class="btn" routerLink="/ideas">Cancel</a>
          <div class="row">
            <button type="button" class="btn" [disabled]="busy()" (click)="submit(true)"><svg icon="file"></svg> Save draft</button>
            <button type="submit" class="btn primary" [disabled]="busy()"><svg icon="sparkles"></svg> Submit & get AI review</button>
          </div>
        </div>
      </form>

      <aside class="col gap-16">
        <div class="card">
          <div class="card-head"><h3 class="row gap-6"><svg icon="sparkles"></svg> AI Assistant</h3><span class="xs muted">Live</span></div>
          @if (live(); as ai) {
            <div class="row" style="gap: 16px">
              <app-score-ring [score]="ai.score" [size]="86" />
              <div class="grow">
                <div class="bold">Live idea score</div>
                <div class="xs muted">{{ ai.pending ? ai.pending + ' criteria need more detail' : 'All six criteria scored' }}</div>
              </div>
            </div>
            <div class="section-title mt-16">Checklist</div>
            <div class="col gap-6">
              @for (c of ai.checks; track c.label) {
                <div class="row small" style="gap: 8px" [style.color]="c.ok ? 'var(--good-ink)' : 'var(--muted)'"><svg [icon]="c.ok ? 'check_circle' : 'info'" class="sm"></svg>{{ c.label }}</div>
              }
            </div>
            @if (ai.tips.length) {
              <div class="section-title mt-16">Suggested improvements</div>
              <div class="col gap-6">
                @for (s of ai.tips; track s) {
                  <div class="callout info" style="padding: 8px 10px"><svg icon="sparkles" class="sm"></svg><span class="small">{{ s }}</span></div>
                }
              </div>
            }
            <div class="callout warn mt-12" style="padding: 8px 10px"><svg icon="message" class="sm"></svg><span class="small"><b>AI asks:</b> {{ ai.question }}</span></div>
            @if (semantic(); as sem) {
              @if (sem.hint) {
                <div class="callout bad mt-12" style="padding: 8px 10px"><svg icon="alert" class="sm"></svg><span class="small">{{ sem.hint }}</span></div>
              }
              @if (sem.hits.length) {
                <div class="section-title mt-16">Similar existing ideas</div>
                @for (h of sem.hits; track h.idea_id) {
                  <a class="list-item" style="padding: 8px 0" [routerLink]="['/ideas', h.idea_id]" target="_blank">
                    <span class="list-icon" [class.tone-red]="sem.likely && $first" [class.tone-amber]="!(sem.likely && $first)"><svg icon="link"></svg></span>
                    <div class="grow"><div class="small bold truncate">{{ h.title }}</div><div class="xs muted">{{ h.idea_id }} · {{ h.department }}</div></div>
                    <span class="pill s-UnderReview" data-tip="Semantic similarity (meaning, not just shared words)">{{ pct(h.similarity) }}%</span>
                  </a>
                }
              }
            } @else if (ai.similar.length) {
              <div class="section-title mt-16">Similar ideas</div>
              @for (m of ai.similar; track m.id) {
                <a class="list-item" style="padding: 8px 0" [routerLink]="['/ideas', m.id]" target="_blank">
                  <span class="list-icon tone-amber"><svg icon="link"></svg></span>
                  <div class="grow"><div class="small bold truncate">{{ m.title }}</div><div class="xs muted clamp-2">{{ m.explanation }}</div></div>
                  <span class="pill s-UnderReview">{{ m.pct }}%</span>
                </a>
              }
            }
          } @else {
            <div class="bulb-hero">
              <div style="font-size: 54px; line-height: 1">💡</div>
              <div class="bold mt-8">Big ideas make a difference!</div>
              <div class="small muted mt-4">Start typing: I'll score your idea live, flag overlaps with existing ideas, and suggest improvements.</div>
            </div>
          }
        </div>
        <div class="card">
          <div class="card-head"><h3>What makes a strong idea?</h3></div>
          <div class="col">
            @for (t of tips; track t[1]) {
              <div class="row top">
                <span class="list-icon tone-blue"><svg [icon]="t[0]"></svg></span>
                <div><div class="bold small">{{ t[1] }}</div><div class="xs muted">{{ t[2] }}</div></div>
              </div>
            }
          </div>
        </div>
      </aside>
    </div>
  `,
})
export class SubmitIdeaComponent {
  private readonly store = inject(IdeaStore);
  private readonly api = inject(Api);
  private readonly toast = inject(ToastService);
  private readonly router = inject(Router);
  private readonly ai = inject(AiService);

  /** Semantic duplicate check from the AI service (embeddings, no Claude call), refreshed as the form settles. */
  protected readonly semantic = signal<{ hits: SimilarHit[]; likely: boolean; hint: string | null } | null>(null);
  private similarSeq = 0;

  protected readonly departments = DEPARTMENTS;
  protected readonly max = MAX_DESCRIPTION_WORDS;
  protected readonly tips = TIPS;
  protected readonly title = signal('');
  protected readonly department = signal(DEPARTMENTS[0]);
  protected readonly description = signal('');
  protected readonly words = computed(() => wordCount(this.description()));
  protected readonly busy = signal(false);
  protected readonly tried = signal(false);
  protected readonly pct = (s: number) => Math.round(s * 100);

  /** The form, settled for 400 ms, so the AI panel does not recompute on every key. */
  private readonly settled = toSignal(
    toObservable(computed(() => ({ title: this.title(), department: this.department(), description: this.description() }))).pipe(debounceTime(400)),
  );

  protected readonly live = computed(() => {
    const v = this.settled();
    if (!v || (v.title.trim().length < 4 && v.description.trim().length < 15)) return null;
    const idea = this.store.preview(draftFrom(v.title, v.department, v.description));
    const card = scorecard(idea);
    const shared = this.store.shared();
    const q = nextQuestion(idea);
    return {
      score: Number(score10(card.overall)),
      pending: card.criteria.filter((c) => c.pending).length,
      checks: [
        { label: 'Title names the outcome (3+ words)', ok: v.title.trim().split(/\s+/).length >= 3 },
        { label: 'Problem and solution described (20+ words)', ok: wordCount(v.description) >= 20 },
        { label: 'Measurable outcome (hours, %, $)', ok: !card.gaps.impact },
        { label: 'Cost or effort estimate', ok: !card.gaps.cost },
        { label: 'Linked to a company priority', ok: !card.gaps.strategy },
      ],
      tips: suggestionsFor(idea, shared).slice(0, 3).map((s) => s.text),
      question: q ? QUESTIONS[q] : 'Anything else reviewers should know, such as a pilot team or a target date?',
      similar: similarIdeas(idea, shared)
        .slice(0, 3)
        .map((m) => ({
          id: m.idea.id,
          title: m.idea.title,
          pct: Math.round(m.score * 100),
          explanation: m.label + (m.shared.length ? `: both cover ${m.shared.slice(0, 3).join(', ').toLowerCase()}.` : '.'),
        })),
    };
  });

  constructor() {
    toObservable(this.settled)
      .pipe(debounceTime(300))
      .subscribe((v) => void this.checkSimilar(v?.title ?? '', v?.description ?? ''));
    // Start with the user's own department.
    void this.store.call(this.api.profile()).then((p) => {
      if (p && DEPARTMENTS.includes(p.department) && !this.title() && !this.description()) this.department.set(p.department);
    });
  }

  private async checkSimilar(title: string, description: string): Promise<void> {
    const seq = ++this.similarSeq;
    if (title.trim().length + description.trim().length < 15) return this.semantic.set(null);
    try {
      const r = await this.ai.similar(title, description);
      if (seq === this.similarSeq) this.semantic.set({ hits: r.similarIdeas.slice(0, 3), likely: r.likelyDuplicate, hint: r.hint });
    } catch {
      if (seq === this.similarSeq) this.semantic.set(null); // AI service down: the built-in matches below still show
    }
  }

  protected async submit(asDraft: boolean): Promise<void> {
    this.tried.set(true);
    if (!this.title().trim() || !this.description().trim()) return this.toast.error('Please add a title and description.');
    if (this.words() > this.max) return this.toast.error(`Description must be ${this.max} words or fewer.`);
    this.busy.set(true);
    const id = await this.store.submitIdea(draftFrom(this.title(), this.department(), this.description()), asDraft);
    this.busy.set(false);
    if (!id) return;
    if (!asDraft) this.ai.expect(id); // the backend has started the Claude review
    this.toast.show(asDraft ? 'Draft saved.' : 'Idea submitted: Claude is reviewing it now.');
    this.router.navigate(['/ideas', id]);
  }
}
