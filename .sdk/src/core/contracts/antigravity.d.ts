export declare const ANTIGRAVITY_PROVIDER = "antigravity";
/** Host-generated terminal errors for a particular historical native pose.
 * They are ordinary error snapshots, not learner answers or dismissals. */
export declare const ANTIGRAVITY_POSE_UNSYNCHRONIZED = "This Antigravity question or problem is saved, but its native continuation is not synchronized. It cannot be answered in this session.";
export declare const ANTIGRAVITY_POSE_METADATA_UNAVAILABLE = "Antigravity model metadata is not available yet. Refresh the model catalog and reload this session to check whether the saved question or problem can be resumed.";
export declare const antigravityPoseErrorId: (messageId: string) => string;
/** Side answers retain their text when native continuation is unavailable.
 * These host messages are not ordinary provider failures offering Retry. */
export declare const ANTIGRAVITY_SIDE_UNSYNCHRONIZED = "This Antigravity side answer is saved, but its native continuation is not synchronized. This thread cannot be continued with Antigravity.";
export declare const ANTIGRAVITY_SIDE_METADATA_UNAVAILABLE = "Antigravity model metadata is not available yet. Refresh the model catalog and reload this side conversation to check whether it can be resumed.";
export declare function isAntigravitySideContinuationUnavailable(error: string | undefined): boolean;
/** Installation/version and optional metadata discovery. Never a quota,
 * billing, or successful-inference verdict. */
export interface AntigravityStatus {
    state: "not-found" | "meets-minimum" | "update-required" | "version-unchecked";
    version: string | null;
    minimumVersion: string;
    modelCount?: number;
    catalogError?: string;
}
export declare const ANTIGRAVITY_MINIMUM_VERSION = "1.5.28";
