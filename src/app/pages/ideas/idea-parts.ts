/** Pieces shared by the idea page and the review workspace. */
import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal, type OnInit } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { AuthService } from '../../core/auth.service';
import { IdeaStore } from '../../core/idea-store.service';
import { ToastService } from '../../core/toast.service';
import { formatDateTime } from '../../core/date';
import { DEPARTMENTS, MAX_DESCRIPTION_WORDS, descriptionOf, draftFrom, wordCount, type ActivityEntry, type Comment, type Idea } from '../../core/models';
import { score10, scorecard, similarIdeas } from '../../core/scorecard';
import { AvatarComponent, ConfirmService, IconComponent, ModalComponent } from '../../ui/ui';

/** Statuses the author (or a reviewer) can still adjust and reshare. */
export const EDITABLE = ['Draft', 'Submitted', 'Needs Revision', 'Under Review', 'Parked'];

/** Overall AI score out of 10 (one decimal). */
export const ideaScore = (idea: Idea) => Number(score10(scorecard(idea).overall));

/** The six criteria with bars; hover a row for the AI's reason. */
@Component({
  selector: 'app-scorecard',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [IconComponent],
  template: `
    @for (c of card().criteria; track c.name) {
      <div class="score-row" [class.pending]="c.pending" [attr.data-tip]="c.name + '\n' + c.caption">
        <span [class.small]="compact()">{{ c.name }}</span>
        <div class="bar">
          @if (!c.pending) {
            <span [style.width.%]="c.value * 10"></span>
          }
        </div>
        <span class="right bold small">
          @if (c.pending) {
            <span class="muted">Pending</span>
          } @else {
            {{ c.value }}/10
          }
        </span>
      </div>
    }
    @if (pending()) {
      <div class="callout warn mt-8">
        <svg icon="info" class="sm"></svg>
        <span class="small">{{ pending() }} criteria pending: answer the AI follow-up (cost or effort, company priority), then re-run the evaluation.</span>
      </div>
    }
    <div class="xs muted mt-8 row gap-4"><svg icon="sparkles" class="sm"></svg> Built-in IdeaSphere AI · hover a criterion for its rationale</div>
  `,
})
export class ScorecardComponent {
  readonly idea = input.required<Idea>();
  readonly compact = input(false);
  protected readonly card = computed(() => scorecard(this.idea()));
  protected readonly pending = computed(() => this.card().criteria.filter((c) => c.pending).length);
}

/** Overlapping ideas found by the AI; reviewers can link them or merge this idea into one. */
@Component({
  selector: 'app-similar-list',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, IconComponent],
  template: `
    @for (m of matches(); track m.id) {
      <div class="list-item" style="padding: 10px 0; align-items: flex-start">
        <span class="list-icon tone-amber"><svg icon="link"></svg></span>
        <div class="grow">
          <a class="small bold" [routerLink]="['/ideas', m.id]">{{ m.id }} · {{ m.title }}</a>
          <div class="xs muted mt-4">{{ m.department }} · {{ m.status }}</div>
          <div class="xs mt-4">{{ m.explanation }}</div>
          @if (reviewer()) {
            <div class="row gap-6 mt-8">
              <button type="button" class="btn xs" [disabled]="m.linked || busy()" (click)="link(m.id)"><svg icon="link" class="sm"></svg> {{ m.linked ? 'Linked' : 'Link' }}</button>
              <button type="button" class="btn xs" [disabled]="!!idea().mergedInto || busy()" (click)="merge(m.id)"><svg icon="merge" class="sm"></svg> Merge into</button>
            </div>
          }
        </div>
        <span class="pill" [class.s-NeedsRevision]="m.pct >= 50" [class.s-UnderReview]="m.pct < 50" data-tip="Similarity score\nTF-IDF text match + shared domain concepts">{{ m.pct }}%</span>
      </div>
    } @empty {
      <div class="small muted">No overlapping ideas detected.</div>
    }
  `,
})
export class SimilarListComponent {
  readonly idea = input.required<Idea>();
  readonly reviewer = input(false);
  readonly limit = input(4);
  private readonly store = inject(IdeaStore);
  private readonly toast = inject(ToastService);
  private readonly confirm = inject(ConfirmService);
  protected readonly busy = signal(false);

