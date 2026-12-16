export declare const CLAUDE_CODE_PROVIDER = "claude-code";
/** Fixed supported CLI aliases, not account-specific model discovery. */
export declare const CLAUDE_CODE_MODEL_ALIASES: readonly [{
    readonly id: "opus";
    readonly name: "Claude Opus";
}, {
    readonly id: "sonnet";
    readonly name: "Claude Sonnet";
}, {
    readonly id: "haiku";
    readonly name: "Claude Haiku";
}, {
    readonly id: "fable";
    readonly name: "Claude Fable";
}];
/** Installation/version only. Never an authentication, quota, or billing verdict. */
export interface ClaudeCodeStatus {
    state: "not-found" | "meets-minimum" | "update-required" | "version-unchecked";
    version: string | null;
    minimumVersion: string;
}
export declare const CLAUDE_CODE_MINIMUM_VERSION = "2.1.259";
