import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

import type { ResolvedShellFilterGuardConfig } from "./config.ts";
import type { ShellGuardDecision } from "./findings.ts";

export type GuardEvaluator = (
    command: unknown,
    timeout: unknown,
    cwd: string,
) => ShellGuardDecision;

// Both shell tools use the same tool_call contract. Keep the registration,
// notification, and block response in one place so the language modules only
// supply their evaluator and fallback instruction.
export function registerShellGuard(
    pi: ExtensionAPI,
    toolName: "bash" | "powershell",
    config: ResolvedShellFilterGuardConfig,
    evaluate: GuardEvaluator,
    fallbackInstruction: string,
    notification: string,
): void {
    pi.on("tool_call", (event, ctx) => {
        if (event.toolName !== toolName) return;
        const input = event.input as { command?: unknown; timeout?: unknown };
        const decision = evaluate(input.command, input.timeout, ctx.cwd);
        if (!decision.blocked) return;

        if (config.notify) {
            ctx.ui.notify(notification, "warning");
        }

        return {
            block: true,
            reason: decision.reason ?? fallbackInstruction,
        };
    });
}
