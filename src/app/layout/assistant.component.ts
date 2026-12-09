import { ChangeDetectionStrategy, Component, ElementRef, afterRenderEffect, computed, inject, input, output, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { AiService, type AssistantDraft, type AssistantMode } from '../core/ai.service';
import { errorMessage } from '../core/api.service';
import { AuthService } from '../core/auth.service';
import { IdeaStore } from '../core/idea-store.service';
import { answerQuestion, markdownToHtml } from '../core/assistant';
import { AvatarComponent, IconComponent } from '../ui/ui';

interface Message {
  me: boolean;
  text: string;
  drafts?: AssistantDraft[];
}

/** Chat history survives closing and reopening the panel (until the page reloads or another user signs in). */
const LOG = signal<Message[]>([]);
let logOwner = '';
/** Claude conversation per assistant and idea, so follow-up questions keep their context. */
const SESSIONS = new Map<string, string>();

const DRAFT_LABEL: Record<string, string> = {
  merge_proposal: 'Merge proposal',
  execution_plan: 'Execution plan',
  committee_summary: 'Committee summary',
  second_opinion: 'Second opinion',
  progress_update: 'Progress update',
  refined_draft: 'Refined idea',
  idea_edit: 'Suggested edit',
};

const MODE_LABEL: Record<AssistantMode, string> = { submitter: 'Idea coach', reviewer: 'Review analyst', owner: 'Delivery assistant' };

/** Floating AI assistant: answers from the ideas, scorecards and projects in the browser (no external calls). */
@Component({
  selector: 'app-assistant',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormsModule, IconComponent, AvatarComponent],
  template: `
    <div class="assistant" role="dialog" aria-label="IdeaSphere AI Assistant">
      <header>
        <span class="avatar sm" style="background: rgba(255, 255, 255, 0.15)"><svg icon="sparkles" class="sm"></svg></span>
        <div class="grow">
          <b>IdeaSphere AI · {{ claude() ? modeLabel[mode()] : 'built-in' }}</b>
          <div class="xs" style="color: #aab6d3">{{ scope() ? 'Looking at ' + scope() : 'Ask about ideas, overlaps, and projects' }}{{ claude() ? ' · Claude' : '' }}</div>
        </div>
        <button type="button" class="x-btn" style="color: #fff" aria-label="Close" (click)="closed.emit()"><svg icon="x"></svg></button>
      </header>
      <div class="log" #logBox>
        @for (m of log(); track $index) {
          <div class="msg" [class.me]="m.me">
            @if (m.me) {
              <span [avatar]="userName()" class="sm"></span>
              <div class="bubble">{{ m.text }}</div>
            } @else {
              <span class="avatar sm" style="background: var(--primary)">AI</span>
              <div class="grow">
                <div class="bubble" [innerHTML]="html(m.text)"></div>
                @for (d of m.drafts ?? []; track $index) {
                  <details class="bubble mt-4" style="background: var(--surface-2, #f4f6fb)">
                    <summary class="xs bold" style="cursor: pointer">Draft · {{ draftLabel(d.type) }}{{ d.idea_ids.length ? ' · ' + d.idea_ids.join(', ') : '' }}</summary>
                    <div class="xs mt-4" style="white-space: pre-wrap">{{ draftText(d) }}</div>
                    <div class="xs muted mt-4">Nothing is applied automatically. Copy it, or use the buttons on the idea page.</div>
                  </details>
                }
              </div>
            }
          </div>
        } @empty {
          <div class="msg">
            <span class="avatar sm" style="background: var(--primary)">AI</span>
            <div class="bubble">
              Hi {{ firstName() }}! I can help you strengthen an idea, find overlapping ideas, or summarise implementation progress. Open an idea first
              to get idea-specific advice.
            </div>
          </div>
        }
        @if (typing()) {
          <div class="msg"><span class="avatar sm" style="background: var(--primary)">AI</span><div class="bubble"><span class="spinner"></span></div></div>
        }
      </div>
      <div style="padding: 0 12px 8px">
        <div class="chips">
          @for (p of prompts(); track p) {
            <button type="button" class="chip" (click)="ask(p)">{{ p }}</button>
          }
        </div>
      </div>
      <form (ngSubmit)="ask(text()); text.set('')">
        <input class="input" name="q" placeholder="Ask anything…" aria-label="Ask the assistant" autocomplete="off" [ngModel]="text()" (ngModelChange)="text.set($event)" />
        <button type="submit" class="btn primary" aria-label="Send"><svg icon="send"></svg></button>
      </form>
    </div>
  `,
})
export class AssistantComponent {
  readonly ideaId = input<string | null>(null);
  readonly closed = output<void>();

  private readonly auth = inject(AuthService);
  private readonly store = inject(IdeaStore);
  private readonly ai = inject(AiService);
  private readonly logEl = viewChild.required<ElementRef<HTMLElement>>('logBox');

