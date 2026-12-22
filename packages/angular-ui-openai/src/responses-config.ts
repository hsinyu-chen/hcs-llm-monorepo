import { Component, inject, output, computed, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { LLM_CONFIG_DATA, LLM_TRANSLATIONS, DEFAULT_LLM_TRANSLATIONS } from '@hcs/llm-angular-common';
import {
  DEFAULT_OPENAI_RESPONSES_MODEL_ID,
  OPENAI_REASONING_EFFORTS,
  OPENAI_RESPONSES_MODEL_PRESETS,
  OpenAIReasoningEffort,
  OpenAIResponsesModelPreset,
  resolveOpenAIResponsesReasoning
} from '@hcs/llm-provider-openai';

@Component({
  selector: 'hcs-openai-responses-config',
  standalone: true,
  imports: [FormsModule],
  template: `
    <div class="provider-fields">
      <div class="form-group">
        <label for="responsesPreset">{{ i18n().settings.presetModel }}</label>
        <select id="responsesPreset" [ngModel]="presetId()" (ngModelChange)="onPresetChange($event)">
          @for (p of presets; track p.id) {
            <option [value]="p.id">{{ p.name }}</option>
          }
        </select>
      </div>

      <div class="form-group">
        <label for="responsesCustomModel">Custom Model ID:</label>
        <input id="responsesCustomModel" type="text" [ngModel]="customId()" (ngModelChange)="onCustomIdChange($event)"
               placeholder="Overrides the preset when filled">
      </div>

      <div class="form-group">
        <label for="responsesEffort">Reasoning Effort:</label>
        <select id="responsesEffort" [ngModel]="reasoning().effort ?? ''" (ngModelChange)="setThinkingLevel($event)">
          <option value="">{{ i18n().settings.apiDefault }}</option>
          @for (level of thinkingLevels(); track level) {
            <option [value]="level">{{ level }}</option>
          }
        </select>
      </div>

      <div class="form-group">
        <label for="responsesUrl">Base URL:</label>
        <input id="responsesUrl" type="text" [(ngModel)]="config.settings.baseUrl"
               placeholder="https://api.openai.com/v1" (ngModelChange)="configChanged.emit()">
      </div>

      <div class="form-group">
        <label for="responsesKey">API Key:</label>
        <input id="responsesKey" type="password" [(ngModel)]="config.settings.apiKey"
               placeholder="sk-..." (ngModelChange)="configChanged.emit()">
      </div>

      @if (!preset()) {
        <div class="advanced-divider">{{ i18n().settings.modelPricingTitle }}</div>
        <div class="form-grid columns-3">
            <div class="form-group-vertical">
                <label for="responsesInputPrice">{{ i18n().settings.customInputPrice }}</label>
                <input id="responsesInputPrice" type="number" step="0.01" [(ngModel)]="config.settings.inputPrice" (ngModelChange)="configChanged.emit()" placeholder="0.00">
            </div>
            <div class="form-group-vertical">
                <label for="responsesCacheInputPrice">{{ i18n().settings.customCachePrice }}</label>
                <input id="responsesCacheInputPrice" type="number" step="0.01" [(ngModel)]="config.settings.cacheInputPrice" (ngModelChange)="configChanged.emit()" placeholder="0.00">
            </div>
            <div class="form-group-vertical">
                <label for="responsesOutputPrice">{{ i18n().settings.customOutputPrice }}</label>
                <input id="responsesOutputPrice" type="number" step="0.01" [(ngModel)]="config.settings.outputPrice" (ngModelChange)="configChanged.emit()" placeholder="0.00">
            </div>
        </div>
      }

      <div class="advanced-divider">SAMPLING</div>

      <div class="form-grid columns-3">
          @if (reasoning().sampling) {
            <div class="form-group-vertical">
                <label for="responsesTemp">{{ i18n().settings.temperature }}</label>
                <input id="responsesTemp" type="number" step="0.1" min="0" max="2" [placeholder]="i18n().settings.serverDefault"
                       [(ngModel)]="config.settings.temperature" (ngModelChange)="configChanged.emit()">
            </div>
            <div class="form-group-vertical">
                <label for="responsesTopP">{{ i18n().settings.topP }}</label>
                <input id="responsesTopP" type="number" step="0.05" min="0" max="1" [placeholder]="i18n().settings.serverDefault"
                       [(ngModel)]="config.settings.additionalSettings!['topP']" (ngModelChange)="configChanged.emit()">
            </div>
          }
          <div class="form-group-vertical">
              <label for="responsesMaxTokens">{{ i18n().settings.maxTokens }}</label>
              <input id="responsesMaxTokens" type="number" step="128" min="1" [placeholder]="i18n().settings.serverDefault"
                     [(ngModel)]="config.settings.maxOutputTokens" (ngModelChange)="configChanged.emit()">
              <small class="field-hint">{{ i18n().settings.maxTokensIncludesReasoning }}</small>
          </div>
      </div>
    </div>
  `
})
export class OpenAIResponsesConfigComponent {
  config = inject(LLM_CONFIG_DATA);
  configChanged = output<void>();

  private customTranslations = inject(LLM_TRANSLATIONS, { optional: true });
  public i18n = computed(() => this.customTranslations || DEFAULT_LLM_TRANSLATIONS);

  readonly presets = OPENAI_RESPONSES_MODEL_PRESETS;

  private readonly storedPreset = this.findPreset(this.config.settings.modelId);
  presetId = signal(this.storedPreset?.id ?? DEFAULT_OPENAI_RESPONSES_MODEL_ID);
  customId = signal(this.storedPreset ? '' : (this.config.settings.modelId ?? '').trim());

  /** The listed model the profile sends, or undefined for a custom id. */
  preset = computed(() => this.findPreset(this.customId().trim() || this.presetId()));

  thinkingLevels = computed((): readonly OpenAIReasoningEffort[] =>
    this.preset()?.allowedThinkingLevels ?? OPENAI_REASONING_EFFORTS
  );

  constructor() {
    if (!this.config.settings.additionalSettings) {
      this.config.settings.additionalSettings = {};
    }
  }

  /** Read on every check, since the form writes the profile's settings in place. */
  reasoning() {
    return resolveOpenAIResponsesReasoning(this.config.settings);
  }

  onPresetChange(id: string) {
    this.presetId.set(id);
    if (!this.customId().trim()) this.config.settings.modelId = id;
    this.configChanged.emit();
  }

  onCustomIdChange(value: string) {
    this.customId.set(value);
    this.config.settings.modelId = value.trim() || this.presetId();
    this.configChanged.emit();
  }

  setThinkingLevel(level: string) {
    const settings = this.config.settings.additionalSettings!;
    if (level) settings['thinkingLevel'] = level;
    else delete settings['thinkingLevel'];
    this.configChanged.emit();
  }

  private findPreset(id: string | undefined): OpenAIResponsesModelPreset | undefined {
    return this.presets.find(p => p.id === id);
  }
}
