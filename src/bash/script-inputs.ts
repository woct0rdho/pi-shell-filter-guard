import { SHELLS } from "../common/commands.ts";
import { hasShellSyntaxCheck, shellCommandArgument, shellScriptFile } from "../common/shell-options.ts";
import { sshCommandArgument } from "../common/remote.ts";
import { baseName } from "../common/text.ts";
import {
    backtickEnd,
    balancingDoubleParenEnd,
    balancingParenEnd,
    parameterExpansionEnd,
} from "./lex.ts";
import { splitStages, stageWords } from "./stages.ts";
import { isAssignment, tokenizeShell, type Stage, type Word } from "./tokenizer.ts";
import type { AnalyzeContext, CommandRef } from "./types.ts";

export type ScriptInputHooks = {
    extractRefs: (stage: Stage, context: AnalyzeContext) => CommandRef[];
    analyzeCommand: (script: string, context: AnalyzeContext) => void;
    analyzeBashFile: (file: string, label: string, context: AnalyzeContext) => void;
};

function shellReadsStdin(ref: CommandRef): boolean {
    if (shellCommandArgument(ref.args) !== undefined) return false;
    if (hasShellSyntaxCheck(ref.args)) return false;
    if (ref.args.some((arg) => arg.value === "-s" || /^-[A-Za-z]*s[A-Za-z]*$/.test(arg.value))) {
        return true;
    }
    return shellScriptFile(ref.args) === undefined;
}

function stageReadsScriptFromStdin(
    stage: Stage,
    context: AnalyzeContext,
    hooks: ScriptInputHooks,
): boolean {
    const refs = hooks.extractRefs(stage, context);
    return refs.some((ref) => SHELLS.has(ref.name) && shellReadsStdin(ref));
}

function wordsReadScriptFromStdin(words: Word[]): boolean {
    const first = words.find((word) => !isAssignment(word.value) && word.value !== "!");
    if (!first) return false;
    const index = words.indexOf(first);
    if (!SHELLS.has(baseName(first.value))) return false;
    const args = words.slice(index + 1);
    return (
        shellCommandArgument(args) === undefined &&
        !hasShellSyntaxCheck(args) &&
        shellScriptFile(args) === undefined
    );
}

function stageIsSshStdinScript(stage: Stage): boolean {
    const words = stageWords(stage);
    const first = words.find((word) => !isAssignment(word.value));
    if (!first || (baseName(first.value) !== "ssh" && baseName(first.value) !== "ssh.exe")) return false;
    const remote = sshCommandArgument(words.slice(1));
    if (remote === undefined) return true;
    const { tokens } = tokenizeShell(remote);
    return splitStages(remote, tokens).some((remoteStage) => wordsReadScriptFromStdin(stageWords(remoteStage)));
}

function stageIsDirectStdinForwarder(stage: Stage): boolean {
    const words = stageWords(stage);
    const first = words.find((word) => !isAssignment(word.value) && word.value !== "!");
    return first !== undefined && baseName(first.value) === "cat";
}

function stageHasScriptSource(
    stage: Stage,
    stages: Stage[],
    index: number,
    context: AnalyzeContext,
    hooks: ScriptInputHooks,
): boolean {
    if (stageReadsScriptFromStdin(stage, context, hooks) || stageIsSshStdinScript(stage)) return true;
    if (!stageIsDirectStdinForwarder(stage)) return false;
    return stages
        .slice(index + 1)
        .some((later) => later.pipedInput && stageReadsScriptFromStdin(later, context, hooks));
}

function analyzeHeredocExpansions(
    body: string,
    context: AnalyzeContext,
    hooks: ScriptInputHooks,
): void {
    let i = 0;
    while (i < body.length) {
        const ch = body[i];
        if (ch === "\\") {
            i += 2;
            continue;
        }
        if (ch === "`") {
            const end = backtickEnd(body, i + 1);
            hooks.analyzeCommand(body.slice(i + 1, Math.max(i + 1, end - 1)), {
                ...context,
                depth: context.depth + 1,
                source: "heredoc expansion",
            });
            i = end;
            continue;
        }
        if (ch === "$" && body[i + 1] === "(") {
            if (body[i + 2] === "(") {
                const end = balancingDoubleParenEnd(body, i + 1);
                analyzeHeredocExpansions(body.slice(i + 2, Math.max(i + 2, end - 1)), context, hooks);
                i = end;
                continue;
            }
            const end = balancingParenEnd(body, i + 1);
            hooks.analyzeCommand(body.slice(i + 2, Math.max(i + 2, end - 1)), {
                ...context,
                depth: context.depth + 1,
                source: "heredoc expansion",
            });
            i = end;
            continue;
        }
        if (ch === "$" && body[i + 1] === "{") {
            const end = parameterExpansionEnd(body, i + 2);
            analyzeHeredocExpansions(body.slice(i + 2, Math.max(i + 2, end - 1)), context, hooks);
            i = end;
            continue;
        }
        i += 1;
    }
}

export function analyzeScriptInputs(
    stages: Stage[],
    context: AnalyzeContext,
    hooks: ScriptInputHooks,
): void {
    for (let index = 0; index < stages.length; index += 1) {
        const stage = stages[index];
        const scriptSource = stageHasScriptSource(stage, stages, index, context, hooks);
        for (const token of stage.tokens) {
            if (token.kind !== "redirect") continue;
            if (!token.heredoc && token.op !== "<<<") {
                if (scriptSource && (token.op === "<" || token.op === "<>") && token.target) {
                    hooks.analyzeBashFile(token.target, "stdin script", context);
                }
                continue;
            }

            const label = context.source
                ? `${context.source} > ${token.op}${token.target ?? ""}`
                : `${token.op}${token.target ?? ""}`;
            if (token.op === "<<<") {
                if (scriptSource && token.target) {
                    hooks.analyzeCommand(token.target, {
                        ...context,
                        depth: context.depth + 1,
                        source: label,
                    });
                }
                continue;
            }

            const body = token.heredocBody ?? "";
            if (!body) continue;
            if (scriptSource) {
                hooks.analyzeCommand(body, {
                    ...context,
                    depth: context.depth + 1,
                    source: label,
                });
            } else if (!token.heredocQuoted) {
                analyzeHeredocExpansions(body, { ...context, source: label }, hooks);
            }
        }
    }
}
