import {
    MAX_NESTING_DEPTH,
    isCommonQuickCommand,
    isCommonShapingCommand,
    SHELLS,
} from "../common/commands.ts";
import {
    resolveShellFilterGuardConfig,
    type ResolvedShellFilterGuardConfig,
    type ShellFilterGuardConfig,
} from "../common/config.ts";
import {
    addFinding,
    formatGuardReason,
    makeSnippet,
    timeoutBlocks,
    type ShellGuardDecision,
} from "../common/findings.ts";
import { sshCommandArgument } from "../common/remote.ts";
import { readLocalScript } from "../common/script-file.ts";
import { hasShellSyntaxCheck, shellCommandArgument, shellScriptFile } from "../common/shell-options.ts";
import { isQuietSideEffectCommand } from "../common/side-effects.ts";
import { baseName } from "../common/text.ts";
import { evaluatePowerShellCommand } from "../powershell/guard.ts";
import {
    isAssignment,
    tokenizeShell,
    type Stage,
    type Word,
} from "./tokenizer.ts";
import {
    backtickEnd,
    balancingDoubleParenEnd,
    balancingParenEnd,
    parameterExpansionEnd,
} from "./lex.ts";
import { classifyCommand } from "./commands.ts";
import { COMMAND_QUERY_TOOLS, SHELL_KEYWORDS } from "./constants.ts";
import { splitStages, stageWords } from "./stages.ts";
import { headTailReadsFile } from "./files.ts";
import { classifyRedirect, inputConsumesUpstream } from "./redirects.ts";
import { unwrapCommandWords, type BashWrapperHooks } from "./wrappers.ts";
import { resolveBashWord, stageVariableRisk, updateAssignmentVariables } from "./variables.ts";
import type {
    AnalyzeContext,
    BashGuardFinding,
    CommandRef,
    PipelineRisk,
} from "./types.ts";

export type { BashGuardFinding } from "./types.ts";
export type BashGuardDecision = ShellGuardDecision;

function commandSource(context: AnalyzeContext): string | undefined {
    return context.source || undefined;
}

function isQuickProducerRef(ref: CommandRef): boolean {
    if (ref.quick !== undefined) return ref.quick;
    return isCommonQuickCommand(ref.name, ref.args);
}

function shellScriptFromInput(stage: Stage, context: AnalyzeContext): string | undefined {
    for (const token of stage.tokens) {
        if (token.kind !== "redirect" || (token.op !== "<" && token.op !== "<>") || !token.target) continue;
        const file = resolveBashWord(token.target, context.variables);
        const content = readLocalScript(file, context.cwd);
        if (content !== undefined) return content;
    }
    return undefined;
}

