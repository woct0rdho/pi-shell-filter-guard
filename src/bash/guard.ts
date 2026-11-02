import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

import {
    resolveShellFilterGuardConfig,
    type ShellFilterGuardConfig,
} from "../common/config.ts";
import { registerShellGuard } from "../common/register-guard.ts";
import { baseName } from "../common/text.ts";
import { evaluateBashCommand } from "./analyzer.ts";

export { evaluateBashCommand } from "./analyzer.ts";
export type { BashGuardDecision, BashGuardFinding } from "./analyzer.ts";

export const BASH_OUTPUT_INSTRUCTION =
    "In the bash tool, for any command that's expected to run longer than a few seconds and produce a lot of outputs, do not redirect or filter the outputs at the end. " +
    "Pi will save the outputs and give you a summary. " +
    "This is crucial for preserving logs and avoiding repeated slow runs.";

export function registerBashGuard(pi: ExtensionAPI, config: ShellFilterGuardConfig): void {
    const resolved = resolveShellFilterGuardConfig(config, baseName);
    registerShellGuard(
        pi,
        "bash",
        resolved,
        (command, timeout, cwd) => evaluateBashCommand(command, timeout, resolved, cwd),
        BASH_OUTPUT_INSTRUCTION,
        "Blocked a bash command that would hide its output.",
    );
}
