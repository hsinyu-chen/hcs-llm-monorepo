import { ChangeDetectionStrategy, Component, inject, output, signal, computed } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { LLM_CONFIG_DATA, LLM_TRANSLATIONS, DEFAULT_LLM_TRANSLATIONS, LLMPriceFieldsComponent } from '@hcs/llm-angular-common';
import { LLAMA_REASONING_BUDGETS, LlamaCppProvider, resolveLlamaThinking } from '@hcs/llm-provider-llama-cpp';

@Component({
  selector: 'hcs-llama-config',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CommonModule, FormsModule, LLMPriceFieldsComponent],
  styles: [`
    .provider-fields { position: relative; }
    .refresh-mask {
        position: absolute;
        top: 0; left: 0; right: 0; bottom: 0;
        background: rgba(0,0,0,0.3);
        backdrop-filter: blur(2px);
        z-index: 10;
        display: flex;
        align-items: center;
        justify-content: center;
        border-radius: 8px;
        color: #fff;
        font-weight: bold;
        pointer-events: none;
    }
  `],
  template: `
    <div class="provider-fields">
      @if (isRefreshing()) {
        <div class="refresh-mask">{{ i18n().settings.refreshing }}</div>
      }

      <div class="form-group">
        <label for="llamaUrl">{{ i18n().settings.baseUrl }}</label>
        <div class="input-with-action">
          <input id="llamaUrl" type="text" [(ngModel)]="config.settings.baseUrl" 
                 placeholder="http://localhost:8080" (ngModelChange)="configChanged.emit()">
          <button class="refresh-btn" (click)="refreshModel()" [disabled]="isRefreshing()" [title]="i18n().settings.refreshModel" [attr.aria-label]="i18n().settings.refreshModel">
            {{ isRefreshing() ? '...' :'🔄' }}
          </button>
        </div>
      </div>

      <div class="form-group">
        <label for="llamaModel">{{ i18n().settings.modelId }}</label>
        <input id="llamaModel" type="text" [(ngModel)]="config.settings.modelId" 
               placeholder="local-model" (ngModelChange)="configChanged.emit()">
      </div>

      <hcs-llm-price-fields [(inputPrice)]="config.settings.inputPrice" [(cacheInputPrice)]="config.settings.cacheInputPrice"
                            [(outputPrice)]="config.settings.outputPrice" (configChanged)="configChanged.emit()" />

      <div class="advanced-divider">{{ i18n().settings.sampling }}</div>
      
      <div class="form-grid columns-3">
          <div class="form-group-vertical">
              <label for="llamaTemperature">{{ i18n().settings.temperature }}</label>
              <input id="llamaTemperature" type="number" step="0.1" [(ngModel)]="config.settings.temperature" (ngModelChange)="configChanged.emit()" [placeholder]="i18n().settings.serverDefault">
          </div>
          <div class="form-group-vertical">
              <label for="llamaFrequencyPenalty">{{ i18n().settings.freqPenalty }}</label>
              <input id="llamaFrequencyPenalty" type="number" step="0.05" [(ngModel)]="config.settings.frequency_penalty" (ngModelChange)="configChanged.emit()" [placeholder]="i18n().settings.serverDefault">
          </div>
          <div class="form-group-vertical">
              <label for="llamaPresencePenalty">{{ i18n().settings.presPenalty }}</label>
              <input id="llamaPresencePenalty" type="number" step="0.05" [(ngModel)]="config.settings.presence_penalty" (ngModelChange)="configChanged.emit()" [placeholder]="i18n().settings.serverDefault">
          </div>
          <div class="form-group-vertical">
              <label for="llamaTopP">{{ i18n().settings.topP }}</label>
              <input id="llamaTopP" type="number" step="0.05" [(ngModel)]="config.settings.additionalSettings!['topP']" (ngModelChange)="configChanged.emit()" [placeholder]="i18n().settings.serverDefault">
          </div>
          <div class="form-group-vertical">
              <label for="llamaTopK">{{ i18n().settings.topK }}</label>
              <input id="llamaTopK" type="number" step="1" [(ngModel)]="config.settings.additionalSettings!['topK']" (ngModelChange)="configChanged.emit()" [placeholder]="i18n().settings.serverDefault">
          </div>
          <div class="form-group-vertical">
              <label for="llamaMinP">{{ i18n().settings.minP }}</label>
              <input id="llamaMinP" type="number" step="0.05" [(ngModel)]="config.settings.additionalSettings!['minP']" (ngModelChange)="configChanged.emit()" [placeholder]="i18n().settings.serverDefault">
          </div>
          <div class="form-group-vertical">
              <label for="llamaRepetitionPenalty">{{ i18n().settings.repeatPenalty }}</label>
              <input id="llamaRepetitionPenalty" type="number" step="0.05" [(ngModel)]="config.settings.additionalSettings!['repetitionPenalty']" (ngModelChange)="configChanged.emit()" [placeholder]="i18n().settings.serverDefault">
          </div>
          <div class="form-group-vertical">
              <label for="llamaMaxOutputTokens">{{ i18n().settings.maxTokens }}</label>
              <input id="llamaMaxOutputTokens" type="number" step="256" [(ngModel)]="config.settings.maxOutputTokens" (ngModelChange)="configChanged.emit()" [placeholder]="i18n().settings.serverDefault">
              <small class="field-hint">{{ i18n().settings.maxTokensIncludesThinking }}</small>
          </div>
      </div>

      <div class="advanced-divider">{{ i18n().settings.reasoning }}</div>
      <div class="form-group-toggle">
          <label for="llamaEnableThinking">{{ i18n().settings.enableThinking }}</label>
          <input id="llamaEnableThinking" type="checkbox" [ngModel]="thinking() !== undefined"
                 (ngModelChange)="config.settings.additionalSettings!['enableThinking'] = $event; configChanged.emit()">
      </div>
      @if (thinking(); as effort) {
        <div class="form-group">
            <label for="llamaReasoningEffort">{{ i18n().settings.reasoningBudget }}</label>
            <select id="llamaReasoningEffort" [ngModel]="effort"
                    (ngModelChange)="config.settings.additionalSettings!['reasoningEffort'] = $event; configChanged.emit()">
                @for (option of reasoningEfforts; track option.value) {
                    <option [value]="option.value">{{ option.label }}</option>
                }
            </select>
        </div>
      }

      <div class="advanced-divider">{{ i18n().settings.promptCache }}</div>
      <div class="form-group-toggle">
          <label for="llamaEnableCacheSlot" [title]="i18n().settings.persistSlotHint">{{ i18n().settings.persistSlot }}</label>
          <input id="llamaEnableCacheSlot" type="checkbox" [ngModel]="config.settings.additionalSettings!['enableCacheSlot'] !== false"
                 (ngModelChange)="config.settings.additionalSettings!['enableCacheSlot'] = $event; configChanged.emit()">
      </div>
    </div>
  `
})
export class LlamaConfigComponent {
  config = inject(LLM_CONFIG_DATA);
  configChanged = output<void>();

