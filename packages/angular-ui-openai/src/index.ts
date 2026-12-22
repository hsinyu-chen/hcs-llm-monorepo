import { Component, inject, output, computed } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { LLM_CONFIG_DATA, LLM_TRANSLATIONS, DEFAULT_LLM_TRANSLATIONS } from '@hcs/llm-angular-common';
import { DEFAULT_OPENAI_MODEL_ID, OPENAI_DEFAULT_REASONING_EFFORT, OPENAI_MODEL_PRESETS } from '@hcs/llm-provider-openai';

export * from './responses-config.js';

@Component({
  selector: 'hcs-openai-config',
  standalone: true,
  imports: [CommonModule, FormsModule],
  template: `
    <div class="provider-fields">
      <div class="form-group">
        <label for="openaiPreset">{{ i18n().settings.presetModel }}</label>
        <select id="openaiPreset" (change)="applyPreset($event)">
          <option value="">-- Choose Preset Pricing --</option>
          @for (p of presets; track p.id) {
            <option [value]="p.id">{{p.id}}</option>
          }
        </select>
      </div>

      <div class="form-group">
        <label for="openaiUrl">Base URL:</label>
        <input id="openaiUrl" type="text" [(ngModel)]="config.settings.baseUrl" 
               placeholder="https://api.openai.com/v1" (ngModelChange)="configChanged.emit()">
      </div>

      <div class="form-group">
        <label for="openaiKey">API Key:</label>
        <input id="openaiKey" type="password" [(ngModel)]="config.settings.apiKey" 
               placeholder="sk-..." (ngModelChange)="configChanged.emit()">
      </div>

      <div class="form-group">
        <label for="openaiModel">Model ID:</label>
        <input id="openaiModel" type="text" [(ngModel)]="config.settings.modelId" 
               [placeholder]="defaultModelId" (ngModelChange)="configChanged.emit()">
      </div>

      <div class="advanced-divider">{{ i18n().settings.modelPricingTitle }}</div>

      <div class="form-grid columns-3">
          <div class="form-group-vertical">
              <label for="openaiInputPrice">{{ i18n().settings.modelInput }} (1M)</label>
              <input id="openaiInputPrice" type="number" step="0.01" [(ngModel)]="config.settings.inputPrice" (ngModelChange)="configChanged.emit()">
          </div>
          <div class="form-group-vertical">
              <label for="openaiCacheInputPrice">{{ i18n().settings.modelCached }} (1M)</label>
              <input id="openaiCacheInputPrice" type="number" step="0.01" [(ngModel)]="config.settings.cacheInputPrice" (ngModelChange)="configChanged.emit()">
          </div>
          <div class="form-group-vertical">
              <label for="openaiOutputPrice">{{ i18n().settings.modelOutput }} (1M)</label>
              <input id="openaiOutputPrice" type="number" step="0.01" [(ngModel)]="config.settings.outputPrice" (ngModelChange)="configChanged.emit()">
          </div>
      </div>

      <div class="advanced-divider">Sampling & Reasoning</div>
      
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

      <div class="advanced-divider">Tool Calling</div>
      <div class="form-group">
          <label for="openaiNativeToolCalls" title="Whether the configured endpoint+model supports native OpenAI tool calling. Default Auto = Yes; pin to No for endpoints/models that don't.">Native Tool Calls:</label>
          <select id="openaiNativeToolCalls" [ngModel]="nativeToolCallsValue()" (ngModelChange)="setNativeToolCalls($event)">
              <option value="auto">Auto (default: Yes)</option>
              <option value="true">Yes — endpoint supports tools</option>
              <option value="false">No — fall back to JSON</option>
          </select>
      </div>

      <div class="advanced-divider">Extended Config (OpenRouter/O1/O3)</div>
      
      <div class="form-group-toggle">
        <label for="openaiUseChatTemplateKwargs">Use Chat Template Kwargs (OpenRouter/etc):</label>
        <input id="openaiUseChatTemplateKwargs" type="checkbox" [(ngModel)]="config.settings.additionalSettings!['useChatTemplateKwargs']" (ngModelChange)="configChanged.emit()">
      </div>

      @if (config.settings.additionalSettings!['useChatTemplateKwargs']) {
        <div class="extra-kwargs-panel">
          <div class="form-group-toggle">
            <label for="openaiEnableThinking">Enable Thinking:</label>
            <input id="openaiEnableThinking" type="checkbox" [(ngModel)]="config.settings.additionalSettings!['enableThinking']" (ngModelChange)="configChanged.emit()">
          </div>
          @if (config.settings.additionalSettings!['enableThinking']) {
            <div class="form-group">
              <label for="openaiReasoningEffort">Reasoning Effort:</label>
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
