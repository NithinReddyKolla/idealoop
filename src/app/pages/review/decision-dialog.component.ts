import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { IdeaStore } from '../../core/idea-store.service';
import { ToastService } from '../../core/toast.service';
import type { Decision } from '../../core/models';
import { IconComponent, ModalComponent } from '../../ui/ui';

const LOOK: Record<Decision, [string, string, string]> = {
  Approved: ['Approve idea', 'success', 'check_circle'],
  Rejected: ['Reject idea', 'danger solid', 'x_circle'],
  'Needs Revision': ['Request changes', 'warn', 'refresh'],
  Parked: ['Park idea', '', 'pause'],
};

/** Records a decision with a rationale (required except for Approved). */
@Component({
  selector: 'app-decision-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormsModule, ModalComponent, IconComponent],
  template: `
    <app-modal [title]="look()[0] + ' · ' + ideaId()" (closed)="closed.emit()">
      <div class="field">
        <label for="rat">
          Decision rationale
          @if (decision() === 'Approved') {
            <span class="muted xs">(optional)</span>
          } @else {
            <span class="req">*</span>
          }
        </label>
        <textarea class="textarea" id="rat" rows="4" maxlength="1000" [class.invalid]="invalid()"
                  [placeholder]="decision() === 'Needs Revision' ? 'What should the author change before resubmitting?' : 'Why was this decision made?'"
                  [ngModel]="rationale()" (ngModelChange)="rationale.set($event)"></textarea>
        <span class="hint">The author is notified and the rationale is added to the review history.</span>
      </div>
      <div footer>
        <button type="button" class="btn" (click)="closed.emit()">Cancel</button>
        <button type="button" class="btn" [class]="look()[1]" [disabled]="busy()" (click)="save()"><svg [icon]="look()[2]"></svg> {{ look()[0] }}</button>
      </div>
    </app-modal>
  `,
})
export class DecisionDialogComponent {
  readonly ideaId = input.required<string>();
  readonly decision = input.required<Decision>();
  readonly closed = output<void>();
  private readonly store = inject(IdeaStore);
  private readonly toast = inject(ToastService);

  protected readonly look = computed(() => LOOK[this.decision()]);
  protected readonly rationale = signal('');
  protected readonly invalid = signal(false);
  protected readonly busy = signal(false);

  protected async save(): Promise<void> {
    const rationale = this.rationale().trim();
    if (this.decision() !== 'Approved' && !rationale) {
      this.invalid.set(true);
      return this.toast.error('Please add a rationale for the author.');
    }
    this.busy.set(true);
    const ok = await this.store.decide(this.ideaId(), this.decision(), rationale);
    this.busy.set(false);
    if (!ok) return;
    this.toast.show(`Decision saved: ${this.decision()}`);
    this.closed.emit();
  }
}
