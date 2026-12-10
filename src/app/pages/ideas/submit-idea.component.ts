import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { toObservable, toSignal } from '@angular/core/rxjs-interop';
import { debounceTime } from 'rxjs';
import { Api } from '../../core/api.service';
import { AuthService } from '../../core/auth.service';
import { IdeaStore } from '../../core/idea-store.service';
import { ToastService } from '../../core/toast.service';
import { DEPARTMENTS, MAX_DESCRIPTION_WORDS, draftFrom, wordCount, type AnswerKind, type Idea } from '../../core/models';
import { QUESTIONS, nextQuestion, openQuestions, score10, scorecard, similarIdeas, suggestionsFor } from '../../core/scorecard';
import { AvatarComponent, IconComponent } from '../../ui/ui';
import { ScoreRingComponent } from '../../ui/charts';

type Kind = Exclude<AnswerKind, 'detail'>;

/** How each follow-up answer is written into the refined description. */
const REFINE_LABEL: Record<Kind, string> = {
  problem: 'Problem today',
  impact: 'Who is affected and time lost',
  cost: 'Estimated effort',
  strategy: 'Company priority',
};

/** Max characters the API accepts for the description (IdeaCreate.solution). */
const MAX_CHARS = 4000;

const TIPS: Array<[string, string, string]> = [
  ['target', 'Problem', 'Describe the pain point and why it matters.'],
  ['users', 'Beneficiaries', 'Who benefits: teams, customers or the business?'],
  ['trend_up', 'Measurable outcome', 'Include a metric: hours saved, % reduction, $ impact.'],
];

