import type { ResolvedShellFilterGuardConfig } from "../common/config.ts";
import type { ShellGuardDecision, ShellGuardFinding } from "../common/findings.ts";
import type { Word } from "./token-types.ts";

export type PowerShellGuardFinding = ShellGuardFinding;
export type PowerShellGuardDecision = ShellGuardDecision;

export type CommandRef = {
    name: string;
    args: Word[];
};

export type AnalyzeContext = {
    config: ResolvedShellFilterGuardConfig;
    findings: PowerShellGuardFinding[];
    depth: number;
    source: string;
    cwd: string;
    variables: Map<string, string>;
    functions: Map<string, boolean>;
    benchmarking: boolean;
    // Risk inherited by a script block from the pipeline that produced its input.
    inheritedRisk?: { risky: boolean; name?: string };
};
