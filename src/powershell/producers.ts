import { isCommonQuickCommand, isCommonShapingCommand } from "../common/commands.ts";
import { baseName } from "../common/text.ts";
import { isNonRegularSinkTarget, isNullSinkTarget } from "../common/sinks.ts";
import {
    FILE_SINK_CMDLETS,
    DISCARD_CMDLETS,
    TRUNCATION_PARAMS,
    extractCommandRef,
    isVariableName,
    QUIET_SIDE_EFFECT_CMDLETS,
    WINDOWS_QUICK_EXTERNAL_COMMANDS,
    QUICK_CMDLETS,
    canonicalCmdlet,
    hasParameter,
    isQuickCommandName,
    isQuietSideEffectRef,
    isValueExpressionStageName,
    switchArgument,
} from "./policy.ts";
import {
    dataVariableQuickness,
    expressionQuickness,
    resolveVariableProducer,
    resolveVariableValue,
    sourceCommandInfo,
    variableKey,
} from "./variables.ts";
import { looksLikeFileOperand, resolvedFileSinkTarget } from "./files.ts";
import { tokenizePowerShell, stageWords, type Stage, type Word } from "./tokenizer.ts";
import type { AnalyzeContext, CommandRef } from "./types.ts";
import type { ProducerInfo } from "../common/pipeline.ts";

export function isQuickProducerRef(ref: CommandRef): boolean {
    return isQuickCommandName(ref.name, ref.args);
}

export function producerInfo(stage: Stage, context: AnalyzeContext): ProducerInfo {
    const ref = extractCommandRef(stage);
    if (ref) {
        const expression = ref.name.trim();
        const expressionQuick = expressionQuickness(expression, context, new Set(), 0);
        if (expressionQuick !== undefined) {
            return { quick: expressionQuick, quiet: expressionQuick, name: expression };
        }
        if (ref.name === "$_" || ref.name === "$PSItem" || ref.name.startsWith("$_.") || ref.name.startsWith("$PSItem.")) {
            return { quick: true, quiet: true, name: ref.name };
        }
        if (ref.name.startsWith("$")) {
            const member = /^(\$[A-Za-z_][A-Za-z0-9_:]*)[.\[]/.exec(ref.name);
            if (member) {
                const key = variableKey(member[1]);
                const known = key ? dataVariableQuickness(key, context, new Set()) : undefined;
                if (known === true) return { quick: true, quiet: true, name: ref.name };
                if (known === false) return { quick: false, quiet: false, name: ref.name };
                return { quick: false, quiet: true, name: ref.name };
            }
            const resolved = resolveVariableProducer(ref, stage, context);
            if (resolved) return resolved;
        }
        if (ref.name.startsWith("[") || isValueExpressionStageName(ref.name)) {
            return { quick: true, quiet: true, name: ref.name };
        }
        const quick = isQuickProducerRef(ref);
        const quiet = (quick || isQuietSideEffectRef(ref)) && canonicalCmdlet(ref.name) !== "tee-object";
        if (canonicalCmdlet(ref.name) === "cmd") {
            const script = switchArgument(ref.args, ["/c", "/k"]);
            const inner = script ? sourceCommandInfo(script, context, new Set()) : undefined;
            if (inner && isQuickCommandName(inner.name, inner.args)) {
                return { quick: false, quiet: true, name: "cmd" };
            }
        }
        return { quick, quiet, name: ref.name };
    }

    const words = stageWords(stage);
    const first = words.find((word) => word.value !== "!" && !isVariableName(word.value));
    if (first?.quoted && !stage.tokens.some((token) => token.kind === "op" && (token.value === "&" || token.value === "."))) {
        return { quick: true, quiet: true, name: first.value };
    }
    const name = first ? baseName(first.value) : undefined;
    if (name) {
        const canonical = canonicalCmdlet(name);
        if (
            QUICK_CMDLETS.has(canonical) ||
            WINDOWS_QUICK_EXTERNAL_COMMANDS.has(canonical) ||
            isCommonQuickCommand(canonical, words.slice(1))
        ) {
            return { quick: true, quiet: true, name };
        }
        if (QUIET_SIDE_EFFECT_CMDLETS.has(canonical)) return { quick: false, quiet: true, name };
    }
    return { quick: false, quiet: false };
}

export function isShapingStage(ref: CommandRef, canonical: string): boolean {
    if (canonical === "get-content" && hasParameter(ref.args, ["wait"])) return false;
    if (isQuickProducerRef(ref)) return true;
    if (TRUNCATION_PARAMS[canonical]) return true;
    if (isCommonShapingCommand(canonical)) return true;
    return DISCARD_CMDLETS.has(canonical) || FILE_SINK_CMDLETS.has(canonical);
}

function commandWritesOwnLog(args: Word[], context: AnalyzeContext): boolean {
    const valueOptions = new Set([
        "--export", "--log", "--log-dir", "--log-directory", "--log-file", "--out", "--outfile",
        "--output", "--output-file", "--report", "--report-file", "--results", "--save", "--save-as",
        "-log", "-logdir", "-logfile", "-o", "-out", "-outfile", "-output", "-outputfile",
        "-report", "-reportfile", "-results", "-save", "-saveas",
    ]);
    for (let i = 0; i < args.length; i += 1) {
        const value = args[i].value.trim();
        let target: string | undefined;
        const inline = /^(--[A-Za-z0-9_-]+)=(.+)$/.exec(value);
        if (inline) target = inline[2];
        else if (valueOptions.has(value.toLowerCase())) target = args[i + 1]?.value;
        if (target) {
            const resolved = resolveVariableValue(target, context.variables) ?? target;
            if (looksLikeFileOperand(resolved, context.cwd)) return true;
        }
    }
    return false;
}

export function stagePreservesOutput(ref: CommandRef, canonical: string, context: AnalyzeContext): boolean {
    if (canonical === "tee-object") {
        if (hasParameter(ref.args, ["variable"])) return true;
        const target = resolvedFileSinkTarget(ref.args, context);
        if (!target) return false;
        return !isNullSinkTarget(target, context.cwd) && !isNonRegularSinkTarget(target, context.cwd);
    }
    if (canonical === "cmd") {
        const script = switchArgument(ref.args, ["/c", "/k"]);
        if (script) {
            const { tokens } = tokenizePowerShell(script);
            for (const token of tokens) {
                if (token.kind !== "redirect" || !token.op.includes(">") || token.duplication) continue;
                const target = token.target?.trim();
                if (target && !isNullSinkTarget(target, context.cwd) && !isNonRegularSinkTarget(target, context.cwd)) {
                    return true;
                }
            }
        }
    }
    return commandWritesOwnLog(ref.args, context);
}
