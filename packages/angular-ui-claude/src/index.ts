import { Component, computed, inject, output } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { DEFAULT_LLM_TRANSLATIONS, LLM_CONFIG_DATA, LLM_SHOW_PRICING, LLM_TRANSLATIONS, LLMModelFieldComponent, LLMPriceFieldsComponent } from '@hcs/llm-angular-common';
import {
  claudeMaxTokens,
  CLAUDE_BASE_URL,
  CLAUDE_CACHE_TTLS,
  CLAUDE_MODEL_PRESETS,
  CLAUDE_THINKING_LEVELS,
  ClaudeCacheTtl,
  ClaudeModelPreset,
  ClaudeProvider,
  ClaudeThinkingLevel,
  findClaudePreset,
  resolveClaudeCacheTtl,
  resolveClaudeThinkingLevel
} from '@hcs/llm-provider-claude';

// Not OnPush: what it shows follows settings that the form writes in place.
@Component({
  selector: 'hcs-claude-config',
  standalone: true,
  imports: [FormsModule, LLMModelFieldComponent, LLMPriceFieldsComponent],
  template: `
    <div class="provider-fields">
      <div class="form-group">
        <label for="claudeKey">{{ i18n().settings.apiKey }}</label>
        <input id="claudeKey" type="password" autocomplete="new-password" [(ngModel)]="config.settings.apiKey"
               placeholder="sk-ant-..." (ngModelChange)="modelField.dropServerModels(); configChanged.emit()">
      </div>

      <div class="form-group">
        <label for="claudePreset">{{ i18n().settings.presetModel }}</label>
        <select id="claudePreset" [ngModel]="preset()?.id ?? ''" (ngModelChange)="usePreset($event)">
          @if (!preset()) {
            <option value="" disabled>{{ i18n().settings.chooseModel }}</option>
          }
          @for (p of presets; track p.id) {
            <option [value]="p.id">{{ p.name }}{{ showPricing() ? ' ($' + p.listPrice.input + ' / $' + p.listPrice.output + ')' : '' }}</option>
          }
        </select>
      </div>
      @if (preset(); as p) {
        @if (showPricing()) {
          <small class="field-hint">{{ priceHint(p) }}</small>
        }
        @if (p.smallFormatsOnly) {
          <small class="field-hint">{{ i18n().settings.smallFormatsOnlyHint }}</small>
        }
      }

      <hcs-llm-model-field #modelField [provider]="provider" (configChanged)="configChanged.emit()" />

      @if (!preset()) {
        <hcs-llm-price-fields (configChanged)="configChanged.emit()" />
      }

      <div class="form-group">
        <label for="claudeEffort">{{ i18n().settings.reasoningEffort }}</label>
        <select id="claudeEffort" [ngModel]="thinkingLevel() ?? ''" (ngModelChange)="setThinkingLevel($event)">
          <option value="">{{ i18n().settings.apiDefault }}</option>
          @for (level of thinkingLevels(); track level) {
            <option [value]="level">{{ level === 'none' ? i18n().settings.thinkingOff : level }}</option>
          }
        </select>
      </div>
      @if (!thinkingLevels().includes('none')) {
        <small class="field-hint">{{ i18n().settings.alwaysThinks }}</small>
      }

      <div class="form-group">
        <label for="claudeCacheTtl">{{ i18n().settings.cacheTtl }}</label>
        <select id="claudeCacheTtl" [ngModel]="cacheTtl()" (ngModelChange)="setCacheTtl($event)">
          @for (ttl of cacheTtls; track ttl) {
            <option [value]="ttl">{{ ttl === '1h' ? i18n().settings.cacheTtlHour : i18n().settings.cacheTtlMinutes }}</option>
          }
        </select>
      </div>
      <small class="field-hint">{{ i18n().settings.cacheTtlHint }}</small>

      <div class="advanced-divider">{{ i18n().settings.extendedConfig }}</div>

      <div class="form-group">
        <label for="claudeMaxTokens">{{ i18n().settings.maxTokens }}</label>
        <input id="claudeMaxTokens" type="number" step="128" min="1" [placeholder]="maxTokens()"
               [(ngModel)]="config.settings.maxOutputTokens" (ngModelChange)="configChanged.emit()">
      </div>
      <small class="field-hint">{{ i18n().settings.maxTokensIncludesReasoning }}</small>

      <div class="form-group">
        <label for="claudeUrl">{{ i18n().settings.baseUrl }}</label>
        <input id="claudeUrl" type="text" [(ngModel)]="config.settings.baseUrl"
               [placeholder]="defaultBaseUrl" (ngModelChange)="modelField.dropServerModels(); configChanged.emit()">
      </div>
    </div>
  `
})
export class ClaudeConfigComponent {
  config = inject(LLM_CONFIG_DATA);
  configChanged = output<void>();
  showPricing = inject(LLM_SHOW_PRICING);

  private customTranslations = inject(LLM_TRANSLATIONS, { optional: true });
  public i18n = computed(() => this.customTranslations || DEFAULT_LLM_TRANSLATIONS);

  readonly provider = new ClaudeProvider();
  readonly presets = CLAUDE_MODEL_PRESETS;
  readonly cacheTtls = CLAUDE_CACHE_TTLS;
  readonly defaultBaseUrl = CLAUDE_BASE_URL;

  constructor() {
    this.config.settings.additionalSettings ??= {};
  }

  /** The listed model the profile sends, or undefined for another id. */
  preset(): ClaudeModelPreset | undefined {
    return findClaudePreset(this.config.settings);
  }

  thinkingLevels(): readonly ClaudeThinkingLevel[] {
    return this.preset()?.allowedThinkingLevels ?? CLAUDE_THINKING_LEVELS;
  }

  thinkingLevel(): ClaudeThinkingLevel | undefined {
    return resolveClaudeThinkingLevel(this.config.settings);
  }

  cacheTtl(): ClaudeCacheTtl {
    return resolveClaudeCacheTtl(this.config.settings);
  }

  /** What is sent when the field is empty. */
  maxTokens(): string {
    return String(claudeMaxTokens(this.config.settings));
  }

  priceHint({ listPrice, longPrompt }: ClaudeModelPreset): string {
    const { modelPrice, modelLongPromptPrice } = this.i18n().settings;
    const fill = (text: string, { input, output }: { input: number; output: number }) =>
      text.replace('{{input}}', String(input)).replace('{{output}}', String(output));
    const long = longPrompt && fill(modelLongPromptPrice, longPrompt.price).replace('{{tokens}}', longPrompt.over.toLocaleString());
    return [fill(modelPrice, listPrice), long].filter(Boolean).join(' ');
  }

  usePreset(id: string) {
    this.config.settings.modelId = id;
    this.configChanged.emit();
  }

  setThinkingLevel(level: string) {
    const settings = this.config.settings.additionalSettings!;
    if (level) settings['thinkingLevel'] = level;
    else delete settings['thinkingLevel'];
    this.configChanged.emit();
  }

  setCacheTtl(ttl: ClaudeCacheTtl) {
    this.config.settings.additionalSettings!['cacheTtl'] = ttl;
    this.configChanged.emit();
  }
}
