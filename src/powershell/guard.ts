import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

import {
    resolveShellFilterGuardConfig,
    type ShellFilterGuardConfig,
} from "../common/config.ts";
import { registerShellGuard } from "../common/register-guard.ts";
import { evaluatePowerShellCommand } from "./analyzer.ts";
import { normalizeCommandName } from "./policy.ts";

export { evaluatePowerShellCommand } from "./analyzer.ts";
export type { PowerShellGuardDecision, PowerShellGuardFinding } from "./types.ts";

export const POWERSHELL_OUTPUT_INSTRUCTION =
    "In the powershell tool, for any command that's expected to run longer than a few seconds and produce a lot of outputs, do not redirect or filter the outputs at the end. " +
    "Pi will save the outputs and give you a summary. " +
    "This is crucial for preserving logs and avoiding repeated slow runs.";

export function registerPowerShellGuard(pi: ExtensionAPI, config: ShellFilterGuardConfig): void {
    const resolved = resolveShellFilterGuardConfig(config, normalizeCommandName);
    registerShellGuard(
        pi,
        "powershell",
        resolved,
        (command, timeout, cwd) => evaluatePowerShellCommand(command, timeout, resolved, cwd),
        POWERSHELL_OUTPUT_INSTRUCTION,
        "Blocked a PowerShell command that would hide its output.",
    );
}