  protected readonly matches = computed(() =>
    similarIdeas(this.idea(), this.store.shared().filter((i) => i.id !== this.idea().id))
      .slice(0, this.limit())
      .map((m) => {
        const other = this.store.byId(m.idea.id);
        const shared = m.shared.slice(0, 3).join(', ').toLowerCase();
        return {
          id: m.idea.id,
          title: m.idea.title,
          department: other?.department ?? '',
          status: other?.status ?? '',
          pct: Math.round(m.score * 100),
          explanation: m.label + (shared ? `: both cover ${shared}.` : '.'),
          linked: this.idea().links.includes(m.idea.id),
        };
      }),
  );

  protected async link(other: string): Promise<void> {
    this.busy.set(true);
    if (await this.store.linkIdeas(this.idea().id, other)) this.toast.show(`Linked ${this.idea().id} ↔ ${other}`);
    this.busy.set(false);
  }

  protected async merge(other: string): Promise<void> {
    const id = this.idea().id;
    const ok = await this.confirm.ask('Merge idea?', `${id} will be parked and merged into ${other}. Both ideas stay linked.`, 'Merge');
    if (!ok) return;
    this.busy.set(true);
    if (await this.store.merge(id, other)) this.toast.show('Ideas merged');
    this.busy.set(false);
  }
}

