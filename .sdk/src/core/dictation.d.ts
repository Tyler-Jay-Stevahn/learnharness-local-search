export declare const DICTATION_ENGINES: readonly [{
    readonly id: "deepgram";
    readonly label: "Deepgram";
    readonly keyId: "DEEPGRAM_API_KEY";
}, {
    readonly id: "parakeet";
    readonly label: "Parakeet (on-device)";
}, {
    readonly id: "custom";
    readonly label: "Custom transcription server";
}, {
    readonly id: "openai";
    readonly label: "OpenAI";
    readonly keyId: "OPENAI_API_KEY";
}, {
    readonly id: "groq";
    readonly label: "Groq";
    readonly keyId: "GROQ_API_KEY";
}];
export type DictationEngineId = (typeof DICTATION_ENGINES)[number]["id"];
export declare function isDictationEngineId(value: unknown): value is DictationEngineId;
export declare const GROQ_DICTATION_MODELS: readonly ["whisper-large-v3-turbo", "whisper-large-v3"];
export type GroqDictationModel = (typeof GROQ_DICTATION_MODELS)[number];
export declare function isGroqDictationModel(value: unknown): value is GroqDictationModel;
export declare const DICTATION_SAMPLE_RATE = 16000;
/** Batch engines buffer at most ten minutes of mono s16le audio. */
export declare const DICTATION_MAX_PCM_BYTES: number;
/** Preserve configured legacy Deepgram setups without picking a cloud
 * engine for a new learner. Other API keys never select dictation. */
export declare function selectedDictationEngine(engine: DictationEngineId | undefined, deepgramKeyPresent: boolean): DictationEngineId | null;
/** Nova-3 monolingual language codes, including documented locale aliases.
 * Source: https://developers.deepgram.com/docs/models-languages-overview
 * Multilingual is a separate mode; its supported language set differs.
 */
declare const NOVA_3_LANGUAGES: readonly [readonly ["Afrikaans", readonly ["af", "af-ZA"]], readonly ["Arabic", readonly ["ar", "ar-AE", "ar-SA", "ar-QA", "ar-KW", "ar-SY", "ar-LB", "ar-PS", "ar-JO", "ar-EG", "ar-SD", "ar-TD", "ar-MA", "ar-DZ", "ar-TN", "ar-IQ", "ar-IR"]], readonly ["Armenian", readonly ["hy"]], readonly ["Assamese", readonly ["as", "as-IN"]], readonly ["Belarusian", readonly ["be"]], readonly ["Bengali", readonly ["bn"]], readonly ["Bosnian", readonly ["bs"]], readonly ["Bulgarian", readonly ["bg"]], readonly ["Catalan", readonly ["ca"]], readonly ["Chinese (Cantonese, Traditional)", readonly ["zh-HK"]], readonly ["Chinese (Mandarin, Simplified)", readonly ["zh", "zh-CN", "zh-Hans"]], readonly ["Chinese (Mandarin, Traditional)", readonly ["zh-TW", "zh-Hant"]], readonly ["Croatian", readonly ["hr"]], readonly ["Czech", readonly ["cs", "cs-CZ"]], readonly ["Danish", readonly ["da", "da-DK"]], readonly ["Dutch", readonly ["nl"]], readonly ["English", readonly ["en", "en-US", "en-AU", "en-GB", "en-IN", "en-NZ"]], readonly ["Estonian", readonly ["et"]], readonly ["Finnish", readonly ["fi"]], readonly ["Flemish", readonly ["nl-BE"]], readonly ["French", readonly ["fr", "fr-CA"]], readonly ["Georgian", readonly ["ka", "ka-GE"]], readonly ["German", readonly ["de"]], readonly ["German (Switzerland)", readonly ["de-CH"]], readonly ["Greek", readonly ["el"]], readonly ["Gujarati", readonly ["gu", "gu-IN"]], readonly ["Hebrew", readonly ["he"]], readonly ["Hindi", readonly ["hi"]], readonly ["Hungarian", readonly ["hu"]], readonly ["Indonesian", readonly ["id"]], readonly ["Italian", readonly ["it"]], readonly ["Japanese", readonly ["ja"]], readonly ["Kannada", readonly ["kn"]], readonly ["Kazakh", readonly ["kk", "kk-KZ"]], readonly ["Korean", readonly ["ko", "ko-KR"]], readonly ["Latvian", readonly ["lv"]], readonly ["Lithuanian", readonly ["lt"]], readonly ["Macedonian", readonly ["mk"]], readonly ["Malay", readonly ["ms"]], readonly ["Marathi", readonly ["mr"]], readonly ["Mongolian", readonly ["mn"]], readonly ["Nepali", readonly ["ne"]], readonly ["Norwegian", readonly ["no"]], readonly ["Pashto", readonly ["ps", "ps-AF"]], readonly ["Persian", readonly ["fa"]], readonly ["Polish", readonly ["pl"]], readonly ["Portuguese", readonly ["pt", "pt-BR", "pt-PT"]], readonly ["Punjabi", readonly ["pa", "pa-IN"]], readonly ["Romanian", readonly ["ro"]], readonly ["Russian", readonly ["ru"]], readonly ["Serbian", readonly ["sr"]], readonly ["Slovak", readonly ["sk"]], readonly ["Slovenian", readonly ["sl"]], readonly ["Spanish", readonly ["es", "es-419"]], readonly ["Swedish", readonly ["sv", "sv-SE"]], readonly ["Tagalog", readonly ["tl"]], readonly ["Tamil", readonly ["ta"]], readonly ["Telugu", readonly ["te"]], readonly ["Thai", readonly ["th", "th-TH"]], readonly ["Turkish", readonly ["tr", "tr-TR"]], readonly ["Ukrainian", readonly ["uk"]], readonly ["Urdu", readonly ["ur"]], readonly ["Vietnamese", readonly ["vi"]]];
export type DictationLanguage = "multi" | (typeof NOVA_3_LANGUAGES)[number][1][number];
export declare const DICTATION_LANGUAGES: readonly {
    code: DictationLanguage;
    label: string;
}[];
/** Batch HTTP engines send a single ISO 639-1 hint, or omit the hint for
 * automatic detection. Regional language/script choices are Deepgram-only;
 * these are generic hints, not a guarantee of every model's capabilities.
 * https://developers.openai.com/api/reference/resources/audio/subresources/transcriptions/methods/create
 * https://console.groq.com/docs/api-reference
 *
 * Keep the persisted language vocabulary unchanged: choosing another engine
 * must not rewrite a saved Deepgram locale. The picker and HTTP request
 * instead use the same projection into the effective hint. */
export declare function batchDictationLanguageHint(language: DictationLanguage): DictationLanguage | undefined;
export declare const BATCH_DICTATION_LANGUAGES: typeof DICTATION_LANGUAGES;
export declare function isDictationLanguage(value: unknown): value is DictationLanguage;
/** Only language varies. Keep the owner's tuned streaming parameters. */
export declare function deepgramListenUrl(language: DictationLanguage): string;
export {};
