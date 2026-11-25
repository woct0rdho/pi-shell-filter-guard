import type { ResolvedShellFilterGuardConfig } from "../common/config.ts";
import type { ShellGuardFinding } from "../common/findings.ts";

export type { PipelineRisk } from "../common/pipeline.ts";
import type { Word } from "./token-types.ts";
import type { BashVariable } from "./variables.ts";

export type BashGuardFinding = ShellGuardFinding;

export type CommandRef = {
    name: string;
    args: Word[];
    quick?: boolean;
};

export type AnalyzeContext = {
    config: ResolvedShellFilterGuardConfig;
    findings: BashGuardFinding[];
    depth: number;
    stdinPiped: boolean;
    source: string;
    cwd: string;
    variables: Map<string, BashVariable>;
    functions: Map<string, boolean>;
    remote?: boolean;
};
