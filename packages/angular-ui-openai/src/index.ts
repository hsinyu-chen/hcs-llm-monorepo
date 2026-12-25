import { Component, DestroyRef, inject, output, computed, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { LLM_CONFIG_DATA, LLM_TRANSLATIONS, DEFAULT_LLM_TRANSLATIONS, LLMPriceFieldsComponent } from '@hcs/llm-angular-common';
import { DEFAULT_OPENAI_MODEL_ID, OPENAI_DEFAULT_REASONING_EFFORT, OPENAI_MODEL_PRESETS, OpenAIProvider } from '@hcs/llm-provider-openai';

export * from './responses-config.js';

@Component({
  selector: 'hcs-openai-config',
  standalone: true,
  imports: [CommonModule, FormsModule, LLMPriceFieldsComponent],
  styles: [`
    .model-field { min-width: 0; }
    .list-status { font-size: 0.8rem; color: #8b949e; }
    .list-status.error { color: #ff6b6b; }
  `],
  template: `
    <div class="provider-fields">
      <div class="form-group">
        <label for="openaiPreset">{{ i18n().settings.presetModel }}</label>
        <select id="openaiPreset" (change)="applyPreset($event)">
          <option value="">{{ i18n().settings.choosePreset }}</option>
          @for (p of presets; track p.id) {
            <option [value]="p.id">{{p.id}}</option>
          }
        </select>
      </div>

      <div class="form-group">
        <label for="openaiUrl">{{ i18n().settings.baseUrl }}</label>
        <input id="openaiUrl" type="text" [(ngModel)]="config.settings.baseUrl" 
               placeholder="https://api.example.com/v1" (ngModelChange)="dropServerModels(); configChanged.emit()">
      </div>

      <div class="form-group">
        <label for="openaiKey">{{ i18n().settings.apiKey }}</label>
        <input id="openaiKey" type="password" autocomplete="new-password" [(ngModel)]="config.settings.apiKey" 
               placeholder="sk-..." (ngModelChange)="dropServerModels(); configChanged.emit()">
      </div>

      <div class="form-group">
        <label for="openaiModel">{{ i18n().settings.modelId }}</label>
        <div class="model-field">
          <div class="input-with-action">
            <input id="openaiModel" type="text" [(ngModel)]="config.settings.modelId" 
                   [placeholder]="defaultModelId" (ngModelChange)="configChanged.emit()">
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
          <label for="openaiServerModels">{{ i18n().settings.serverModels }}</label>
          <select id="openaiServerModels" [ngModel]="listedModelId()" (ngModelChange)="useServerModel($event)">
            <option value="" disabled>{{ i18n().settings.chooseModel }}</option>
            @for (id of serverModels(); track $index) {
              <option [value]="id">{{ id }}</option>
            }
          </select>
        </div>
      }

      <hcs-llm-price-fields (configChanged)="configChanged.emit()" />

      <div class="advanced-divider">{{ i18n().settings.sampling }}</div>
      
      <div class="form-grid columns-2">
          <div class="form-group-vertical">
              <label for="temp">{{ i18n().settings.temperature }}</label>
              <input id="temp" type="number" step="0.1" min="0" max="2" [placeholder]="i18n().settings.serverDefault"
                     [(ngModel)]="config.settings.temperature" (ngModelChange)="configChanged.emit()">
          </div>
          <div class="form-group-vertical">
              <label for="maxTokens">{{ i18n().settings.maxTokens }}</label>
              <input id="maxTokens" type="number" step="128" min="1" [placeholder]="i18n().settings.serverDefault"
                     [(ngModel)]="config.settings.maxOutputTokens" (ngModelChange)="configChanged.emit()">
              <small class="field-hint">{{ i18n().settings.maxTokensIncludesThinking }}</small>
          </div>
          <div class="form-group-vertical">
              <label for="freq">{{ i18n().settings.freqPenalty }}</label>
              <input id="freq" type="number" step="0.05" [placeholder]="i18n().settings.serverDefault" [(ngModel)]="config.settings.frequency_penalty" (ngModelChange)="configChanged.emit()">
          </div>
          <div class="form-group-vertical">
              <label for="pres">{{ i18n().settings.presPenalty }}</label>
              <input id="pres" type="number" step="0.05" [placeholder]="i18n().settings.serverDefault" [(ngModel)]="config.settings.presence_penalty" (ngModelChange)="configChanged.emit()">
          </div>
      </div>

      <div class="advanced-divider">{{ i18n().settings.extendedConfig }}</div>
      
      <div class="form-group-toggle">
        <label for="openaiUseChatTemplateKwargs">{{ i18n().settings.useChatTemplateKwargs }}</label>
        <input id="openaiUseChatTemplateKwargs" type="checkbox" [(ngModel)]="config.settings.additionalSettings!['useChatTemplateKwargs']" (ngModelChange)="configChanged.emit()">
      </div>

      @if (config.settings.additionalSettings!['useChatTemplateKwargs']) {
        <div class="extra-kwargs-panel">
          <div class="form-group-toggle">
            <label for="openaiEnableThinking">{{ i18n().settings.enableThinking }}</label>
            <input id="openaiEnableThinking" type="checkbox" [(ngModel)]="config.settings.additionalSettings!['enableThinking']" (ngModelChange)="configChanged.emit()">
          </div>
          @if (config.settings.additionalSettings!['enableThinking']) {
            <div class="form-group">
              <label for="openaiReasoningEffort">{{ i18n().settings.reasoningEffort }}</label>
              <select id="openaiReasoningEffort" [ngModel]="config.settings.additionalSettings!['reasoningEffort'] ?? defaultReasoningEffort"
                      (ngModelChange)="config.settings.additionalSettings!['reasoningEffort'] = $event; configChanged.emit()">
                <option value="low">Low</option>
                <option value="medium">Medium</option>
                <option value="high">High</option>
              </select>
            </div>
          }
        </div>
      }
    </div>
  `
})
export class OpenAIConfigComponent {
  config = inject(LLM_CONFIG_DATA);
  configChanged = output<void>();

  // I18n bridge
  private customTranslations = inject(LLM_TRANSLATIONS, { optional: true });
  public i18n = computed(() => this.customTranslations || DEFAULT_LLM_TRANSLATIONS);

  readonly defaultReasoningEffort = OPENAI_DEFAULT_REASONING_EFFORT;
  readonly defaultModelId = DEFAULT_OPENAI_MODEL_ID;
  readonly presets = OPENAI_MODEL_PRESETS;

  private provider = new OpenAIProvider();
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
    if (!this.config.settings.additionalSettings) {
      this.config.settings.additionalSettings = {};
    }
    inject(DestroyRef).onDestroy(() => this.listing?.abort());
  }

  async listServerModels() {
    this.dropServerModels();
    const listing = this.listing = new AbortController();
    this.isListing.set(true);
    try {
      const result = await this.provider.probe(this.config.settings, { signal: listing.signal });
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

  /** The list belongs to the address and key it was read with. */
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

  applyPreset(event: any) {
    const id = event.target.value;
    const preset = this.presets.find(p => p.id === id);
    if (preset) {
      this.config.settings.modelId = preset.id;
      this.config.settings.inputPrice = preset.listPrice.input;
      this.config.settings.cacheInputPrice = preset.listPrice.cached;
      this.config.settings.outputPrice = preset.listPrice.output;
      this.configChanged.emit();
    }
  }
}