/** Newest-first activity timeline. */
@Component({
  selector: 'app-timeline',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @for (t of items(); track $index) {
      <div class="tl-item" [class]="tone(t.text)">
        <div class="t">{{ t.text }}</div>
        <div class="s">{{ when(t.at) }} · {{ t.by }}</div>
      </div>
    } @empty {
      <div class="small muted">No activity yet.</div>
    }
  `,
  host: { class: 'timeline' },
})
export class TimelineComponent {
  readonly activity = input.required<ActivityEntry[]>();
  readonly limit = input(8);
  protected readonly items = computed(() => [...this.activity().slice(-this.limit())].reverse());
  protected readonly when = formatDateTime;
  protected tone(t: string): string {
    return /approved|completed/i.test(t) ? 'green' : /reject|parked|merged/i.test(t) ? 'red' : /review|revision|feedback/i.test(t) ? 'amber' : '';
  }
}

/** Discussion thread; the post box is shown when `canPost`. */
@Component({
  selector: 'app-comments',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormsModule, AvatarComponent],
  template: `
    @if (comments().length) {
      <div class="chat">
        @for (c of comments(); track $index) {
          @let mine = c.author === me();
          <div class="msg" [class.me]="mine">
            @if (c.role === 'ai') {
              <span class="avatar sm" style="background: var(--primary)">AI</span>
            } @else {
              <span [avatar]="c.author" class="sm"></span>
            }
            <div class="grow" [style.display]="mine ? 'flex' : null" [style.flex-direction]="mine ? 'column' : null" [style.align-items]="mine ? 'flex-end' : null">
              <div class="bubble">
                <div class="row between gap-16 xs"><b>{{ c.author }}</b><span class="muted">{{ roleLabel[c.role] }}</span></div>
                <div class="mt-4" style="white-space: pre-wrap">{{ c.text }}</div>
              </div>
              <div class="time">{{ when(c.at) }}</div>
            </div>
          </div>
        }
      </div>
    } @else {
      <div class="small muted">No comments yet. Start the discussion below.</div>
    }
    @if (canPost()) {
      <form class="chat-reply" (ngSubmit)="post()">
        <input class="input" name="text" maxlength="2000" [placeholder]="placeholder()" aria-label="Comment" [ngModel]="text()" (ngModelChange)="text.set($event)" />
        <button type="submit" class="btn primary" [disabled]="busy()">Post</button>
      </form>
    }
  `,
})
export class CommentsComponent {
  readonly ideaId = input.required<string>();
  readonly comments = input.required<Comment[]>();
  readonly canPost = input(true);
  readonly placeholder = input('Share feedback or support…');
  private readonly store = inject(IdeaStore);
  private readonly auth = inject(AuthService);
  protected readonly me = computed(() => this.auth.user()?.name ?? '');
  protected readonly text = signal('');
  protected readonly busy = signal(false);
  protected readonly when = formatDateTime;
  protected readonly roleLabel: Record<Comment['role'], string> = { reviewer: 'Reviewer', author: 'Author', contributor: 'Contributor', ai: 'IdeaSphere AI' };

  protected async post(): Promise<void> {
    const t = this.text().trim();
    if (!t) return;
    this.busy.set(true);
    if (await this.store.addComment(this.ideaId(), t)) this.text.set('');
    this.busy.set(false);
  }
}

/** "Adjust & reshare with AI": edits the idea and re-runs the evaluation as the next revision. */
@Component({
  selector: 'app-edit-idea',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormsModule, ModalComponent, IconComponent],
  template: `
    <app-modal [title]="'Adjust & reshare with AI · ' + idea().id" [wide]="true" (closed)="closed.emit()">
      <form class="form-grid" (ngSubmit)="save()">
        <div class="field full">
          <label for="e-title">Idea title</label>
          <input class="input" id="e-title" name="title" maxlength="200" [ngModel]="title()" (ngModelChange)="title.set($event)" />
        </div>
        <div class="field full">
          <label for="e-dept">Department</label>
          <select class="select" id="e-dept" name="department" [ngModel]="department()" (ngModelChange)="department.set($event)">
            @for (d of departments; track d) {
              <option [value]="d">{{ d }}</option>
            }
          </select>
        </div>
        <div class="field full">
          <label for="e-desc">Description</label>
          <textarea class="textarea" id="e-desc" name="description" rows="9" [ngModel]="description()" (ngModelChange)="description.set($event)"></textarea>
          <span class="hint" [class.word-over]="words() > max">{{ words() }} / {{ max }} words</span>
        </div>
        <div class="callout info full">
          <svg icon="sparkles" class="sm"></svg>
          <span class="small">Resharing creates revision v{{ idea().revision + 1 }} and re-runs the AI evaluation.{{ idea().status === 'Needs Revision' ? ' The idea moves back to Submitted.' : '' }}</span>
        </div>
      </form>
      <div footer>
        <button type="button" class="btn" (click)="closed.emit()">Cancel</button>
        <button type="button" class="btn primary" [disabled]="busy()" (click)="save()"><svg icon="refresh"></svg> Reshare with AI</button>
      </div>
    </app-modal>
  `,
})
export class EditIdeaComponent implements OnInit {
  readonly idea = input.required<Idea>();
  readonly closed = output<void>();
  private readonly store = inject(IdeaStore);
  private readonly toast = inject(ToastService);

  protected readonly departments = DEPARTMENTS;
  protected readonly max = MAX_DESCRIPTION_WORDS;
  protected readonly title = signal('');
  protected readonly department = signal('');
  protected readonly description = signal('');
  protected readonly words = computed(() => wordCount(this.description()));
  protected readonly busy = signal(false);

  ngOnInit(): void {
    const i = this.idea();
    this.title.set(i.title);
    this.department.set(i.department);
    this.description.set(descriptionOf(i));
  }

  protected async save(): Promise<void> {
    if (!this.title().trim() || !this.description().trim()) return this.toast.error('Add a title and a description.');
    if (this.words() > this.max) return this.toast.error(`Description must be ${this.max} words or fewer.`);
    this.busy.set(true);
    const change = await this.store.reviseIdea(this.idea().id, draftFrom(this.title(), this.department(), this.description()));
    this.busy.set(false);
    if (!change) return;
    this.toast.show(`Reshared as v${this.store.byId(this.idea().id)?.revision ?? ''}: score ${score10(change.before)} → ${score10(change.after)}/10`);
    this.closed.emit();
  }
}
