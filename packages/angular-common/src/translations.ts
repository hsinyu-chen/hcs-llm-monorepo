/**
 * Interface for the required translation keys in the LLM Settings UI.
 */
export interface LLMTranslations {
    settings: {
        title: string;
        newConfig: string;
        save: string;
        cancel: string;
        copy: string;
        /** Template for a copied profile's name; `{{name}}` is the source profile's name. */
        copyName: string;
        edit: string;
        delete: string;
        namePlaceholder: string;
        noProfiles: string;
        totalProjection: string;
        test: string;
        confirmDelete: string;
        testing: string;
        testSuccess: string;
        /** `{{msg}}` is the error message. */
        testError: string;
        testEmpty: string;
        newConfigName: string;
        configName: string;
        provider: string;
        presetModel: string;
        temperature: string;
        freqPenalty: string;
        presPenalty: string;
        modelPricingTitle: string;
        modelRates: string;
        modelInput: string;
        modelCached: string;
        modelOutput: string;
        modelEstDisclaimer: string;
        customInputPrice: string;
        customCachePrice: string;
        customOutputPrice: string;
        rateLimitTitle: string;
        maxConcurrentRequests: string;
        minRequestInterval: string;
        modelResponse: string;
        topP: string;
        topK: string;
        minP: string;
        repeatPenalty: string;
        maxTokens: string;
        /** Placeholder of a sampling field left unset, so the server's own default applies. */
        serverDefault: string;
        /** Choice that leaves a setting unset, so the API's own default applies. */
        apiDefault: string;
        maxTokensIncludesThinking: string;
        maxTokensIncludesReasoning: string;
        nativeToolCalls: string;
        nativeToolCallsAuto: string;
        nativeToolCallsYes: string;
        nativeToolCallsNo: string;
        /** Below the native tool calls choice. */
        nativeToolCallsHint: string;
        baseUrl: string;
        apiKey: string;
        modelId: string;
        customModelId: string;
        customModelIdPlaceholder: string;
        /** The empty entry of the preset menu. */
        choosePreset: string;
        /** The name of a button without text. */
        listModels: string;
        serverModels: string;
        /** The empty entry of the server model menu. */
        chooseModel: string;
        /** `{{count}}` is the number of models the server listed. */
        serverModelCount: string;
        /** The name of a button without text. */
        refreshModel: string;
        refreshing: string;
        sampling: string;
        reasoning: string;
        enableThinking: string;
        reasoningEffort: string;
        /** For a choice whose entries show their token budget. */
        reasoningBudget: string;
        extendedConfig: string;
        useChatTemplateKwargs: string;
        enableContextCache: string;
        enableContextCacheHint: string;
        cacheTtl: string;
        cacheTtlHour: string;
        cacheTtlMinutes: string;
        /** Below the choice of how long the cache is kept. */
        cacheTtlHint: string;
        /** Below the model, for one that takes only small answer schemas. */
        smallFormatsOnlyHint: string;
        /** Below the model; `{{input}}` and `{{output}}` are its prices per 1M tokens. */
        modelPrice: string;
        /** After `modelPrice`, for a model whose long prompts cost more; `{{tokens}}` is where they begin. */
        modelLongPromptPrice: string;
        /** Below the reasoning effort, for a model whose thinking cannot be turned off. */
        alwaysThinks: string;
        /** The entry of the reasoning effort that turns thinking off. */
        thinkingOff: string;
        promptCache: string;
        persistSlot: string;
        persistSlotHint: string;
        /** Goes into `testError` as `{{msg}}`. */
        providerNotFound: string;
    }
}

/**
 * Default English translations for fallback.
 */
