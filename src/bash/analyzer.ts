import { MAX_NESTING_DEPTH } from "../common/commands.ts";
import { isRiskyProducer } from "../common/pipeline.ts";
import {
    commandRisk,
    extractCommandRefs,
    isQuickProducerRef,
    isShapingStage,
    producerInfo,
} from "./risk.ts";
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
import { readLocalScript } from "../common/script-file.ts";
import { isQuietSideEffectCommand } from "../common/side-effects.ts";
import { baseName } from "../common/text.ts";
import { evaluatePowerShellCommand } from "../powershell/guard.ts";
import { tokenizeShell, type Stage } from "./tokenizer.ts";
import { functionBlocks, isFunctionCalled } from "./functions.ts";
import { classifyCommand } from "./commands.ts";
import {
    compoundCloser,
    compoundOpener,
    functionNameFromStage,
    stageAfterBrace,
    type CompoundFrame,
} from "./compounds.ts";
import { powershellFileRisk, powershellRiskContext, scriptHasRiskyProducer } from "../powershell/risk.ts";
import { splitStages, stageWords } from "./stages.ts";
import { analyzeScriptInputs } from "./script-inputs.ts";
import { headTailReadsFile } from "./files.ts";
import { classifyRedirect, inputConsumesUpstream } from "./redirects.ts";
import type { BashWrapperHooks } from "./wrappers.ts";
import { resolveBashWord, stageVariableRisk, updateAssignmentVariables } from "./variables.ts";
import type { AnalyzeContext, BashGuardFinding, PipelineRisk } from "./types.ts";

export type { BashGuardFinding } from "./types.ts";
export type BashGuardDecision = ShellGuardDecision;

function commandSource(context: AnalyzeContext): string | undefined {
    return context.source || undefined;
}

function analyzeCommand(command: string, context: AnalyzeContext): void {
    if (context.depth > MAX_NESTING_DEPTH) return;
    const hooks = analysisHooks();
    const { tokens, substitutions } = tokenizeShell(command);
    const stages = splitStages(command, tokens);
    const blocks = functionBlocks(stages);
    const suppressedStages = new Set<number>();
    for (const block of blocks) {
        if (isFunctionCalled(block.name, stages, blocks)) continue;
        for (let index = block.start; index <= block.end; index += 1) suppressedStages.add(index);
    }

    const variables = new Map(context.variables);
    const functions = new Map(context.functions);
    const localContext: AnalyzeContext = { ...context, variables, functions };
    let risk: PipelineRisk = { risky: false };
    const compoundStack: CompoundFrame[] = [];
    for (const [stageIndex, stage] of stages.entries()) {
        if (suppressedStages.has(stageIndex)) continue;
        const opener = compoundOpener(stage);
        const closer = compoundCloser(stage);
        const functionName = opener === "}" ? functionNameFromStage(stage) : undefined;
        if (opener) compoundStack.push({ close: opener, risky: false, functionName });

        if (!stage.pipedInput) risk = { risky: false };
        if (stageVariableRisk(stage, variables)) {
            risk = { risky: true, name: "$variable" };
        }
        const info = context.config.allowReadOnlyProducers
            ? producerInfo(stage, localContext, hooks)
            : { quick: false, name: undefined };
        const inputRisky = risk.risky;
        analyzeStage(stage, command, localContext, risk, hooks);

        const frame = compoundStack[compoundStack.length - 1];
        const shaping = isShapingStage(stage, context, hooks);
        const stageRisky = isRiskyProducer(info, shaping, context.config.allowReadOnlyProducers);
        const groupOpener = opener === "}" || opener === ")";
        const functionBody = functionName ? stageAfterBrace(stage) : undefined;
        const functionBodyInfo = functionBody ? producerInfo(functionBody, localContext, hooks) : undefined;
        const functionBodyRisky =
            functionBody && functionBodyInfo
                ? isRiskyProducer(
                      functionBodyInfo,
                      isShapingStage(functionBody, localContext, hooks),
                      context.config.allowReadOnlyProducers,
                  )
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
            (script) => commandRisk(script, localContext, riskHooks()),
            inputRisky,
        );
    }

    analyzeScriptInputs(stages, localContext, {
        extractRefs: (stage, context) => extractCommandRefs(stage, false, context, 0, hooks),
        analyzeCommand,
        analyzeBashFile,
    });

    for (const substitution of substitutions) {
        if (!substitution.trim()) continue;
        analyzeCommand(substitution, {
            ...localContext,
            depth: context.depth + 1,
            source: "command substitution",
        });
    }
}

function isAvailabilityQuery(stage: Stage): boolean {
    const words = stageWords(stage);
    const first = words[0]?.value;
    if (first === "type" || first === "which") return true;
    return first === "command" && (words[1]?.value === "-v" || words[1]?.value === "-V");
}

function analyzeStage(
    stage: Stage,
    command: string,
    context: AnalyzeContext,
    risk: PipelineRisk,
    hooks: BashWrapperHooks,
): void {
    const snippet = makeSnippet(stage.snippet || command.slice(stage.start, stage.end));
    const inputPiped = context.stdinPiped || stage.pipedInput;
    const inputRedirected = inputConsumesUpstream(stage);
    const primaryRefs = extractCommandRefs(stage, inputPiped, context, 0, hooks);
    const stageQuick =
        primaryRefs.some((ref) => isQuickProducerRef(ref)) || producerInfo(stage, context, hooks).quick;
    const stageQuiet =
        primaryRefs.some((ref) => isQuietSideEffectCommand(ref.name)) || isAvailabilityQuery(stage);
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

function riskHooks(): BashWrapperHooks {
    const hooks: BashWrapperHooks = {
        analyzeBash: () => {},
        analyzePowerShell: () => {},
        analyzePowerShellFile: () => {},
        analyzeBashFile: () => {},
        riskBash: (script, nestedContext) => commandRisk(script, nestedContext, hooks),
        riskPowerShell: (script, nestedContext) =>
            scriptHasRiskyProducer(script, powershellRiskContext(nestedContext), 0),
        riskPowerShellFile: (file, nestedContext) => powershellFileRisk(file, nestedContext),
    };
    return hooks;
}

function analysisHooks(): BashWrapperHooks {
    const hooks = riskHooks();
    hooks.analyzeBash = (script, label, nestedContext, stdinPiped, remote) =>
        analyzeNestedBash(script, label, nestedContext, stdinPiped, remote);
    hooks.analyzePowerShell = (script, label, nestedContext) =>
        analyzePowerShellPayload(script, label, nestedContext);
    hooks.analyzePowerShellFile = (file, label, nestedContext) =>
        analyzePowerShellFile(file, label, nestedContext);
    hooks.analyzeBashFile = (file, label, nestedContext) =>
        analyzeBashFile(file, label, nestedContext);
    return hooks;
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
    if (context.remote) return;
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
    remote = false,
): void {
    if (!script.trim()) return;
    analyzeCommand(script, {
        ...context,
        depth: context.depth + 1,
        stdinPiped,
        remote: context.remote || remote,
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
    remote = false,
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
        remote,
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
