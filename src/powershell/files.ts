import { statSync } from "node:fs";
import { normalize, resolve } from "node:path";
import { baseName } from "../common/text.ts";
import {
    expandHomeTarget,
    isSafeStreamTarget,
    isSpecialSinkPath,
} from "../common/sinks.ts";
import {
    EXTERNAL_HEAD_TAIL_VALUE_PARAMS,
    FILE_SINK_VALUE_PARAMS,
    GET_CONTENT_VALUE_PARAMS,
    canonicalCmdlet,
    extractCommandRef,
    hasParameter,
    parameterValue,
    positionalOperands,
} from "./policy.ts";
import { resolveVariableValue } from "./variables.ts";
import { splitStages, tokenizePowerShell, type Word } from "./tokenizer.ts";
import type { AnalyzeContext, CommandRef } from "./types.ts";

export function looksLikeFileOperand(value: string, cwd: string): boolean {
    const trimmed = value.trim();
    if (!trimmed || trimmed === "-") return false;

    // Get-Content/head/tail operands are paths. PowerShell and shell variables
    // and subexpressions are therefore file operands, not log filters.
    if (/^\$/.test(trimmed) || /^[("'@]/.test(trimmed)) return true;

    for (const part of trimmed.split(",")) {
        const candidate = part.trim();
        if (!candidate) continue;
        if (isSafeStreamTarget(candidate)) continue;
        if (isSpecialSinkPath(candidate)) continue;
        if (/[*?[\]]/.test(candidate)) return true;
        const expanded = expandHomeTarget(candidate);
        try {
            const stats = statSync(normalize(resolve(cwd, expanded)), { throwIfNoEntry: false });
            if (stats?.isFile()) return true;
            if (stats) continue; // directory or special target
        } catch {
            // Fall through to the name heuristic.
        }
        const name = baseName(candidate);
        if (!name || name === "." || name === "..") continue;
        if (/\.[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name) || candidate.includes("/") || candidate.includes("\\")) {
            return true;
        }
    }
    return false;
}

export function getContentReadsFile(ref: CommandRef): boolean {
    if (hasParameter(ref.args, ["wait"])) return false;
    if (parameterValue(ref.args, ["path", "literalpath", "pspath"])) return true;
    return positionalOperands(ref.args, GET_CONTENT_VALUE_PARAMS).length > 0;
}

export function externalHeadTailReadsFile(ref: CommandRef, context: AnalyzeContext): boolean {
    if (ref.args.some((arg) => arg.value === "-f" || arg.value === "-F" || arg.value.startsWith("--follow"))) {
        return false;
    }
    return positionalOperands(ref.args, EXTERNAL_HEAD_TAIL_VALUE_PARAMS).some((value) =>
        looksLikeFileOperand(value, context.cwd),
    );
}

export function fileSinkTarget(args: Word[]): string | undefined {
    const explicit = parameterValue(args, ["filepath", "path", "literalpath", "pspath"]);
    if (explicit) return explicit;
    return positionalOperands(args, FILE_SINK_VALUE_PARAMS)[0];
}

export function resolvedFileSinkTarget(args: Word[], context: AnalyzeContext): string | undefined {
    const target = fileSinkTarget(args);
    return target ? resolveVariableValue(target, context.variables) ?? target : undefined;
}

export function getContentFileOperand(ref: CommandRef): string | undefined {
    if (canonicalCmdlet(ref.name) !== "get-content") return undefined;
    return parameterValue(ref.args, ["path", "literalpath", "pspath"]) ??
        positionalOperands(ref.args, GET_CONTENT_VALUE_PARAMS)[0];
}

export function fileReadExpression(script: string): string | undefined {
    let value = script.trim();
    while (value.startsWith("(") && value.endsWith(")")) {
        value = value.slice(1, -1).trim();
    }
    if (!value) return undefined;
    const { tokens } = tokenizePowerShell(value);
    const stages = splitStages(value, tokens);
    if (stages.length !== 1) return undefined;
    const ref = extractCommandRef(stages[0]);
    return ref ? getContentFileOperand(ref) : undefined;
}