@Component({
  selector: 'app-submit-idea',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormsModule, RouterLink, IconComponent, AvatarComponent, ScoreRingComponent],
  template: `
    <div class="page-head">
      <div class="row" style="gap: 14px">
        <span class="title-icon"><svg [icon]="refine() ? 'sparkles' : 'bulb'" class="lg"></svg></span>
        @if (refine(); as r) {
          <div><h1>Refine your idea</h1><div class="sub">{{ r.id }} is submitted. Answer the AI's follow-up questions to make it stronger before a reviewer looks at it.</div></div>
        } @else {
          <div><h1>Submit a New Idea</h1><div class="sub">Turn your ideas into real impact. Share your concept with the organization.</div></div>
        }
      </div>
    </div>

    @if (refine(); as r) {
      <div class="grid g-main-side">
        <div class="card">
          <div class="callout good mb-16"><svg icon="check_circle"></svg><span class="small"><b>{{ r.id }} was submitted.</b> Reviewers can already see it. If you refine it here, the new description is saved as the next version and reviewers see that one.</span></div>
          <div class="card-head"><h3 class="row gap-6"><svg icon="bot"></svg> AI follow-up</h3><span class="xs muted">Question {{ asked() }} of {{ r.questions.length }} · answer to improve your score</span></div>
          <div class="chat">
            <div class="msg"><span class="avatar sm" style="background: var(--primary)">AI</span><div><div class="bubble">Thanks for sharing “{{ title() }}”! I have {{ r.questions.length }} quick question{{ r.questions.length === 1 ? '' : 's' }} to make it stronger for the reviewers.</div></div></div>
            @for (turn of turns(); track turn.kind) {
              <div class="msg"><span class="avatar sm" style="background: var(--primary)">AI</span><div><div class="bubble">{{ question(turn.kind) }}</div></div></div>
              <div class="msg me">
                <span [avatar]="me()" class="sm"></span>
                <div style="display: flex; flex-direction: column; align-items: flex-end">
                  <div class="bubble" [style.color]="turn.answer ? null : 'var(--muted)'">{{ turn.answer || 'Skipped' }}</div>
                </div>
              </div>
            }
            @if (current(); as k) {
              <div class="msg"><span class="avatar sm" style="background: var(--primary)">AI</span><div><div class="bubble">{{ question(k) }}</div></div></div>
            } @else {
              <div class="msg"><span class="avatar sm" style="background: var(--primary)">AI</span><div><div class="bubble">{{ answeredCount() ? 'Thanks! I added your answers to the refined description below. Check it, then press Save refined idea.' : 'No problem. You can keep your idea as it is, or edit the description below.' }}</div></div></div>
            }
          </div>
          @if (current()) {
            <form class="chat-reply" (ngSubmit)="send()">
              <input class="input" name="reply" maxlength="2000" placeholder="Type your answer…" aria-label="Reply to AI" autocomplete="off"
                     [ngModel]="reply()" (ngModelChange)="reply.set($event)" />
              <button type="button" class="btn" [disabled]="busy()" (click)="skipQuestion()">Skip</button>
              <button type="submit" class="btn primary" aria-label="Send" [disabled]="busy() || !reply().trim()"><svg icon="send"></svg></button>
            </form>
          }
          <div class="field mt-16">
            <label for="refined">Refined description</label>
            <textarea class="textarea" id="refined" rows="10" [class.invalid]="refinedWords() > max || refinedText().length > maxChars"
                      [ngModel]="refinedText()" (ngModelChange)="editRefined($event)"></textarea>
            <div class="row between wrap">
              <span class="hint" [class.word-over]="refinedWords() > max">{{ refinedWords() }} / {{ max }} words</span>
              @if (edited()) {
                <button type="button" class="btn ghost xs" (click)="edited.set(false)"><svg icon="refresh" class="sm"></svg> Rebuild from my answers</button>
              } @else {
                <span class="hint">Your description plus your answers. You can edit it.</span>
              }
            </div>
          </div>
          <hr class="sep" style="margin: 20px 0 16px" />
          <div class="row between wrap">
            <button type="button" class="btn" [disabled]="busy()" (click)="finish()">{{ answeredCount() ? 'Keep original description' : 'Skip for now' }}</button>
            <button type="button" class="btn primary" [disabled]="busy() || !changed()" (click)="saveRefined()"><svg icon="check"></svg> {{ busy() ? 'Saving…' : 'Save refined idea' }}</button>
          </div>
        </div>

        <aside class="col gap-16">
          <div class="card">
            <div class="card-head"><h3 class="row gap-6"><svg icon="sparkles"></svg> AI score</h3><span class="xs muted">Live</span></div>
            <div class="row" style="gap: 16px">
              <app-score-ring [score]="refinedScore().after" [size]="86" />
              <div class="grow">
                <div class="bold">With your refinements</div>
                <div class="xs muted">Submitted version: {{ refinedScore().before }}/10</div>
                <div class="xs muted">{{ refinedScore().pending ? refinedScore().pending + (refinedScore().pending === 1 ? ' criterion still needs' : ' criteria still need') + ' detail' : 'All six criteria scored' }}</div>
              </div>
            </div>
          </div>
          <div class="card">
            <div class="card-head"><h3>What reviewers see</h3></div>
            <div class="col gap-6 small muted">
              <div class="row top" style="gap: 8px"><svg icon="file" class="sm"></svg><span>The latest description, marked as refined by you.</span></div>
              <div class="row top" style="gap: 8px"><svg icon="message" class="sm"></svg><span>Each answer to the AI follow-up, with its question.</span></div>
              <div class="row top" style="gap: 8px"><svg icon="clock" class="sm"></svg><span>The history: submitted, then refined.</span></div>
            </div>
          </div>
        </aside>
      </div>
    } @else {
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
          <a class="btn" routerLink="/dashboard">Cancel</a>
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
            @if (ai.similar.length) {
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
    }
  `,
})
export class SubmitIdeaComponent {
  private readonly store = inject(IdeaStore);
  private readonly api = inject(Api);
  private readonly toast = inject(ToastService);
  private readonly router = inject(Router);
  private readonly auth = inject(AuthService);

  protected readonly departments = DEPARTMENTS;
  protected readonly max = MAX_DESCRIPTION_WORDS;
  protected readonly tips = TIPS;
  protected readonly title = signal('');
  protected readonly department = signal(DEPARTMENTS[0]);
  protected readonly description = signal('');
  protected readonly words = computed(() => wordCount(this.description()));
  protected readonly busy = signal(false);
  protected readonly tried = signal(false);

