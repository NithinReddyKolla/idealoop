import { ChangeDetectionStrategy, Component, ElementRef, afterRenderEffect, computed, inject, input, output, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { AuthService } from '../core/auth.service';
import { IdeaStore } from '../core/idea-store.service';
import { answerQuestion, markdownToHtml } from '../core/assistant';
import { AvatarComponent, IconComponent } from '../ui/ui';

interface Message {
  me: boolean;
  text: string;
}

/** Chat history survives closing and reopening the panel (until the page reloads or another user signs in). */
const LOG = signal<Message[]>([]);
let logOwner = '';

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
          <b>IdeaSphere AI Assistant</b>
          <div class="xs" style="color: #aab6d3">{{ ideaId() ? 'Looking at ' + ideaId() : 'Ask about ideas, overlaps, and projects' }}</div>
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
              <div class="bubble" [innerHTML]="html(m.text)"></div>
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
  private readonly logEl = viewChild.required<ElementRef<HTMLElement>>('logBox');

  protected readonly log = LOG;
  protected readonly text = signal('');
  protected readonly typing = signal(false);
  protected readonly userName = computed(() => this.auth.user()?.name ?? '');
  protected readonly firstName = computed(() => this.userName().split(' ')[0]);
  protected readonly prompts = computed(() =>
    this.auth.isReviewer()
      ? ['What better can be done for this idea?', 'Show similar & existing ideas', 'How are implementation & projects progressing?']
      : ['How can I improve my idea?', 'Show similar & existing ideas', 'How do I make my idea implementation-ready?'],
  );

  constructor() {
    if (logOwner !== this.userName()) {
      logOwner = this.userName();
      LOG.set([]);
    }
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

  protected ask(q: string): void {
    const query = q.trim();
    if (!query || this.typing()) return;
    LOG.update((l) => [...l, { me: true, text: query }]);
    this.typing.set(true);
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
}
