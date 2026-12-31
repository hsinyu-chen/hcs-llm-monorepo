import { ChangeDetectionStrategy, Component, inject, output, computed } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { LLM_CONFIG_DATA, LLM_TRANSLATIONS, DEFAULT_LLM_TRANSLATIONS, LLMModelFieldComponent, LLMPriceFieldsComponent } from '@hcs/llm-angular-common';
import { OPENAI_MODEL_PRESETS, OpenAIProvider, resolveOpenAIChatTemplateKwargs } from '@hcs/llm-provider-openai';

export * from './responses-config.js';

@Component({
  selector: 'hcs-openai-config',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CommonModule, FormsModule, LLMModelFieldComponent, LLMPriceFieldsComponent],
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
               placeholder="https://api.example.com/v1" (ngModelChange)="modelField.dropServerModels(); configChanged.emit()">
      </div>

      <div class="form-group">
        <label for="openaiKey">{{ i18n().settings.apiKey }}</label>
        <input id="openaiKey" type="password" autocomplete="new-password" [(ngModel)]="config.settings.apiKey" 
               placeholder="sk-..." (ngModelChange)="modelField.dropServerModels(); configChanged.emit()">
      </div>

      <hcs-llm-model-field #modelField [provider]="provider" [(modelId)]="config.settings.modelId" (modelIdChange)="configChanged.emit()" />

      <hcs-llm-price-fields [(inputPrice)]="config.settings.inputPrice" [(cacheInputPrice)]="config.settings.cacheInputPrice"
                            [(outputPrice)]="config.settings.outputPrice" (configChanged)="configChanged.emit()" />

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

      @if (chatTemplateKwargs(); as kwargs) {
        <div class="extra-kwargs-panel">
          <div class="form-group-toggle">
            <label for="openaiEnableThinking">{{ i18n().settings.enableThinking }}</label>
            <input id="openaiEnableThinking" type="checkbox" [ngModel]="kwargs.enable_thinking"
                   (ngModelChange)="config.settings.additionalSettings!['enableThinking'] = $event; configChanged.emit()">
          </div>
          @if (kwargs.enable_thinking) {
            <div class="form-group">
              <label for="openaiReasoningEffort">{{ i18n().settings.reasoningEffort }}</label>
              <select id="openaiReasoningEffort" [ngModel]="kwargs.reasoning_effort"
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

  readonly presets = OPENAI_MODEL_PRESETS;

  readonly provider = new OpenAIProvider();

  constructor() {
    if (!this.config.settings.additionalSettings) {
      this.config.settings.additionalSettings = {};
    }
  }

  /** Read on every check, since the form writes the profile's settings in place. */
  chatTemplateKwargs() {
    return resolveOpenAIChatTemplateKwargs(this.config.settings);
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
