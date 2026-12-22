import { Component, inject, output, signal, computed } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { LLM_CONFIG_DATA, LLM_TRANSLATIONS, DEFAULT_LLM_TRANSLATIONS } from '@hcs/llm-angular-common';
import { LLAMA_REASONING_BUDGETS, LlamaCppProvider, resolveLlamaReasoningEffort } from '@hcs/llm-provider-llama-cpp';

@Component({
  selector: 'hcs-llama-config',
  standalone: true,
  imports: [CommonModule, FormsModule],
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
        <div class="refresh-mask">REFRESHING...</div>
      }

      <div class="form-group">
        <label for="llamaUrl">Base URL:</label>
        <div class="input-with-action">
          <input id="llamaUrl" type="text" [(ngModel)]="config.settings.baseUrl" 
                 placeholder="http://localhost:8080" (ngModelChange)="configChanged.emit()">
          <button class="refresh-btn" (click)="refreshModel()" [disabled]="isRefreshing()" title="Refresh from server" aria-label="Refresh from server">
            {{ isRefreshing() ? '...' :'🔄' }}
          </button>
        </div>
      </div>

      <div class="form-group">
        <label for="llamaModel">Model Name:</label>
        <input id="llamaModel" type="text" [(ngModel)]="config.settings.modelId" 
               placeholder="local-model" (ngModelChange)="configChanged.emit()">
      </div>

      <div class="advanced-divider">{{ i18n().settings.modelPricingTitle }}</div>
      <div class="form-grid columns-3">
          <div class="form-group-vertical">
              <label for="llamaInputPrice">{{ i18n().settings.customInputPrice }}</label>
              <input id="llamaInputPrice" type="number" step="0.01" [(ngModel)]="config.settings.inputPrice" (ngModelChange)="configChanged.emit()" placeholder="0.00">
          </div>
          <div class="form-group-vertical">
              <label for="llamaCacheInputPrice">{{ i18n().settings.customCachePrice }}</label>
              <input id="llamaCacheInputPrice" type="number" step="0.01" [(ngModel)]="config.settings.cacheInputPrice" (ngModelChange)="configChanged.emit()" placeholder="0.00">
          </div>
          <div class="form-group-vertical">
              <label for="llamaOutputPrice">{{ i18n().settings.customOutputPrice }}</label>
              <input id="llamaOutputPrice" type="number" step="0.01" [(ngModel)]="config.settings.outputPrice" (ngModelChange)="configChanged.emit()" placeholder="0.00">
          </div>
      </div>

      <div class="advanced-divider">SAMPLING & PENALTIES</div>
      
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

      <div class="advanced-divider">REASONING</div>
      <div class="form-group-toggle">
          <label for="llamaEnableThinking">Enable Thinking:</label>
          <input id="llamaEnableThinking" type="checkbox" [(ngModel)]="config.settings.additionalSettings!['enableThinking']" (ngModelChange)="configChanged.emit()">
      </div>
      @if (config.settings.additionalSettings!['enableThinking']) {
        <div class="form-group">
            <label for="llamaReasoningEffort">Reasoning Effort (Budget):</label>
            <select id="llamaReasoningEffort" [ngModel]="resolveReasoningEffort(config.settings.additionalSettings!['reasoningEffort'])"
                    (ngModelChange)="config.settings.additionalSettings!['reasoningEffort'] = $event; configChanged.emit()">
                @for (effort of reasoningEfforts; track effort.value) {
                    <option [value]="effort.value">{{ effort.label }}</option>
                }
            </select>
        </div>
      }

      <div class="advanced-divider">TOOL CALLING</div>
      <div class="form-group">
          <label for="llamaNativeToolCalls" title="Whether the loaded GGUF's chat template supports native function calling (Hermes / Llama 3.1+ / Qwen 2.5+ / Mistral). Auto runs a /props chat_template probe at runtime; Yes/No pin the answer.">Native Tool Calls:</label>
          <select id="llamaNativeToolCalls" [ngModel]="nativeToolCallsValue()" (ngModelChange)="setNativeToolCalls($event)">
              <option value="auto">Auto (probe chat_template)</option>
              <option value="true">Yes — model supports tools</option>
              <option value="false">No — fall back to JSON</option>
          </select>
      </div>

      <div class="advanced-divider">PROMPT CACHE (SLOT SAVE)</div>
      <div class="form-group-toggle">
          <label for="llamaEnableCacheSlot" title="On: each generation that uses the prompt cache saves the slot to disk afterward, except a read-only one that continues an existing snapshot, and the slot is restored before that cache is used again. Requires starting llama-server with --slot-save-path <dir>; each saved file is as large as the conversation's state. Off: nothing is saved or restored; after another request has used the slot, switching back relies on the server's own RAM prompt cache.">Persist Slot to Disk:</label>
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

  readonly resolveReasoningEffort = resolveLlamaReasoningEffort;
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

  nativeToolCallsValue(): 'auto' | 'true' | 'false' {
    const v = this.config.settings.additionalSettings?.['supportsNativeToolCalls'];
    if (v === true) return 'true';
    if (v === false) return 'false';
    return 'auto';
  }

  setNativeToolCalls(value: 'auto' | 'true' | 'false'): void {
    if (!this.config.settings.additionalSettings) this.config.settings.additionalSettings = {};
    if (value === 'auto') delete this.config.settings.additionalSettings['supportsNativeToolCalls'];
    else this.config.settings.additionalSettings['supportsNativeToolCalls'] = value === 'true';
    this.configChanged.emit();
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
