import { PAGERS, TRUNCATORS } from "../common/commands.ts";
import { addFinding } from "../common/findings.ts";
import { isHelpOrVersionRequest } from "../common/help.ts";
import { isNonRegularSinkTarget, isNullSinkTarget } from "../common/sinks.ts";
import {
    DISCARD_CMDLETS,
    EXTERNAL_LOSSY_FILTERS,
    FILE_SINK_CMDLETS,
    TRUNCATION_PARAMS,
    errorActionDiscard,
    findParameter,
    hasParameter,
    parameterValue,
} from "./policy.ts";
import { resolveVariableValue } from "./variables.ts";
import { externalHeadTailReadsFile, fileSinkTarget, getContentReadsFile } from "./files.ts";
import type { AnalyzeContext, CommandRef, PowerShellGuardFinding } from "./types.ts";
import type { RedirectToken } from "./token-types.ts";

export function classifyRedirect(
    token: RedirectToken,
    context: AnalyzeContext,
    stageQuick: boolean,
    stageQuiet: boolean,
    stagePreserves = false,
): PowerShellGuardFinding | undefined {
    if (!context.config.blockRedirects) return undefined;
    if (token.duplication) return undefined; // `2>&1`, `*>&1`: streams are merged, not dropped.
    if (!token.target) return undefined;

    const rawTarget = token.target.trim();
    if (!rawTarget) return undefined;
    const resolvedTarget = resolveVariableValue(rawTarget, context.variables);
    const target = (resolvedTarget ?? rawTarget).trim();
    const targetQuoted = resolvedTarget === undefined ? token.targetQuoted : false;

    const discard = isNullSinkTarget(target, context.cwd, targetQuoted) || isNonRegularSinkTarget(target, context.cwd);
    if (!discard) return undefined;

    const isStderrOnly = token.fd === "2";
    if (stagePreserves && isNullSinkTarget(target, context.cwd, targetQuoted)) {
        return undefined;
    }
    if (stageQuiet && isNullSinkTarget(target, context.cwd, targetQuoted)) {
        return undefined;
    }
    if (context.benchmarking && isNullSinkTarget(target, context.cwd, targetQuoted)) {
        return undefined;
    }
    if (
        isStderrOnly &&
        stageQuick &&
        context.config.allowQuickStderrNull &&
        isNullSinkTarget(target, context.cwd, targetQuoted)
    ) {
        return undefined;
    }

    const fdPrefix = token.fd ?? "";
    return {
        kind: isStderrOnly ? "stderr-redirect" : "redirect",
        pattern: `${fdPrefix}${token.op}${rawTarget}`,
        snippet: "",
    };
}

type ClassifyInput = {
    ref: CommandRef;
    canonical: string;
    consumes: boolean;
    context: AnalyzeContext;
    snippet: string;
    stagePipedInput: boolean;
    stageQuick: boolean;
    stageQuiet: boolean;
    safeUpstream: boolean;
    upstreamQuiet: boolean;
    preservedUpstream: boolean;
    producerName?: string;
};

