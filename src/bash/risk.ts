import {
    MAX_NESTING_DEPTH,
    SHELLS,
    isCommonQuickCommand,
    isCommonShapingCommand,
} from "../common/commands.ts";
import { isRiskyProducer } from "../common/pipeline.ts";
import { readLocalScript } from "../common/script-file.ts";
import { isQuietSideEffectCommand } from "../common/side-effects.ts";
import { baseName } from "../common/text.ts";
import { COMMAND_QUERY_TOOLS, SHELL_KEYWORDS } from "./constants.ts";
import { splitStages, stageWords } from "./stages.ts";
import { functionBlocks } from "./functions.ts";
import { isAssignment, tokenizeShell } from "./tokenizer.ts";
import { unwrapCommandWords, type BashWrapperHooks } from "./wrappers.ts";
import { resolveBashWord } from "./variables.ts";
import type { ProducerInfo } from "../common/pipeline.ts";
import type { AnalyzeContext, CommandRef } from "./types.ts";
import type { Stage as TokenStage } from "./token-types.ts";

export function isQuickProducerRef(ref: CommandRef): boolean {
    if (ref.quick !== undefined) return ref.quick;
    return isCommonQuickCommand(ref.name, ref.args);
}

function shellScriptFromInput(stage: TokenStage, context: AnalyzeContext): string | undefined {
    if (context.remote) return undefined;
    for (const token of stage.tokens) {
        if (token.kind !== "redirect" || (token.op !== "<" && token.op !== "<>") || !token.target) continue;
        const file = resolveBashWord(token.target, context.variables);
        const content = readLocalScript(file, context.cwd);
        if (content !== undefined) return content;
    }
    return undefined;
}

export function producerInfo(stage: TokenStage, context: AnalyzeContext, hooks: BashWrapperHooks, riskDepth = 0): ProducerInfo {
    const refs = extractCommandRefs(stage, false, context, 0, hooks);
    const ref = refs[0];
    if (ref) {
        if (ref.name.startsWith("$(")) return { quick: true, name: undefined };
        const functionRisk = context.functions.get(ref.name);
        if (functionRisk !== undefined) return { quick: !functionRisk, name: ref.name };
        if (ref.name.startsWith("[[") || ref.name.startsWith("((")) {
            return { quick: true, name: ref.name };
        }
        if (isQuietSideEffectCommand(ref.name)) {
            return { quick: true, name: ref.name };
        }
        if (SHELLS.has(ref.name)) {
            const script = shellScriptFromInput(stage, context);
            if (script !== undefined) return { quick: !commandRisk(script, context, hooks, riskDepth + 1), name: ref.name };
        }
        return { quick: isQuickProducerRef(ref), name: ref.name };
    }

    // Some query tools deliberately return no CommandRef (for example
    // `command -v` and `type`). Fall back to the raw first word after any
    // leading shell keywords (`do`, `then`, `else`, ...).
    const words = stageWords(stage);
    const first = words.find(
        (word) =>
            word.value !== "!" &&
            !isAssignment(word.value) &&
            !SHELL_KEYWORDS.has(word.value),
    );
    const firstIndex = first ? words.indexOf(first) : -1;
    if (first?.value.startsWith("$(")) return { quick: true, name: undefined };
    const name = first ? baseName(first.value) : undefined;
    if (!name) return { quick: true, name: undefined };
    const args = words.slice(firstIndex + 1);
    if (
        isCommonQuickCommand(name, args) ||
        COMMAND_QUERY_TOOLS.has(name) ||
        isQuietSideEffectCommand(name) ||
        (name === "command" && (args[0]?.value === "-v" || args[0]?.value === "-V"))
    ) {
        return { quick: true, name };
    }
    return { quick: false };
}

export function isShapingStage(stage: TokenStage, context: AnalyzeContext, hooks: BashWrapperHooks): boolean {
    const ref = extractCommandRefs(stage, stage.pipedInput, context, 0, hooks)[0];
    return ref !== undefined && (isQuickProducerRef(ref) || isCommonShapingCommand(ref.name));
}

export function commandRisk(script: string, context: AnalyzeContext, hooks: BashWrapperHooks, depth = 0): boolean {
    if (!script.trim()) return false;
    if (depth > MAX_NESTING_DEPTH) return true;
    const { tokens, substitutions } = tokenizeShell(script);
    const stages = splitStages(script, tokens);
    const localContext: AnalyzeContext = { ...context, functions: new Map(context.functions) };
    const suppressed = new Set<number>();
    for (const block of functionBlocks(stages)) {
        const bodyRisk = commandRisk(
            block.body,
            { ...localContext, functions: new Map(localContext.functions) },
            hooks,
            depth + 1,
        );
        localContext.functions.set(block.name, bodyRisk);
        for (let index = block.start; index <= block.end; index += 1) suppressed.add(index);
    }

    for (const [index, stage] of stages.entries()) {
        if (suppressed.has(index)) continue;
        const info = producerInfo(stage, localContext, hooks, depth + 1);
        const shaping = isShapingStage(stage, localContext, hooks);
        if (isRiskyProducer(info, shaping, localContext.config.allowReadOnlyProducers)) return true;
    }
    return substitutions.some((substitution) => commandRisk(substitution, localContext, hooks, depth + 1));
}

export function extractCommandRefs(
    stage: TokenStage,
    stdinPiped: boolean,
    context: AnalyzeContext,
    recursion: number,
    hooks: BashWrapperHooks,
): CommandRef[] {
    if (recursion > MAX_NESTING_DEPTH) return [];
    const words = stageWords(stage);
    return unwrapCommandWords(words, stdinPiped, context, recursion, hooks);
}
