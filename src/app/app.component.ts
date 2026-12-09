import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { RouterOutlet } from '@angular/router';
import { ShellComponent } from './layout/shell.component';
import { ToastService } from './core/toast.service';
import { AuthService } from './core/auth.service';
import { IconComponent, TooltipComponent } from './ui/ui';

@Component({
  selector: 'app-root',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterOutlet, ShellComponent, IconComponent, TooltipComponent],
  template: `
    @if (auth.user()) {
      <app-shell />
    } @else {
      <router-outlet />
    }
    <div class="toasts" role="status" aria-live="polite">
      @for (t of toast.toasts(); track t.id) {
        <div class="toast" [class.error]="t.error"><svg [icon]="t.error ? 'alert' : 'check_circle'"></svg><span>{{ t.text }}</span></div>
      }
    </div>
    <app-tooltip />
  `,
})
export class AppComponent {
  protected readonly toast = inject(ToastService);
  protected readonly auth = inject(AuthService);
}
