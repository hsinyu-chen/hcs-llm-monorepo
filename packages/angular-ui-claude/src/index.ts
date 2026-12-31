import { ChangeDetectionStrategy, Component, computed, inject, output } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { DEFAULT_LLM_TRANSLATIONS, LLM_CONFIG_DATA, LLM_SHOW_PRICING, LLM_TRANSLATIONS, LLMModelFieldComponent, LLMPriceFieldsComponent } from '@hcs/llm-angular-common';
import {
  CLAUDE_BASE_URL,
  CLAUDE_MAX_TOKENS,
  CLAUDE_MODEL_PRESETS,
  CLAUDE_THINKING_LEVELS,
  ClaudeModelPreset,
  ClaudeProvider,
  ClaudeThinkingLevel,
  findClaudePreset,
  resolveClaudeThinkingLevel
} from '@hcs/llm-provider-claude';

@Component({
  selector: 'hcs-claude-config',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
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
      }

      <hcs-llm-model-field #modelField [provider]="provider" [(modelId)]="config.settings.modelId" (modelIdChange)="configChanged.emit()" />

      @if (!preset()) {
        <hcs-llm-price-fields [(inputPrice)]="config.settings.inputPrice" [(cacheInputPrice)]="config.settings.cacheInputPrice"
                              [(outputPrice)]="config.settings.outputPrice" (configChanged)="configChanged.emit()" />
      }

      <div class="form-group">
        <label for="claudeEffort">{{ i18n().settings.reasoningEffort }}</label>
        <select id="claudeEffort" [ngModel]="thinkingLevel() ?? ''" (ngModelChange)="setThinkingLevel($event)">
          <option value="">{{ i18n().settings.apiDefault }}</option>
          @for (level of thinkingLevels; track level) {
            <option [value]="level">{{ level }}</option>
          }
        </select>
      </div>
      <div class="advanced-divider">{{ i18n().settings.extendedConfig }}</div>

      <div class="form-group">
        <label for="claudeMaxTokens">{{ i18n().settings.maxTokens }}</label>
        <input id="claudeMaxTokens" type="number" step="128" min="1" [placeholder]="maxTokens"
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
  readonly thinkingLevels = CLAUDE_THINKING_LEVELS;
  readonly defaultBaseUrl = CLAUDE_BASE_URL;
  readonly maxTokens = String(CLAUDE_MAX_TOKENS);

  constructor() {
    this.config.settings.additionalSettings ??= {};
  }

  /** The listed model the profile sends, or undefined for another id. */
  preset(): ClaudeModelPreset | undefined {
    return findClaudePreset(this.config.settings);
  }

  thinkingLevel(): ClaudeThinkingLevel | undefined {
    return resolveClaudeThinkingLevel(this.config.settings);
  }

  priceHint({ listPrice }: ClaudeModelPreset): string {
    return this.i18n().settings.modelPrice.replace('{{input}}', String(listPrice.input)).replace('{{output}}', String(listPrice.output));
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
}
