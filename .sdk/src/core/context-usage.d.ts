import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { LhMessage } from "./native-messages.ts";
/** ACP prompt usage totals accumulate across internal model/tool steps.
 * Only the separately reported used context can measure occupancy. */
export declare function antigravityContextUsed(message: AssistantMessage & Pick<LhMessage, "cliContextUsed">): number | null;
/** Latest completed conversation measurement, never a request-size estimate.
 * Ordered compaction markers invalidate every earlier reading. Live callers
 * must exclude assistant slots that have not received message_end.
 * Reasoning is already inside output; totalTokens is deliberately not used.
 */
export declare function measuredContextTokens(messages: readonly LhMessage[], incompleteIds?: ReadonlySet<string>, useAntigravityOccupancy?: boolean): number | null;
