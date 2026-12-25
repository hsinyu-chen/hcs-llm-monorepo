import { Component, computed, inject, output } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { LLM_CONFIG_DATA, LLM_SHOW_PRICING, LLM_TRANSLATIONS } from './tokens.js';
import { DEFAULT_LLM_TRANSLATIONS } from './translations.js';

/**
 * The prices entered on the profile. A provider's form includes it when these prices apply;
 * it shows nothing when the host hides pricing.
 */
// Not OnPush: a form's preset writes the prices into the same settings object.
@Component({
  selector: 'hcs-llm-price-fields',
  standalone: true,
  imports: [FormsModule],
  // The form's flex gap applies to the divider and the grid, and to nothing when both are hidden.
  styles: [':host { display: contents; }'],
  template: `
    @if (showPricing()) {
      <div class="advanced-divider">{{ i18n().settings.modelPricingTitle }}</div>
      <div class="form-grid columns-3">
          <div class="form-group-vertical">
              <label for="llmInputPrice">{{ i18n().settings.customInputPrice }}</label>
              <input id="llmInputPrice" type="number" step="0.01" [(ngModel)]="config.settings.inputPrice" (ngModelChange)="configChanged.emit()" placeholder="0.00">
          </div>
          <div class="form-group-vertical">
              <label for="llmCacheInputPrice">{{ i18n().settings.customCachePrice }}</label>
              <input id="llmCacheInputPrice" type="number" step="0.01" [(ngModel)]="config.settings.cacheInputPrice" (ngModelChange)="configChanged.emit()" placeholder="0.00">
          </div>
          <div class="form-group-vertical">
              <label for="llmOutputPrice">{{ i18n().settings.customOutputPrice }}</label>
              <input id="llmOutputPrice" type="number" step="0.01" [(ngModel)]="config.settings.outputPrice" (ngModelChange)="configChanged.emit()" placeholder="0.00">
          </div>
      </div>
    }
  `
})
export class LLMPriceFieldsComponent {
  config = inject(LLM_CONFIG_DATA);
  configChanged = output<void>();

  private customTranslations = inject(LLM_TRANSLATIONS, { optional: true });
  public i18n = computed(() => this.customTranslations || DEFAULT_LLM_TRANSLATIONS);

  showPricing = inject(LLM_SHOW_PRICING);
}