  // I18n bridge
  private customTranslations = inject(LLM_TRANSLATIONS, { optional: true });
  public i18n = computed(() => this.customTranslations || DEFAULT_LLM_TRANSLATIONS);

  readonly reasoningEfforts = Object.entries(LLAMA_REASONING_BUDGETS).map(([value, budget]) => ({
    value,
    label: `${value[0].toUpperCase()}${value.slice(1)} (${budget})`
  }));

  private provider = new LlamaCppProvider();
  isRefreshing = signal(false);

  constructor() {
    if (!this.config.settings.additionalSettings) {
      this.config.settings.additionalSettings = {};
    }
  }

  /** Read on every check, since the form writes the profile's settings in place. */
  thinking() {
    return resolveLlamaThinking(this.config.settings);
  }

  async refreshModel() {
    this.isRefreshing.set(true);
    try {
      // The user clicking refresh implies they want a fresh read — drop any
      // cached /props entry for this baseUrl before asking for models.
      LlamaCppProvider.invalidatePropsCache(this.config.settings.baseUrl);

      const models = await this.provider.getAvailableModels(this.config.settings);
      if (models && models.length > 0) {
        this.config.settings.modelId = models[0].id;
        this.configChanged.emit();
      }
    } catch (e) {
      console.error('Failed to refresh model alias', e);
    } finally {
      this.isRefreshing.set(false);
    }
  }
}