export const DEFAULT_LLM_TRANSLATIONS: LLMTranslations = {
    settings: {
        title: 'LLM Configuration Management',
        newConfig: 'Add New Profile',
        save: 'Save Changes',
        cancel: 'Cancel',
        copy: 'Copy',
        copyName: '{{name}} (Copy)',
        edit: 'Edit',
        delete: 'Delete',
        namePlaceholder: 'Enter name...',
        noProfiles: 'No profiles found.',
        totalProjection: 'Total Projection:',
        test: 'Test Connection',
        confirmDelete: 'Are you sure you want to delete this profile?',
        testing: 'Testing...',
        testSuccess: 'Connection successful!',
        testError: 'Connection failed: {{msg}}',
        testEmpty: 'The model returned an empty response.',
        newConfigName: 'New Profile',
        configName: 'Profile Name:',
        provider: 'Provider:',
        presetModel: 'Preset Model:',
        temperature: 'Temperature:',
        freqPenalty: 'Freq Penalty:',
        presPenalty: 'Pres Penalty:',
        modelPricingTitle: 'Model Pricing & Estimation',
        modelRates: 'Rates (per 1M tokens/USD):',
        modelInput: 'Input',
        modelCached: 'Cached',
        modelOutput: 'Output',
        modelEstDisclaimer: '* Estimates are for reference only. Actual costs depend on usage.',
        customInputPrice: 'Input Price (1M tokens/USD):',
        customCachePrice: 'Cache Price (1M tokens/USD):',
        customOutputPrice: 'Output Price (1M tokens/USD):',
        rateLimitTitle: 'Rate Limits',
        maxConcurrentRequests: 'Max Concurrent Requests',
        minRequestInterval: 'Min Request Interval (ms)',
        modelResponse: 'Model Response:',
        topP: 'Top P:',
        topK: 'Top K:',
        minP: 'Min P:',
        repeatPenalty: 'Repeat Penalty:',
        maxTokens: 'Max Tokens:',
        serverDefault: 'Server default',
        apiDefault: 'API default',
        maxTokensIncludesThinking: 'On llama-server this limit also counts thinking tokens.',
        maxTokensIncludesReasoning: 'This limit also counts reasoning tokens.',
        nativeToolCalls: 'Native Tool Calls:',
        nativeToolCallsAuto: 'Auto',
        nativeToolCallsYes: 'Yes',
        nativeToolCallsNo: 'No',
        nativeToolCallsHint: 'Auto means Yes, except on llama.cpp, where it depends on the loaded model. Choose No if the endpoint or the model handles tool calls badly.',
        baseUrl: 'Base URL:',
        apiKey: 'API Key:',
        modelId: 'Model ID:',
        customModelId: 'Custom Model ID:',
        customModelIdPlaceholder: 'Overrides the preset when filled',
        choosePreset: '-- Choose Preset Pricing --',
        listModels: 'List the server\'s models',
        serverModels: 'Server Models:',
        chooseModel: '-- Choose Model --',
        serverModelCount: 'Models on this server: {{count}}',
        refreshModel: 'Refresh from server',
        refreshing: 'Refreshing...',
        sampling: 'Sampling',
        reasoning: 'Reasoning',
        enableThinking: 'Enable Thinking:',
        reasoningEffort: 'Reasoning Effort:',
        reasoningBudget: 'Reasoning Effort (Budget):',
        extendedConfig: 'Extended Config',
        useChatTemplateKwargs: 'Use Chat Template Kwargs (OpenRouter/etc):',
        enableContextCache: 'Enable Context Cache:',
        enableContextCacheHint: 'Use Gemini explicit context caching (createCachedContent). Cuts per-turn input cost by reusing the uploaded knowledge base, but Google bills for cache storage by the hour.',
        cacheTtl: 'Keep the prompt cached for:',
        cacheTtlHour: '1 hour',
        cacheTtlMinutes: '5 minutes',
        cacheTtlHint: 'Counted from the last request that used it. Storing for an hour costs more once, and less overall when more than 5 minutes often pass between requests.',
        smallFormatsOnlyHint: 'This model cannot be held to a complex answer format. It is then asked to follow the format, and can occasionally miss it.',
        modelPrice: 'Input ${{input}}, output ${{output}} per 1M tokens (USD).',
        modelLongPromptPrice: 'With more than {{tokens}} prompt tokens, the whole request costs ${{input}} and ${{output}}.',
        alwaysThinks: 'This model always thinks.',
        thinkingOff: 'Off',
        promptCache: 'Prompt Cache (Slot Save)',
        persistSlot: 'Persist Slot to Disk:',
        persistSlotHint: 'On: each generation that uses the prompt cache saves the slot to disk afterward, except a read-only one that continues an existing snapshot, and the slot is restored before that cache is used again. Requires starting llama-server with --slot-save-path <dir>; each saved file is as large as the conversation\'s state. Off: nothing is saved or restored; after another request has used the slot, switching back relies on the server\'s own RAM prompt cache.',
        providerNotFound: 'Provider not found'
    }
};

/**
 * Full Traditional Chinese translations from LLMAvalon.
 */