  /** Step 2, after a successful submit: the AI follow-up questions and the refined description. */
  protected readonly refine = signal<{ id: string; questions: Kind[]; original: string } | null>(null);
  /** The chat so far: each question asked, with the answer ('' when skipped). Answers are saved as they are sent. */
  protected readonly turns = signal<Array<{ kind: Kind; answer: string }>>([]);
  protected readonly reply = signal('');
  /** The question the AI is asking now, or null when the chat is done. */
  protected readonly current = computed(() => this.refine()?.questions[this.turns().length] ?? null);
  protected readonly asked = computed(() => Math.min(this.turns().length + 1, this.refine()?.questions.length ?? 0));
  protected readonly answeredCount = computed(() => this.turns().filter((x) => x.answer).length);
  protected readonly me = computed(() => this.auth.user()?.name ?? '');
  /** The AI score when the idea was submitted, for the before / after comparison. */
  private readonly startScore = signal(0);
  protected readonly edited = signal(false);
  private readonly manual = signal('');
  protected readonly maxChars = MAX_CHARS;
  /** The original description plus each answer, until the user edits the text themselves. */
  protected readonly refinedText = computed(() => {
    if (this.edited()) return this.manual();
    const r = this.refine();
    if (!r) return '';
    const extra = this.turns()
      .filter((x) => x.answer)
      .map((x) => `${REFINE_LABEL[x.kind]}: ${x.answer}`);
    return [r.original.trim(), ...extra].join('\n\n');
  });
  protected readonly refinedWords = computed(() => wordCount(this.refinedText()));
  protected readonly changed = computed(() => {
    const r = this.refine();
    return !!r && this.refinedText().trim() !== r.original;
  });
  protected readonly refinedScore = computed(() => {
    const r = this.refine();
    const base = r ? this.store.byId(r.id) : undefined;
    if (!r || !base) return { before: 0, after: 0, pending: 0 };
    // The store already holds the answers sent in the chat; score them with the refined text.
    const next: Idea = { ...base, ...draftFrom(base.title, base.department, this.refinedText() || r.original) };
    const card = scorecard(next, next.answers.length);
    return { before: this.startScore(), after: Number(score10(card.overall)), pending: card.criteria.filter((c) => c.pending).length };
  });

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
    // Start with the user's own department.
    void this.store.call(this.api.profile()).then((p) => {
      if (p && DEPARTMENTS.includes(p.department) && !this.title() && !this.description()) this.department.set(p.department);
    });
  }

  protected async submit(asDraft: boolean): Promise<void> {
    this.tried.set(true);
    if (!this.title().trim() || !this.description().trim()) return this.toast.error('Please add a title and description.');
    if (this.words() > this.max) return this.toast.error(`Description must be ${this.max} words or fewer.`);
    this.busy.set(true);
    const id = await this.store.submitIdea(draftFrom(this.title(), this.department(), this.description()), asDraft);
    this.busy.set(false);
    if (!id) return;
    const saved = this.store.byId(id);
    const questions = !asDraft && saved ? openQuestions(saved) : [];
    if (!questions.length) {
      this.toast.show(asDraft ? `Draft saved (${id}).` : `Idea ${id} submitted.`);
      return this.finish();
    }
    // Step 2: ask the AI's follow-up questions and let the author refine the description.
    this.turns.set([]);
    this.reply.set('');
    this.edited.set(false);
    this.startScore.set(Number(score10(scorecard(saved!).overall)));
    this.refine.set({ id, questions, original: this.description().trim() });
    this.toast.show(`Idea ${id} submitted. A few quick follow-up questions from the AI…`);
    window.scrollTo({ top: 0 });
  }

  protected question(k: Kind): string {
    return QUESTIONS[k];
  }

  /** Sends the answer to the current question: saved right away, like the chat on the idea page, then rescored. */
  protected async send(): Promise<void> {
    const r = this.refine();
    const k = this.current();
    const text = this.reply().trim();
    if (!r || !k || !text) return;
    this.busy.set(true);
    const ok = await this.store.answerFollowUp(r.id, k, text);
    if (ok) {
      this.turns.update((list) => [...list, { kind: k, answer: text }]);
      this.reply.set('');
      await this.store.updateEvaluation(r.id);
    }
    this.busy.set(false);
  }

  protected skipQuestion(): void {
    const k = this.current();
    if (k) this.turns.update((list) => [...list, { kind: k, answer: '' }]);
    this.reply.set('');
  }

  protected editRefined(value: string): void {
    this.manual.set(value);
    this.edited.set(true);
  }

  /** Saves the refined description as the idea's next version, with a fresh AI score (answers are already saved). */
  protected async saveRefined(): Promise<void> {
    const r = this.refine();
    if (!r) return;
    const text = this.refinedText().trim();
    if (!text) return this.toast.error('The refined description cannot be empty.');
    if (this.refinedWords() > this.max) return this.toast.error(`The refined description must be ${this.max} words or fewer.`);
    if (text.length > MAX_CHARS) return this.toast.error(`The refined description must be ${MAX_CHARS} characters or fewer.`);
    this.busy.set(true);
    const ok = !!(await this.store.reviseIdea(r.id, draftFrom(this.title(), this.department(), text)));
    this.busy.set(false);
    if (!ok) return;
    const version = this.store.byId(r.id)?.revision;
    this.toast.show(`Refined idea saved${version ? ' as version ' + version : ''}.`);
    this.finish(true);
  }

  /** To the idea list: the Idea Library for reviewers, "My ideas" on the dashboard for employees. */
  protected finish(saved = false): void {
    if (!saved && this.answeredCount()) this.toast.show('Your answers were saved; the description is unchanged.');
    this.router.navigate([this.auth.isReviewer() ? '/ideas' : '/dashboard']);
  }
}