export function classifyCommand(input: ClassifyInput): void {
    const { ref, canonical, consumes, context, snippet } = input;
    const args = ref.args;
    const asksForHelp = isHelpOrVersionRequest(args);

    const getContentWait = canonical === "get-content" && hasParameter(args, ["wait"]);
    const externalFollow =
        TRUNCATORS.has(canonical) &&
        args.some((arg) => arg.value === "-f" || arg.value === "-F" || arg.value.startsWith("--follow"));

    const finding = (kind: PowerShellGuardFinding["kind"], pattern: string): void => {
        const lowValueStage = input.stageQuick || input.stageQuiet;
        if (kind === "stderr-redirect" && lowValueStage && context.config.allowQuickStderrNull) {
            return;
        }
        if (
            (kind === "filter" || kind === "truncator") &&
            (input.safeUpstream || input.preservedUpstream) &&
            !getContentWait &&
            !externalFollow
        ) {
            return;
        }
        if (kind === "discard" && (input.safeUpstream || input.preservedUpstream || input.upstreamQuiet)) {
            return;
        }
        if (kind === "discard" && context.benchmarking) return;
        if (kind === "truncator" && !input.stagePipedInput) {
            if (canonical === "get-content" && getContentReadsFile(ref)) return;
            if (TRUNCATORS.has(canonical) && externalHeadTailReadsFile(ref, context)) return;
        }
        addFinding(context.findings, {
            kind,
            pattern,
            snippet,
            source: context.source || undefined,
            ...(input.producerName ? { producer: input.producerName } : {}),
        });
    };

    // Truncating cmdlets.
    const truncationNames = TRUNCATION_PARAMS[canonical];
    if (truncationNames && !asksForHelp) {
        const matched = findParameter(args, truncationNames);
        if (matched && (matched !== "unique" || consumes)) {
            finding("truncator", `${ref.name} -${matched}`);
        }
    }

    if (canonical === "get-random" && consumes && !hasParameter(args, ["shuffle"])) {
        finding("truncator", ref.name);
    }

    // External head/tail always show only part of their input.
    if (TRUNCATORS.has(canonical) && !asksForHelp) {
        finding("truncator", canonical);
    }

    // Pagers.
    if (PAGERS.has(canonical) && !asksForHelp) {
        finding("pager", canonical);
    }
    if (canonical === "out-host" && hasParameter(args, ["paging"])) {
        finding("pager", "Out-Host -Paging");
    }

    // Explicit discard cmdlets, but only when they actually consume output.
    if (
        context.config.blockDiscards &&
        consumes &&
        DISCARD_CMDLETS.has(canonical)
    ) {
        finding("discard", ref.name);
    }

    // `-ErrorAction SilentlyContinue/Ignore` discards the error stream.
    if (context.config.blockDiscards) {
        const discarded = errorActionDiscard(args);
        if (discarded) finding("stderr-redirect", `-ErrorAction ${discarded}`);
    }

    // File-writing cmdlets are fine for regular files but not discard sinks.
    if (context.config.blockRedirects && FILE_SINK_CMDLETS.has(canonical)) {
        const rawTarget = fileSinkTarget(args);
        const target = rawTarget
            ? resolveVariableValue(rawTarget, context.variables) ?? rawTarget
            : undefined;
        if (
            target &&
            (isNullSinkTarget(target, context.cwd) || isNonRegularSinkTarget(target, context.cwd))
        ) {
            finding("redirect", `${ref.name} ${target}`);
        }
    }

    if (context.config.blockRedirects && canonical === "start-process") {
        for (const parameter of ["redirectstandardoutput", "redirectstandarderror"]) {
            const rawTarget = parameterValue(args, [parameter]);
            const target = rawTarget
                ? resolveVariableValue(rawTarget, context.variables) ?? rawTarget
                : undefined;
            if (
                target &&
                (isNullSinkTarget(target, context.cwd) || isNonRegularSinkTarget(target, context.cwd))
            ) {
                finding(
                    parameter === "redirectstandarderror" ? "stderr-redirect" : "redirect",
                    `${ref.name} -${parameter} ${target}`,
                );
            }
        }
    }

    // Lossy filters when they consume another command's output.
    if (consumes && !asksForHelp) {
        if (
            canonical === "select-string" ||
            canonical === "where-object" ||
            canonical === "measure-object" ||
            canonical === "group-object"
        ) {
            finding("filter", ref.name);
        } else if (canonical === "sort-object") {
            const unique =
                hasParameter(args, ["unique"]) ||
                args.some((arg) => /^-[A-Za-z]*u[A-Za-z]*$/.test(arg.value)) ||
                args.some((arg) => arg.value.toLowerCase() === "--unique");
            if (unique) finding("filter", `${ref.name} -Unique`);
        } else if (EXTERNAL_LOSSY_FILTERS.has(canonical)) {
            finding("filter", canonical);
        } else if (
            context.config.extraFilters.has(canonical) ||
            context.config.extraFilters.has(ref.name.toLowerCase())
        ) {
            finding("filter", ref.name);
        }
    }
}