export const ZH_LLM_TRANSLATIONS: LLMTranslations = {
    settings: {
        title: 'LLM 設定管理',
        newConfig: '+ 新增設定 Profile',
        save: '儲存設定',
        cancel: '取消',
        copy: '複製',
        copyName: '{{name}} (副本)',
        edit: '編輯',
        delete: '刪除',
        namePlaceholder: '輸入名稱...',
        noProfiles: '尚無設定。',
        totalProjection: '預估總計:',
        test: '測試連線',
        confirmDelete: '確定要刪除此設定？',
        testing: '測試中...',
        testSuccess: '連線成功',
        testError: '連線錯誤: {{msg}}',
        testEmpty: '模型回傳了空白回應。',
        newConfigName: '新設定',
        configName: '設定名稱:',
        provider: '供應商:',
        presetModel: '預設模型 (Preset):',
        temperature: '溫度 (Temperature):',
        freqPenalty: '詞頻懲罰 (Freq Penalty):',
        presPenalty: '存在懲罰 (Pres Penalty):',
        modelPricingTitle: '模型計費與預估',
        modelRates: '費率 (每 1M tokens/USD):',
        modelInput: '輸入',
        modelCached: '快取',
        modelOutput: '輸出',
        modelEstDisclaimer: '* 預估值僅供參考，實際費用取決於發言量與遊戲長度。',
        customInputPrice: '輸入價格 (1M tokens/USD):',
        customCachePrice: '快取輸入價格 (1M tokens/USD):',
        customOutputPrice: '輸出價格 (1M tokens/USD):',
        rateLimitTitle: '速率限制',
        maxConcurrentRequests: '最大同時請求數',
        minRequestInterval: '最小請求間隔 (ms)',
        modelResponse: '模型回應:',
        topP: 'Top P:',
        topK: 'Top K:',
        minP: 'Min P:',
        repeatPenalty: '重複懲罰 (Repeat Penalty):',
        maxTokens: '最大 Token 數 (Max Tokens):',
        serverDefault: '伺服器預設',
        apiDefault: 'API 預設',
        maxTokensIncludesThinking: '在 llama-server 上，這個上限也包含思考的 token。',
        maxTokensIncludesReasoning: '這個上限也包含思考的 token。',
        nativeToolCalls: '原生工具呼叫:',
        nativeToolCallsAuto: '自動',
        nativeToolCallsYes: '是',
        nativeToolCallsNo: '否',
        nativeToolCallsHint: '「自動」等於「是」，llama.cpp 則依載入的模型決定。端點或模型處理不好工具呼叫時選「否」。',
        baseUrl: '網址 (Base URL):',
        apiKey: 'API 金鑰:',
        modelId: '模型 ID:',
        customModelId: '自訂模型 ID:',
        customModelIdPlaceholder: '填了就取代上面選的模型',
        choosePreset: '-- 選擇預設模型與價格 --',
        listModels: '列出伺服器的模型',
        serverModels: '伺服器的模型:',
        chooseModel: '-- 選擇模型 --',
        serverModelCount: '這台伺服器的模型數: {{count}}',
        refreshModel: '從伺服器重新讀取',
        refreshing: '讀取中...',
        sampling: '取樣',
        reasoning: '思考',
        enableThinking: '啟用思考:',
        reasoningEffort: '思考強度:',
        reasoningBudget: '思考強度 (token 上限):',
        extendedConfig: '進階設定',
        useChatTemplateKwargs: '使用 Chat Template Kwargs (OpenRouter 等):',
        enableContextCache: '啟用內容快取:',
        enableContextCacheHint: '使用 Gemini 的明確內容快取 (createCachedContent)。重複使用已上傳的知識庫，降低每回合的輸入費用，但 Google 會按小時收快取儲存費。',
        cacheTtl: '提示詞的快取保留多久：',
        cacheTtlHour: '1 小時',
        cacheTtlMinutes: '5 分鐘',
        cacheTtlHint: '從最後一次用到它的請求算起。存 1 小時的那一次比較貴；兩次請求之間常常超過 5 分鐘的話，合計比較省。',
        smallFormatsOnlyHint: '這個模型收不下太複雜的回答格式，那時改成請它照著寫，偶爾可能寫錯格式。',
        modelPrice: '每 1M token：輸入 ${{input}}、輸出 ${{output}}（美元）。',
        modelLongPromptPrice: '提示詞超過 {{tokens}} 個 token 時，整個請求改收 ${{input}} 與 ${{output}}。',
        alwaysThinks: '這個模型一定會思考。',
        thinkingOff: '關閉',
        promptCache: '提示詞快取 (Slot Save)',
        persistSlot: '把 slot 存到磁碟:',
        persistSlotHint: '開啟：使用提示詞快取的生成結束後，會把 slot 存到磁碟，再次使用那份快取前先還原；只讀取、接續既有快照的生成不會存。llama-server 啟動時要加 --slot-save-path <資料夾>；每個檔案和對話的狀態一樣大。關閉：不存也不還原；slot 被其他請求用過之後，切換回來只能靠伺服器自己的記憶體快取。',
        providerNotFound: '找不到供應商'
    }
};