  protected readonly log = LOG;
  protected readonly text = signal('');
  protected readonly typing = signal(false);
  protected readonly userName = computed(() => this.auth.user()?.name ?? '');
  protected readonly firstName = computed(() => this.userName().split(' ')[0]);
  protected readonly modeLabel = MODE_LABEL;
  /** Claude when the AI service is up; otherwise the built-in rules-based answers. */
  protected readonly claude = computed(() => this.ai.available() === true);
  private readonly active = computed(() => this.store.byId(this.ideaId()));
  /** Which assistant: reviewers get the analyst, owners of an approved idea the delivery assistant, everyone else the coach. */
  protected readonly mode = computed<AssistantMode>(() => {
    if (this.auth.isReviewer()) return 'reviewer';
    const impl = this.active()?.implementation;
    return impl && impl.owner === this.userName() ? 'owner' : 'submitter';
  });
  /** The idea the conversation is about. The coach only discusses the user's own ideas. */
  protected readonly scope = computed(() => {
    const i = this.active();
    if (!i) return null;
    return this.mode() !== 'submitter' || this.store.isMine(i) ? i.id : null;
  });
  protected readonly prompts = computed(() => {
    if (!this.claude()) {
      return this.auth.isReviewer()
        ? ['What better can be done for this idea?', 'Show similar & existing ideas', 'How are implementation & projects progressing?']
        : ['How can I improve my idea?', 'Show similar & existing ideas', 'How do I make my idea implementation-ready?'];
    }
    switch (this.mode()) {
      case 'reviewer':
        return this.scope()
          ? ['Should we approve this? Why?', 'Second opinion on feasibility', 'Draft feedback for the author']
          : ['Top P1 ideas right now', 'Which ideas overlap and should be merged?', 'Compare the DevOps ideas'];
      case 'owner':
        return ['Are we on track?', 'Planned vs actual impact', 'Draft this week\'s progress update'];
      default:
        return this.scope()
          ? ['Explain my scores', 'What would raise my score?', 'Rewrite my idea more clearly']
          : ['Help me shape a new idea', 'Is my idea already submitted?', 'What makes a strong idea here?'];
    }
  });

  constructor() {
    if (logOwner !== this.userName()) {
      logOwner = this.userName();
      LOG.set([]);
      SESSIONS.clear();
    }
    if (this.ai.available() === null) void this.ai.checkStatus();
    // Keep the newest message in view.
    afterRenderEffect(() => {
      this.log();
      this.typing();
      const el = this.logEl().nativeElement;
      el.scrollTop = el.scrollHeight;
    });
  }

  protected html(md: string): string {
    return markdownToHtml(md);
  }

  protected draftLabel(type: string): string {
    return DRAFT_LABEL[type] ?? type;
  }

  /** The human-readable parts of a draft (titles, summaries, lists), not raw JSON. */
  protected draftText(d: AssistantDraft): string {
    const lines: string[] = [];
    const walk = (v: unknown, key = '') => {
      if (v == null || v === '') return;
      if (Array.isArray(v)) v.forEach((x) => walk(x, key));
      else if (typeof v === 'object') Object.entries(v as Record<string, unknown>).forEach(([k, x]) => walk(x, k));
      else lines.push(`${key ? key.replace(/_/g, ' ') + ': ' : ''}${v}`);
    };
    walk(d.payload);
    return lines.slice(0, 40).join('\n');
  }

  protected ask(q: string): void {
    const query = q.trim();
    if (!query || this.typing()) return;
    LOG.update((l) => [...l, { me: true, text: query }]);
    this.typing.set(true);
    if (this.claude()) {
      void this.askClaude(query);
      return;
    }
    setTimeout(() => {
      const answer = answerQuestion(query, {
        ideas: this.store.ideas(),
        projects: this.store.projects(),
        isReviewer: this.auth.isReviewer(),
        userName: this.userName(),
        active: this.store.byId(this.ideaId()),
      });
      LOG.update((l) => [...l, { me: false, text: answer }]);
      this.typing.set(false);
    }, 350);
  }

  private async askClaude(message: string): Promise<void> {
    const mode = this.mode();
    const ideaId = this.scope();
    const key = `${mode}:${ideaId ?? ''}`;
    try {
      const r = await this.ai.ask({ mode, message, ideaId, sessionId: SESSIONS.get(key) ?? null });
      SESSIONS.set(key, r.sessionId);
      if (r.reviewTriggered && ideaId) this.ai.expect(ideaId);
      LOG.update((l) => [...l, { me: false, text: r.reply, drafts: r.drafts }]);
    } catch (e) {
      LOG.update((l) => [...l, { me: false, text: `Sorry, I couldn't reach Claude: ${errorMessage(e)}` }]);
    }
    this.typing.set(false);
  }
}