function producerInfo(stage: Stage, context: AnalyzeContext, riskDepth = 0): { quick: boolean; name?: string } {
    const refs = extractCommandRefs(stage, false, context, 0);
    const ref = refs[0];
    if (ref) {
        const functionRisk = context.functions.get(ref.name);
        if (functionRisk !== undefined) return { quick: !functionRisk, name: ref.name };
        if (ref.name.startsWith("[[") || ref.name.startsWith("((")) {
            return { quick: true, name: ref.name };
        }
        if (SHELLS.has(ref.name)) {
            const script = shellScriptFromInput(stage, context);
            if (script !== undefined) return { quick: !commandRisk(script, context, riskDepth + 1), name: ref.name };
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
    const name = first ? baseName(first.value) : undefined;
    if (!name) return { quick: true, name: undefined };
    const args = words.slice(first ? words.indexOf(first) + 1 : 0);
    if (isCommonQuickCommand(name, args) || COMMAND_QUERY_TOOLS.has(name)) {
        return { quick: true, name };
    }
    return { quick: false };
}

function isShapingStage(stage: Stage, context: AnalyzeContext): boolean {
    const ref = extractCommandRefs(stage, stage.pipedInput, context, 0)[0];
    return ref !== undefined && (isQuickProducerRef(ref) || isCommonShapingCommand(ref.name));
}

function shellReadsStdin(ref: CommandRef): boolean {
    if (shellCommandArgument(ref.args) !== undefined) return false;
    if (hasShellSyntaxCheck(ref.args)) return false;
    if (ref.args.some((arg) => arg.value === "-s" || /^-[A-Za-z]*s[A-Za-z]*$/.test(arg.value))) {
        return true;
    }
    return shellScriptFile(ref.args) === undefined;
}

function stageReadsScriptFromStdin(stage: Stage, context: AnalyzeContext): boolean {
    const refs = extractCommandRefs(stage, false, context, 0);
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

function stageHasScriptSource(stage: Stage, stages: Stage[], index: number, context: AnalyzeContext): boolean {
    if (stageReadsScriptFromStdin(stage, context) || stageIsSshStdinScript(stage)) return true;
    if (!stageIsDirectStdinForwarder(stage)) return false;
    return stages.slice(index + 1).some((later) => later.pipedInput && stageReadsScriptFromStdin(later, context));
}

function analyzeHeredocExpansions(body: string, context: AnalyzeContext): void {
    let i = 0;
    while (i < body.length) {
        const ch = body[i];
        if (ch === "\\") {
            i += 2;
            continue;
        }
        if (ch === "`") {
            const end = backtickEnd(body, i + 1);
            analyzeCommand(body.slice(i + 1, Math.max(i + 1, end - 1)), {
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
                analyzeHeredocExpansions(body.slice(i + 2, Math.max(i + 2, end - 1)), context);
                i = end;
                continue;
            }
            const end = balancingParenEnd(body, i + 1);
            analyzeCommand(body.slice(i + 2, Math.max(i + 2, end - 1)), {
                ...context,
                depth: context.depth + 1,
                source: "heredoc expansion",
            });
            i = end;
            continue;
        }
        if (ch === "$" && body[i + 1] === "{") {
            const end = parameterExpansionEnd(body, i + 2);
            analyzeHeredocExpansions(body.slice(i + 2, Math.max(i + 2, end - 1)), context);
            i = end;
            continue;
        }
        i += 1;
    }
}

function analyzeScriptInputs(stages: Stage[], context: AnalyzeContext): void {
    for (let index = 0; index < stages.length; index += 1) {
        const stage = stages[index];
        const scriptSource = stageHasScriptSource(stage, stages, index, context);
        for (const token of stage.tokens) {
            if (token.kind !== "redirect") continue;
            if (!token.heredoc && token.op !== "<<<") {
                if (scriptSource && (token.op === "<" || token.op === "<>") && token.target) {
                    analyzeBashFile(token.target, "stdin script", context);
                }
                continue;
            }

            const label = context.source
                ? `${context.source} > ${token.op}${token.target ?? ""}`
                : `${token.op}${token.target ?? ""}`;
            if (token.op === "<<<") {
                if (scriptSource && token.target) {
                    analyzeCommand(token.target, {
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
                analyzeCommand(body, {
                    ...context,
                    depth: context.depth + 1,
                    source: label,
                });
            } else if (!token.heredocQuoted) {
                analyzeHeredocExpansions(body, { ...context, source: label });
            }
        }
    }
}

type CompoundFrame = {
    close: "done" | "fi" | "}" | ")";
    risky: boolean;
    functionName?: string;
};

function functionNameFromStage(stage: Stage): string | undefined {
    const words = stageWords(stage);
    if (words[0]?.value === "function" && words[1]) return words[1].value;
    if (
        words[0] &&
        stage.tokens[1]?.kind === "op" &&
        stage.tokens[1].value === "(" &&
        stage.tokens[2]?.kind === "op" &&
        stage.tokens[2].value === ")"
    ) {
        return words[0].value;
    }
    return undefined;
}

function stageAfterBrace(stage: Stage): Stage | undefined {
    const index = stage.tokens.findIndex((token) => token.kind === "op" && token.value === "{");
    if (index < 0 || index + 1 >= stage.tokens.length) return undefined;
    return { ...stage, tokens: stage.tokens.slice(index + 1) };
}

function firstStageWord(stage: Stage): string | undefined {
    return stageWords(stage).find((word) => word.value !== "!")?.value;
}

function compoundOpener(stage: Stage): CompoundFrame["close"] | undefined {
    if (stage.tokens.some((token) => token.kind === "op" && token.value === "{")) return "}";
    const firstToken = stage.tokens[0];
    if (firstToken?.kind === "op" && firstToken.value === "(") return ")";
    const words = stageWords(stage);
    let i = 0;
    while (i < words.length && ["do", "then", "else", "elif", "!"].includes(words[i].value)) i += 1;
    const first = words[i]?.value;
    if (first === "if") return "fi";
    if (["for", "select", "until", "while"].includes(first ?? "")) return "done";
    return undefined;
}

function compoundCloser(stage: Stage): CompoundFrame["close"] | undefined {
    const first = firstStageWord(stage);
    if (first === "done" || first === "fi") return first;
    const last = stage.tokens[stage.tokens.length - 1];
    if (last?.kind === "op" && (last.value === "}" || last.value === ")")) return last.value;
    return undefined;
}

function commandRisk(script: string, context: AnalyzeContext, depth = 0): boolean {
    if (!script.trim()) return false;
    if (depth > MAX_NESTING_DEPTH) return true;
    const { tokens } = tokenizeShell(script);
    const stages = splitStages(script, tokens);
    return stages.some((stage) => {
        const info = producerInfo(stage, context, depth + 1);
        const shaping = isShapingStage(stage, context);
        return !info.quick && (!shaping || !context.config.allowReadOnlyProducers);
    });
}

function analyzeCommand(command: string, context: AnalyzeContext): void {
    if (context.depth > MAX_NESTING_DEPTH) return;
    const { tokens, substitutions } = tokenizeShell(command);
    const stages = splitStages(command, tokens);

    const variables = new Map(context.variables);
    const functions = new Map(context.functions);
    const localContext: AnalyzeContext = { ...context, variables, functions };
    let risk: PipelineRisk = { risky: false };
    const compoundStack: CompoundFrame[] = [];
    for (const stage of stages) {
        const opener = compoundOpener(stage);
        const closer = compoundCloser(stage);
        const functionName = opener === "}" ? functionNameFromStage(stage) : undefined;
        if (opener) compoundStack.push({ close: opener, risky: false, functionName });

        if (!stage.pipedInput) risk = { risky: false };
        if (stageVariableRisk(stage, variables)) {
            risk = { risky: true, name: "$variable" };
        }
        const info = context.config.allowReadOnlyProducers
            ? producerInfo(stage, localContext)
            : { quick: false, name: undefined };
        const inputRisky = risk.risky;
        analyzeStage(stage, command, localContext, risk);

        const frame = compoundStack[compoundStack.length - 1];
        const shaping = isShapingStage(stage, context);
        const stageRisky = !info.quick && (!shaping || !context.config.allowReadOnlyProducers);
        const groupOpener = opener === "}" || opener === ")";
        const functionBody = functionName ? stageAfterBrace(stage) : undefined;
        const functionBodyInfo = functionBody ? producerInfo(functionBody, localContext) : undefined;
        const functionBodyRisky =
            functionBody && functionBodyInfo
                ? !functionBodyInfo.quick &&
                  (!isShapingStage(functionBody, localContext) || !context.config.allowReadOnlyProducers)
                : false;
        // The producer that opens a compound/function can share a stage with
        // its pipeline (`{ python ... | tail; }`, `if python ... | tail`).
        // Carry that opener-stage risk into the next piped stage. For a
        // function definition use the body producer, not the function name,
        // so `f() { ls | head; }` stays quick.
        if (opener && (functionName ? functionBodyRisky : stageRisky)) {
            risk = { risky: true, name: functionName ?? info.name ?? risk.name };
        }
        if (frame && (groupOpener || (!opener && !closer)) && (stageRisky || risk.risky || functionBodyRisky)) {
            if (!functionName || functionBodyRisky) frame.risky = true;
        }

        if (closer) {
            const closed = compoundStack.pop();
            if (closed) {
                if (closed.risky) {
                    const parent = compoundStack[compoundStack.length - 1];
                    if (parent) parent.risky = true;
                }
                if (closed.functionName) functions.set(closed.functionName, closed.risky);
                risk = { risky: closed.risky, name: closed.risky ? "compound command" : risk.name };
            }
        } else if (!opener) {
            if (stageRisky) {
                risk = { risky: true, name: info.name ?? risk.name };
            }
        }
        updateAssignmentVariables(
            stage,
            variables,
            (script) => commandRisk(script, localContext),
            inputRisky,
        );
    }

    analyzeScriptInputs(stages, localContext);

    for (const substitution of substitutions) {
        if (!substitution.trim()) continue;
        analyzeCommand(substitution, {
            ...localContext,
            depth: context.depth + 1,
            source: "command substitution",
        });
    }
}

function analyzeStage(
    stage: Stage,
    command: string,
    context: AnalyzeContext,
    risk: PipelineRisk,
): void {
    const snippet = makeSnippet(stage.snippet || command.slice(stage.start, stage.end));
    const inputPiped = context.stdinPiped || stage.pipedInput;
    const inputRedirected = inputConsumesUpstream(stage);
    const primaryRefs = extractCommandRefs(stage, inputPiped, context, 0);
    const stageQuick =
        primaryRefs.some((ref) => isQuickProducerRef(ref)) || producerInfo(stage, context).quick;
    const stageQuiet = primaryRefs.some((ref) => isQuietSideEffectCommand(ref.name));
    const safeUpstream = stage.pipedInput && !risk.risky;
    const producerName = risk.risky ? risk.name : undefined;

    for (const ref of primaryRefs) {
        const resolved = resolveBashWord(ref.name, context.variables);
        if (resolved.endsWith(".sh")) analyzeBashFile(resolved, "script", context);
    }

    // Output redirects. Ignore pure fd duplication (`2>&1`, `1>&2`) and
    // regular-file targets, but report discard sinks such as `/dev/null` and
    // closed output fds.
    for (const token of stage.tokens) {
        if (token.kind !== "redirect") continue;
        const redirectFinding = classifyRedirect(token, context, stageQuick, stageQuiet);
        if (redirectFinding) addFinding(context.findings, { ...redirectFinding, snippet, source: commandSource(context) });
    }

    for (const ref of primaryRefs) {
        for (const finding of classifyCommand(ref, inputPiped, inputRedirected, snippet, context.config)) {
            // Standalone `head FILE` / `tail FILE` is a read-only inspection.
            // A truncator downstream of a pipeline is handled by the producer
            // check above.
            if (finding.kind === "truncator" && !stage.pipedInput && headTailReadsFile(ref, stage, context)) {
                continue;
            }
            // A filter/truncator after a cheap read-only producer is a query,
            // not a lost long-running log. Pagers are still rejected because
            // they do not return output to Pi at all.
            if (safeUpstream && (finding.kind === "filter" || finding.kind === "truncator")) {
                continue;
            }
            addFinding(context.findings, {
                ...finding,
                source: commandSource(context),
                ...(producerName ? { producer: producerName } : {}),
            });
        }
    }
}

function wrapperHooks(): BashWrapperHooks {
    return {
        analyzeBash: (script, label, nestedContext, stdinPiped) =>
            analyzeNestedBash(script, label, nestedContext, stdinPiped),
        analyzePowerShell: (script, label, nestedContext) =>
            analyzePowerShellPayload(script, label, nestedContext),
        analyzePowerShellFile: (file, label, nestedContext) =>
            analyzePowerShellFile(file, label, nestedContext),
        analyzeBashFile: (file, label, nestedContext) =>
            analyzeBashFile(file, label, nestedContext),
        riskBash: (script, nestedContext) => commandRisk(script, nestedContext),
    };
}

function extractCommandRefs(
    stage: Stage,
    stdinPiped: boolean,
    context: AnalyzeContext,
    recursion: number,
): CommandRef[] {
    if (recursion > MAX_NESTING_DEPTH) return [];
    const words = stageWords(stage);
    return unwrapCommandWords(words, stdinPiped, context, recursion, wrapperHooks());
}

function analyzePowerShellPayload(script: string, label: string, context: AnalyzeContext): void {
    const decision = evaluatePowerShellCommand(
        script,
        undefined,
        context.config,
        context.cwd,
        context.source ? `${context.source} > ${label}` : label,
        context.depth + 1,
    );
    for (const finding of decision.findings) {
        addFinding(context.findings, {
            ...finding,
            source: finding.source || (context.source ? `${context.source} > ${label}` : label),
        });
    }
}

function analyzePowerShellFile(file: string | undefined, label: string, context: AnalyzeContext): void {
    const content = readLocalScript(file, context.cwd);
    if (content) analyzePowerShellPayload(content, label, context);
}

function analyzeBashFile(file: string | undefined, label: string, context: AnalyzeContext): void {
    const content = readLocalScript(file, context.cwd);
    if (!content) return;
    analyzeCommand(content, {
        ...context,
        depth: context.depth + 1,
        stdinPiped: false,
        source: context.source ? `${context.source} > ${label}` : label,
    });
}

function analyzeNestedBash(
    script: string,
    label: string,
    context: AnalyzeContext,
    stdinPiped: boolean,
): void {
    if (!script.trim()) return;
    analyzeCommand(script, {
        ...context,
        depth: context.depth + 1,
        stdinPiped,
        source: context.source ? `${context.source} > ${label}` : label,
    });
}

export function evaluateBashCommand(
    command: unknown,
    timeout: unknown,
    config: ShellFilterGuardConfig | ResolvedShellFilterGuardConfig = {},
    cwd: string = process.cwd(),
    source = "",
    depth = 0,
): BashGuardDecision {
    const resolved = resolveShellFilterGuardConfig(config, baseName);

    if (!resolved.enabled) return { blocked: false, findings: [] };
    if (typeof command !== "string" || !command.trim()) return { blocked: false, findings: [] };

    const gate = timeoutBlocks(timeout, resolved.timeoutThresholdSeconds);
    if (!gate.applies) return { blocked: false, findings: [] };

    const findings: BashGuardFinding[] = [];
    analyzeCommand(command, {
        config: resolved,
        findings,
        depth,
        stdinPiped: false,
        source,
        cwd,
        variables: new Map(),
        functions: new Map(),
    });

    if (findings.length === 0) return { blocked: false, findings: [] };
    return {
        blocked: true,
        findings,
        reason: formatGuardReason(findings, {
            threshold: resolved.timeoutThresholdSeconds,
            toolName: "bash",
            redirectAdvice: "Prefer `| tee <file>` when you also want the output in Pi.",
        }),
    };
}
