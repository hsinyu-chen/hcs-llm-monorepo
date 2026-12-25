import { Component, computed, DestroyRef, inject, input, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import type { LLMProvider } from '@hcs/llm-core';
import { LLM_CONFIG_DATA, LLM_TRANSLATIONS } from './tokens.js';
import { DEFAULT_LLM_TRANSLATIONS } from './translations.js';

/**
 * The model id of the profile, with a button that asks the server for its models and a menu to pick one from.
 * Nothing is sent until the button is pressed.
 */
// Not OnPush: a form's preset writes the model id into the same settings object.
@Component({
  selector: 'hcs-llm-model-field',
  standalone: true,
  imports: [FormsModule],
  styles: [`
    :host { display: contents; }
    .model-field { min-width: 0; }
    .list-status { font-size: 0.8rem; color: #8b949e; }
    .list-status.error { color: #ff6b6b; }
  `],
  template: `
    <div class="form-group">
      <label for="llmModelId">{{ i18n().settings.modelId }}</label>
      <div class="model-field">
        <div class="input-with-action">
          <input id="llmModelId" type="text" [(ngModel)]="config.settings.modelId"
                 [placeholder]="provider().getDefaultModelId()" (ngModelChange)="configChanged.emit()">
          <button class="refresh-btn" (click)="listServerModels()" [disabled]="isListing()" [title]="i18n().settings.listModels" [attr.aria-label]="i18n().settings.listModels">
            {{ isListing() ? '...' : '🔄' }}
          </button>
        </div>
        <!-- Always rendered: screen readers announce only text added to an existing live region. -->
        <div role="status" class="list-status" [class.error]="listError()">{{ listError() || listSummary() }}</div>
      </div>
    </div>

    @if (serverModels()?.length) {
      <div class="form-group">
        <label for="llmServerModels">{{ i18n().settings.serverModels }}</label>
        <select id="llmServerModels" [ngModel]="listedModelId()" (ngModelChange)="useServerModel($event)">
          <option value="" disabled>{{ i18n().settings.chooseModel }}</option>
          @for (id of serverModels(); track $index) {
            <option [value]="id">{{ id }}</option>
          }
        </select>
      </div>
    }
  `
})
export class LLMModelFieldComponent {
  config = inject(LLM_CONFIG_DATA);
  configChanged = output<void>();

  provider = input.required<Required<Pick<LLMProvider, 'probe' | 'getDefaultModelId'>>>();

  private customTranslations = inject(LLM_TRANSLATIONS, { optional: true });
  public i18n = computed(() => this.customTranslations || DEFAULT_LLM_TRANSLATIONS);

  private listing?: AbortController;
  isListing = signal(false);
  listError = signal('');
  /** The ids the server listed for the current address and key; null before the first answer. */
  serverModels = signal<readonly string[] | null>(null);
  listSummary = computed(() => {
    const models = this.serverModels();
    return models && this.i18n().settings.serverModelCount.replace('{{count}}', String(models.length));
  });

  constructor() {
    inject(DestroyRef).onDestroy(() => this.listing?.abort());
  }

  async listServerModels() {
    this.dropServerModels();
    const listing = this.listing = new AbortController();
    this.isListing.set(true);
    try {
      const result = await this.provider().probe(this.config.settings, { signal: listing.signal });
      if (result.ok) {
        this.serverModels.set(result.models.map(m => m.id));
      } else {
        const msg = String(result.message ?? result.status ?? result.reason);
        this.listError.set(this.i18n().settings.testError.replace('{{msg}}', () => msg));
      }
    } catch (e) {
      if (!listing.signal.aborted) throw e;
    } finally {
      // After an abort the state belongs to whatever aborted it, such as the next listing.
      if (!listing.signal.aborted) this.isListing.set(false);
    }
  }

  /** The list belongs to the address and key it was read with: a form calls this when either changes. */
  dropServerModels() {
    this.listing?.abort();
    this.isListing.set(false);
    this.listError.set('');
    this.serverModels.set(null);
  }

  /** Read on every check, since the form writes the profile's settings in place. */
  listedModelId(): string {
    const id = this.config.settings.modelId;
    return id && this.serverModels()?.includes(id) ? id : '';
  }

  useServerModel(id: string) {
    this.config.settings.modelId = id;
    this.configChanged.emit();
  }
}
