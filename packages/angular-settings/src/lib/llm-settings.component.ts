import { 
    ChangeDetectionStrategy,
    Component, 
    inject, 
    signal, 
    output, 
    computed, 
    Injector, 
    Type, 
    ComponentRef,
    InjectionToken,
    OnInit,
    OnDestroy,
    input
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { PortalModule, ComponentPortal } from '@angular/cdk/portal';
import { LLMManager, LLMConfig, LLMProvider, LLMProviderConfig, ILLMStorage } from '@hcs/llm-core';

import { 
    LLM_TRANSLATIONS, 
    DEFAULT_LLM_TRANSLATIONS,
    LLM_STORAGE_TOKEN,
    LLM_CONFIG_DATA,
    LLM_CONFIRM,
    LLM_SHOW_PRICING
} from '@hcs/llm-angular-common';

interface TestStatus {
    kind: 'success' | 'error';
    text: string;
}

type NativeToolCallsChoice = 'auto' | 'yes' | 'no';

/** Long enough for a model on a slow computer to think before its greeting. */
const CONNECTION_TEST_TIMEOUT_MS = 60_000;

// These would normally be imported from the provider-ui packages
// If we haven't created them yet, we'll need to define where they come from.
// For now, I'll assume they will be provided via a registry or injected.
@Component({
    selector: 'hcs-llm-settings',
    standalone: true,
    changeDetection: ChangeDetectionStrategy.OnPush,
    imports: [CommonModule, FormsModule, PortalModule],
    templateUrl: './llm-settings.component.html',
    styleUrl: './llm-settings.component.scss'
})
export class LLMSettingsComponent implements OnInit, OnDestroy {
    settingsClosed = output<void>();
    showPricing = input<boolean>(true);
    showRateLimits = input<boolean>(true);

    // These should be provided in the app root or via a module
    private manager = inject(LLMManager);
    private storage = inject(LLM_STORAGE_TOKEN);
    private injector = inject(Injector);
    private confirm = inject(LLM_CONFIRM);

    // I18n bridge
    private customTranslations = inject(LLM_TRANSLATIONS, { optional: true });
    public i18n = computed(() => this.customTranslations || DEFAULT_LLM_TRANSLATIONS);
    
    private unsubscribe?: () => void;

    private static readonly PROVIDER_DISPLAY_NAMES: Record<string, string> = {
        'gemini': 'Google Gemini',
        'openai': 'OpenAI-compatible (Chat Completions)',
        'openai-responses': 'OpenAI (Responses API)',
        'claude': 'Claude (Anthropic)',
        'llama.cpp': 'Llama.cpp (Local)'
    };

    /** The registered providers; a profile whose provider is not registered adds it as a disabled entry. */
    providerOptions = computed(() => {
        const registered = this.manager.getRegistry().listProviders();
        const options = registered.map(id => ({ id, name: LLMSettingsComponent.PROVIDER_DISPLAY_NAMES[id] ?? id, disabled: false }));
        const current = this.editingConfig()?.provider;
        if (current && !registered.includes(current)) options.push({ id: current, name: current, disabled: true });
        return options;
    });

    // List of configs - we manually sync with storage since it's now pure TS
    configs = signal<LLMConfig[]>([]);

    ngOnInit() {
        this.loadConfigs();
        this.unsubscribe = this.storage.subscribe((newConfigs) => this.configs.set(newConfigs));
    }

    ngOnDestroy() {
        this.unsubscribe?.();
    }

    async loadConfigs() {
        await this.useStorage(async () => this.configs.set(await this.storage.getAll()));
    }

    /** The text of a failed storage call, shown until the next call. */
    storageError = signal('');

    private async useStorage(work: () => Promise<void>) {
        this.storageError.set('');
        try {
            await work();
        } catch (e) {
            this.storageError.set(e instanceof Error && e.message || String(e));
        }
    }

    // Editing state
    editingConfig = signal<LLMConfig | null>(null);

    // Dynamic Portal for Provider-specific settings
    // In a real modular setup, we'd have a Registry of UI components
    configPortal = computed(() => {
        const config = this.editingConfig();
        if (!config) return null;

        const provider = this.manager.getProvider(config.provider);
        if (!provider || !provider.settingsComponentId) return null;

        // In a real monorepo, we'd resolve the string ID to a Type<any>
        // For this demo, we'll need a way for the user to register these UI components.
        const component = this.resolveUIComponent(provider.settingsComponentId);
        if (!component) return null;

        const portalInjector = Injector.create({
            providers: [
                { provide: LLM_CONFIG_DATA, useValue: config },
                { provide: LLM_SHOW_PRICING, useValue: this.showPricing }
            ],
            parent: this.injector
        });

        return new ComponentPortal(component, null, portalInjector);
    });

    private resolveUIComponent(id: string): Type<any> | undefined {
        return this.manager.getRegistry().getUIComponent(id);
    }


    /** What was entered for the other providers since the editor was opened. */
    private settingsByProvider = new Map<string, LLMProviderConfig>();

    /** Settings stay with the provider they were entered for: a key must not reach another service. */
    onProviderChange(newProvider: string) {
        const current = this.editingConfig();
        if (!current) return;
        this.settingsByProvider.set(current.provider, current.settings);
        const settings = this.settingsByProvider.get(newProvider)
            ?? { modelId: this.manager.getProvider(newProvider)?.getDefaultModelId() ?? '' };
        this.editingConfig.set({ ...current, provider: newProvider, settings });
        this.clearTest();
    }

    private openEditor(config: LLMConfig) {
        this.settingsByProvider.clear();
        this.storageError.set('');
        this.editingConfig.set(config);
        this.clearTest();
    }

    /** The edited profile's `supportsNativeToolCalls`; 'auto' leaves it unset. Read on every check, since the form writes the profile in place. */
    nativeToolCalls(): NativeToolCallsChoice {
        const setting = this.editingConfig()?.settings.additionalSettings?.['supportsNativeToolCalls'];
        if (typeof setting !== 'boolean') return 'auto';
        return setting ? 'yes' : 'no';
    }

    setNativeToolCalls(choice: NativeToolCallsChoice) {
        const config = this.editingConfig();
        if (!config) return;
        const settings = config.settings.additionalSettings ??= {};
        if (choice === 'auto') delete settings['supportsNativeToolCalls'];
        else settings['supportsNativeToolCalls'] = choice === 'yes';
    }

    testStatus = signal<TestStatus | null>(null);
    readonly testStatusIcons: Record<TestStatus['kind'], string> = { success: '✅', error: '❌' };
    testResponse = signal<string>('');
    isTesting = signal(false);

    private clearTest() {
        this.testStatus.set(null);
        this.testResponse.set('');
    }

    // Pricing estimation fields
    costTrigger = signal(0);
    modelPricing = computed(() => {
        this.costTrigger(); // Dependency
        if (!this.showPricing()) return null;
        
        const config = this.editingConfig();
        if (!config) return null;

        const provider = this.manager.getProvider(config.provider);
        if (!provider) return null;

        const s = config.settings;
        const inputPrice = s.inputPrice ?? 0;
        const cachePrice = s.cacheInputPrice ?? 0;
        const outputPrice = s.outputPrice ?? 0;

        // Only show if at least one price is defined and > 0
        if (inputPrice === 0 && cachePrice === 0 && outputPrice === 0) return null;

        // Generic estimation values (could be made inputs later)
        const estInput = 50000;
        const estCached = 10000;
        const estOutput = 5000;

        const inputCost = (estInput / 1000000) * inputPrice;
        const cacheCost = (estCached / 1000000) * cachePrice;
        const outputCost = (estOutput / 1000000) * outputPrice;
        const total = inputCost + cacheCost + outputCost;

        return {
            inputPrice,
            cachePrice,
            outputPrice,
            inputCost,
            cacheCost,
            outputCost,
            total,
            estInput,
            estCached,
            estOutput
        };
    });

    createConfig() {
        const newConfig: LLMConfig = {
            id: crypto.randomUUID(),
            name: this.i18n().settings.newConfigName,
            provider: 'openai',
            settings: {
                modelId: undefined,
                apiKey: ''
            }
        };
        this.openEditor(newConfig);
    }

    editConfig(config: LLMConfig) {
        this.openEditor(JSON.parse(JSON.stringify(config)));
    }

    copyConfig(config: LLMConfig) {
        const cloned = JSON.parse(JSON.stringify(config));
        cloned.id = crypto.randomUUID();
        // Function replacer: a `$` in the profile name must not be read as a replacement pattern.
        cloned.name = this.i18n().settings.copyName.replace('{{name}}', () => cloned.name);
        this.openEditor(cloned);
    }

    async saveConfig() {
        const config = this.editingConfig();
        if (!config) return;
        await this.useStorage(async () => {
            await this.storage.save(config);
            // The user can have opened another profile while this one was being stored.
            if (this.editingConfig() === config) this.editingConfig.set(null);
            this.configs.set(await this.storage.getAll()); // Manual sync
        });
    }

    onPortalAttached(ref: any) {
        if (!ref || !(ref instanceof ComponentRef)) return;

        // Subscribe to child's configChanged output to trigger re-calc
        const instance = ref.instance;
        if (instance.configChanged) {
            instance.configChanged.subscribe(() => {
                this.costTrigger.update((v: number) => v + 1);
            });
        }
    }

    async deleteConfig(id: string) {
        if (!await this.confirm(this.i18n().settings.confirmDelete)) return;
        await this.useStorage(async () => {
            await this.storage.delete(id);
            this.configs.set(await this.storage.getAll());
        });
    }

    async testConnection() {
        const config = this.editingConfig();
        if (!config) return;

        const t = this.i18n().settings;
        // Another provider or profile can be on screen by the time the answer comes.
        const isShown = () => this.editingConfig() === config;
        this.isTesting.set(true);
        this.clearTest();

        try {
            const provider = await this.manager.getProviderForConfig(config);
            if (!provider) throw new Error(t.providerNotFound);

            const stream = provider.generateContentStream(
                config.settings,
                [{ role: 'user', parts: [{ text: 'Hello, are you alive? Please reply with a short greeting.' }] }],
                'You are a testing assistant.',
                { signal: AbortSignal.timeout(CONNECTION_TEST_TIMEOUT_MS) }
            );

            let result = '';
            for await (const chunk of stream) {
                if (!isShown()) return;
                if (chunk.text && !chunk.thought) {
                    result += chunk.text;
                    this.testResponse.set(result);
                }
            }

            if (!isShown()) return;
            this.testStatus.set(result
                ? { kind: 'success', text: t.testSuccess }
                : { kind: 'error', text: t.testEmpty });
        } catch (e: any) {
            if (!isShown()) return;
            const msg = e?.message || String(e);
            this.testStatus.set({ kind: 'error', text: t.testError.replace('{{msg}}', () => msg) });
        } finally {
            this.isTesting.set(false);
        }
    }

    cancelEdit() {
        if (this.editingConfig()) {
            this.editingConfig.set(null);
            this.loadConfigs();
        } else {
            this.settingsClosed.emit();
        }
    }
}
