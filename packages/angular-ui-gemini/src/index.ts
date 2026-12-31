import { ChangeDetectionStrategy, Component, inject, computed, signal, output } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { LLM_CONFIG_DATA, LLM_TRANSLATIONS, DEFAULT_LLM_TRANSLATIONS, LLMPriceFieldsComponent } from '@hcs/llm-angular-common';
import { GeminiProvider, resolveGeminiThinkingLevel } from '@hcs/llm-provider-gemini';

@Component({
  selector: 'hcs-gemini-config',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CommonModule, FormsModule, LLMPriceFieldsComponent],
  template: `
    <div class="provider-fields">
      <div class="form-group">
        <label for="geminiKey">{{ i18n().settings.apiKey }}</label>
        <input id="geminiKey" type="password" autocomplete="new-password" [(ngModel)]="config.settings.apiKey" placeholder="AIza..." (ngModelChange)="configChanged.emit()">
      </div>

      <div class="form-group">
        <label for="geminiModel">{{ i18n().settings.presetModel }}</label>
        <select id="geminiModel" [ngModel]="modelId()" (ngModelChange)="onModelChange($event)">
          @for (m of models(); track m.id) {
            <option [value]="m.id">{{m.name}}</option>
          }
        </select>
      </div>

      @if (supportsThinking()) {
        <div class="form-group">
          <label for="thinkingLevel">{{ i18n().settings.reasoningEffort }}</label>
          <select id="thinkingLevel" [ngModel]="thinkingLevel()"
                  (ngModelChange)="config.settings.additionalSettings!['thinkingLevel'] = $event; configChanged.emit()">
            @for (level of thinkingLevels(); track level) {
              <option [value]="level">{{level}}</option>
            }
          </select>
        </div>
      }

      @if (supportsContextCaching()) {
        <div class="form-group-toggle">
            <label for="geminiEnableCache" [title]="i18n().settings.enableContextCacheHint">{{ i18n().settings.enableContextCache }}</label>
            <input id="geminiEnableCache" type="checkbox"
                   [(ngModel)]="config.settings.additionalSettings!['enableCache']"
                   (ngModelChange)="configChanged.emit()">
        </div>
      }

      <hcs-llm-price-fields [(inputPrice)]="config.settings.inputPrice" [(cacheInputPrice)]="config.settings.cacheInputPrice"
                            [(outputPrice)]="config.settings.outputPrice" (configChanged)="configChanged.emit()" />

      <div class="advanced-divider">{{ i18n().settings.sampling }}</div>
      
      <div class="form-grid columns-3">
          <div class="form-group-vertical">
              <label for="geminiTemperature">{{ i18n().settings.temperature }}</label>
              <input id="geminiTemperature" type="number" step="0.1" [(ngModel)]="config.settings.temperature" (ngModelChange)="configChanged.emit()" [placeholder]="i18n().settings.serverDefault">
          </div>
          <div class="form-group-vertical">
              <label for="geminiTopP">{{ i18n().settings.topP }}</label>
              <input id="geminiTopP" type="number" step="0.05" [(ngModel)]="config.settings.additionalSettings!['topP']" (ngModelChange)="configChanged.emit()" [placeholder]="i18n().settings.serverDefault">
          </div>
          <div class="form-group-vertical">
              <label for="geminiTopK">{{ i18n().settings.topK }}</label>
              <input id="geminiTopK" type="number" step="1" [(ngModel)]="config.settings.additionalSettings!['topK']" (ngModelChange)="configChanged.emit()" [placeholder]="i18n().settings.serverDefault">
          </div>
          <div class="form-group-vertical">
              <label for="geminiMaxOutputTokens">{{ i18n().settings.maxTokens }}</label>
              <input id="geminiMaxOutputTokens" type="number" step="256" [(ngModel)]="config.settings.maxOutputTokens" (ngModelChange)="configChanged.emit()" [placeholder]="i18n().settings.serverDefault">
          </div>
      </div>
    </div>
  `
})
export class GeminiConfigComponent {
  config = inject(LLM_CONFIG_DATA);

  // I18n bridge
  private customTranslations = inject(LLM_TRANSLATIONS, { optional: true });
  public i18n = computed(() => this.customTranslations || DEFAULT_LLM_TRANSLATIONS);
  
  // Instance normally provided via DI or Registry
  private provider = new GeminiProvider();

  models = signal<any[]>([]);

  modelId = signal(this.config.settings.modelId || this.provider.getDefaultModelId());
  configChanged = output<void>();

  constructor() {
    if (!this.config.settings.additionalSettings) {
      this.config.settings.additionalSettings = {};
    }
    this.loadModels();
  }

  async loadModels() {
    const list = await this.provider.getAvailableModels(this.config.settings);
    this.models.set(list);
  }

  onModelChange(newModelId: string) {
    this.modelId.set(newModelId);
    this.config.settings.modelId = newModelId;
    this.configChanged.emit();
  }

  private selectedModel = computed(() => this.models().find(m => m.id === this.modelId()));

  thinkingLevels = computed(() => this.selectedModel()?.allowedThinkingLevels ?? ['minimal', 'low', 'medium', 'high']);

  supportsThinking = computed(() => this.selectedModel()?.supportsThinking ?? false);

  /** Read on every check, since the form writes the profile's settings in place. */
  thinkingLevel() {
    return resolveGeminiThinkingLevel(this.config.settings, this.selectedModel());
  }

  // Hiding the switch keeps the stored enableCache, which applies again once a model with explicit caching is selected.
  supportsContextCaching = computed(() =>
    this.provider.getCapabilities({ ...this.config.settings, modelId: this.modelId() }).supportsContextCaching
  );
}
