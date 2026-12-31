import { ChangeDetectionStrategy, Component, computed, inject, model, output } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { LLM_SHOW_PRICING, LLM_TRANSLATIONS } from './tokens.js';
import { DEFAULT_LLM_TRANSLATIONS } from './translations.js';

/**
 * The prices entered on the profile. A provider's form includes it when these prices apply;
 * it shows nothing when the host hides pricing.
 */
@Component({
  selector: 'hcs-llm-price-fields',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormsModule],
  // The form's flex gap applies to the divider and the grid, and to nothing when both are hidden.
  styles: [':host { display: contents; }'],
  template: `
    @if (showPricing()) {
      <div class="advanced-divider">{{ i18n().settings.modelPricingTitle }}</div>
      <div class="form-grid columns-3">
          <div class="form-group-vertical">
              <label for="llmInputPrice">{{ i18n().settings.customInputPrice }}</label>
              <input id="llmInputPrice" type="number" step="0.01" [(ngModel)]="inputPrice" (ngModelChange)="configChanged.emit()" placeholder="0.00">
          </div>
          <div class="form-group-vertical">
              <label for="llmCacheInputPrice">{{ i18n().settings.customCachePrice }}</label>
              <input id="llmCacheInputPrice" type="number" step="0.01" [(ngModel)]="cacheInputPrice" (ngModelChange)="configChanged.emit()" placeholder="0.00">
          </div>
          <div class="form-group-vertical">
              <label for="llmOutputPrice">{{ i18n().settings.customOutputPrice }}</label>
              <input id="llmOutputPrice" type="number" step="0.01" [(ngModel)]="outputPrice" (ngModelChange)="configChanged.emit()" placeholder="0.00">
          </div>
      </div>
    }
  `
})
export class LLMPriceFieldsComponent {
  inputPrice = model.required<number | undefined>();
  cacheInputPrice = model.required<number | undefined>();
  outputPrice = model.required<number | undefined>();
  /** Any of the prices was changed; the bound values have it by then. */
  configChanged = output<void>();

  private customTranslations = inject(LLM_TRANSLATIONS, { optional: true });
  public i18n = computed(() => this.customTranslations || DEFAULT_LLM_TRANSLATIONS);

  showPricing = inject(LLM_SHOW_PRICING);
}
