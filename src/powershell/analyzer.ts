import { MAX_NESTING_DEPTH } from "../common/commands.ts";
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
} from "../common/findings.ts";
import { hereStringBody } from "./lex.ts";
import {
    INPUT_OBJECT_CMDLETS,
    canonicalCmdlet,
    commandArgument,
    extractCommandRef,
    hasParameter,
    isQuietSideEffectRef,
    makeSource,
    normalizeCommandName,
    parameterValue,
} from "./policy.ts";
import { applyStageVariableSources, collectVariableSources } from "./variables.ts";
import { getContentFileOperand } from "./files.ts";
import { classifyCommand, classifyRedirect } from "./classify.ts";
import {
    stageInfo,
    stageIsShaping,
    scriptHasRiskyProducer,
    subcommandFunctionDefinition,
    subcommandInheritsRisk,
    subcommandIsFunctionBody,
    type PipelineRisk,
} from "./risk.ts";
import {
    analyzeBashPayload,
    analyzePowerShellFile,
    analyzeScriptArgument,
    analyzeScriptWrapper,
    resolveScriptValue,
    scriptBlockCreateArgument,
} from "./script.ts";
import { literalStringValue } from "./script-values.ts";
import { startProcessScriptArgument } from "./start-process.ts";
import {
    errorActionPreferenceDiscard,
    nullAssignmentIsValue,
    nullAssignmentRhs,
    voidDiscardArgument,
} from "./discards.ts";
import { stagePreservesOutput } from "./producers.ts";
import { hashtableExpressionScripts } from "./expressions.ts";
import { functionDefinition } from "./statements.ts";
import {
    splitStages,
    stageWords,
    tokenizePowerShell,
    type Stage,
} from "./tokenizer.ts";
import { isRiskyProducer, type ProducerInfo } from "../common/pipeline.ts";
import type {
    AnalyzeContext,
    CommandRef,
    PowerShellGuardDecision,
    PowerShellGuardFinding,
} from "./types.ts";

const CALCULATED_PROPERTY_CMDLETS = new Set([
    "format-custom",
    "format-list",
    "format-table",
    "format-wide",
    "group-object",
    "measure-object",
    "select-object",
    "sort-object",
]);

function analyzeCalculatedProperties(ref: CommandRef, context: AnalyzeContext): void {
    const canonical = canonicalCmdlet(ref.name);
    if (!CALCULATED_PROPERTY_CMDLETS.has(canonical)) return;
    for (const arg of ref.args) {
        for (const script of hashtableExpressionScripts(arg.value)) {
            analyzeCommand(script, {
                ...context,
                depth: context.depth + 1,
                source: makeSource(context.source, "calculated property"),
            });
        }
    }
}

function analyzeStage(
    stage: Stage,
    command: string,
    context: AnalyzeContext,
    risk: PipelineRisk,
    upstreamInfo?: ProducerInfo,
): void {
    const snippet = makeSnippet(stage.snippet || command.slice(stage.tokens[0]?.start ?? 0));
    const words = stageWords(stage);
    if (context.config.blockDiscards) {
        const preference = errorActionPreferenceDiscard(words);
        if (preference) {
            addFinding(context.findings, {
                kind: "stderr-redirect",
                pattern: `$ErrorActionPreference = ${preference}`,
                snippet,
                source: context.source || undefined,
            });
        }
    }
    const ref = extractCommandRef(stage);
    const canonical = ref ? canonicalCmdlet(ref.name) : undefined;
    const info = stageInfo(stage, context);
    const stageQuick = info.quick;
    const stageQuiet = info.quiet ?? false;
    const stageSideEffectQuiet = ref ? isQuietSideEffectRef(ref) : false;
    const stagePreserves = ref && canonical ? stagePreservesOutput(ref, canonical, context) : false;
    const safeUpstream = stage.pipedInput && !risk.risky;
    const preservedUpstream = stage.pipedInput && !!risk.preserved;
    const upstreamQuiet = !!upstreamInfo?.quiet;
    const producerName = risk.risky ? risk.name : undefined;

    if (context.config.blockDiscards) {
        for (let i = 0; i < words.length; i += 1) {
            const word = words[i];
            if (word.quoted) continue;

            // `$null = command` (with or without spaces around `=`). Assigning
            // a value expression or a quiet side-effect command to $null is a
            // routine return-value suppression, not a lost log.
            const rhs = nullAssignmentRhs(word, words, i);
            if (rhs !== undefined) {
                const voidArgument = voidDiscardArgument(rhs);
                if (
                    voidArgument &&
                    context.config.blockDiscards &&
                    !stageSideEffectQuiet &&
                    !context.benchmarking &&
                    scriptHasRiskyProducer(voidArgument, context, 0)
                ) {
                    addFinding(context.findings, {
                        kind: "discard",
                        pattern: "$null = [void]",
                        snippet,
                        source: context.source || undefined,
                    });
                    break;
                }
                if (stageSideEffectQuiet || context.benchmarking || nullAssignmentIsValue(rhs, context)) continue;
                addFinding(context.findings, {
                    kind: "discard",
                    pattern: "$null =",
                    snippet,
                    source: context.source || undefined,
                });
                break;
            }
        }
    }

    for (const token of stage.tokens) {
        if (token.kind !== "redirect") continue;
        const redirect = classifyRedirect(token, context, stageQuick, stageSideEffectQuiet, stagePreserves);
        if (redirect) {
            addFinding(context.findings, { ...redirect, snippet, source: context.source || undefined });
        }
    }

    if (!ref || !canonical) return;
    if (
        context.config.ignoredCommands.has(canonical) ||
        context.config.ignoredCommands.has(ref.name.toLowerCase())
    ) {
        return;
    }

    const voidArgument = voidDiscardArgument(ref.name);
    if (
        voidArgument &&
        context.config.blockDiscards &&
        !stageSideEffectQuiet &&
        scriptHasRiskyProducer(voidArgument, context, 0)
    ) {
        addFinding(context.findings, {
            kind: "discard",
            pattern: "[void]",
            snippet,
            source: context.source || undefined,
        });
    }

    const args = ref.args;
    analyzeCalculatedProperties(ref, context);
    const scriptRef = ref.name.startsWith("$") ? resolveScriptValue(ref.name, context) : undefined;
    if (/\.ps1$/i.test(ref.name) && !/[[\]$`]/.test(ref.name)) {
        analyzePowerShellFile(ref.name, "script", context);
    } else if (scriptRef && /\.ps1$/i.test(scriptRef)) {
        analyzePowerShellFile(scriptRef, "script", context);
    }
    if (canonical === "invoke-command" || canonical === "start-job" || canonical === "start-threadjob") {
        const file = parameterValue(args, ["filepath", "pspath"]);
        if (file) analyzePowerShellFile(file, canonical, context);
    }
    const consumes =
        stage.pipedInput ||
        (INPUT_OBJECT_CMDLETS.has(canonical) && hasParameter(args, ["inputobject"]));

    analyzeScriptWrapper(ref, canonical, context);
    const created = scriptBlockCreateArgument(ref);
    if (created) {
        const resolved = resolveScriptValue(created, context) ?? literalStringValue(created);
        analyzeScriptArgument(resolved, "scriptblock::Create", context, true);
    }
    const started = canonical === "start-process" ? startProcessScriptArgument(ref) : undefined;
    if (started) {
        if (started.bash) analyzeBashPayload(started.script, "Start-Process", context);
        else analyzeScriptArgument(started.script, "Start-Process", context);
    }
    if (
        canonical.startsWith("$") &&
        (stage.tokens.some((token) => token.kind === "op" && (token.value === "&" || token.value === ".")) ||
            words[0]?.value === ".")
    ) {
        const resolved = resolveScriptValue(ref.name, context);
        if (resolved) analyzeScriptArgument(resolved, "call operator", context);
    }

    classifyCommand({
        ref,
        canonical,
        consumes,
        context,
        snippet,
        stagePipedInput: stage.pipedInput,
        stageQuick,
        stageQuiet,
        safeUpstream,
        upstreamQuiet,
        preservedUpstream,
        producerName,
    });
}

// Whether a script block contains a stage that the guard would classify as a
// potentially long/unknown producer. This is used to keep `ForEach-Object` /
// `Where-Object` from acting as an unconditional quick shaping stage when
// their body runs a build, test, model, or other expensive command.
function stageIsStdinPowerShell(stage: Stage): boolean {
    const ref = extractCommandRef(stage);
    if (!ref) return false;
    const canonical = canonicalCmdlet(ref.name);
    return (
        (canonical === "pwsh" || canonical === "powershell") &&
        commandArgument(ref.args, ["command", "c"]) === "-"
    );
}

function stageLiteralScript(stage: Stage): string | undefined {
    const words = stageWords(stage);
    for (let index = words.length - 1; index >= 0; index -= 1) {
        const word = words[index];
        const body = hereStringBody(word.raw.trim());
        if (body !== undefined) return body;
        if (word.quoted) return literalStringValue(word.raw);
    }
    return undefined;
}

export function analyzeCommand(command: string, context: AnalyzeContext): void {
    if (context.depth > MAX_NESTING_DEPTH) return;
    if (!command.trim()) return;

    const { tokens, subcommands } = tokenizePowerShell(command);
    const stages = splitStages(command, tokens);
    const variables = new Map(context.variables);
    const functions = new Map(context.functions);
    // Variables assigned inside try/catch or other script blocks are in the
    // same PowerShell scope. Merge them so a property such as `$r.Content`
    // used after `try { $r = Invoke-WebRequest ... }` keeps its provenance.
    for (const subcommand of subcommands) {
        const nested = tokenizePowerShell(subcommand.content);
        const nestedStages = splitStages(subcommand.content, nested.tokens);
        for (const [key, value] of collectVariableSources(nestedStages)) {
            if (!variables.has(key)) variables.set(key, value);
        }
    }
    const localContext: AnalyzeContext = { ...context, variables, functions };
    const calledFunctions = new Set<string>();

    const inheritedRisk = context.inheritedRisk;
    let risk: PipelineRisk = inheritedRisk ? { ...inheritedRisk } : { risky: false };
    let previousInfo: ProducerInfo | undefined;
    let previousStage: Stage | undefined;
    for (const stage of stages) {
        // Apply the current assignment before producer analysis so a value
        // such as `$r = @(Get-ChildItem)` is recognized as a quick source,
        // while `$r = @(python ...)` raises the pipeline risk immediately.
        applyStageVariableSources(stage, variables);
        const stageContext: AnalyzeContext = { ...localContext, variables: new Map(variables) };
        if (!stage.pipedInput && !inheritedRisk) {
            risk = { risky: false };
            previousInfo = undefined;
            previousStage = undefined;
        }
        if (stage.pipedInput && previousStage) {
            const current = extractCommandRef(stage);
            const previous = extractCommandRef(previousStage);
            if (current && previous && canonicalCmdlet(current.name) === "invoke-expression") {
                const file = getContentFileOperand(previous);
                if (file) analyzePowerShellFile(file, "Get-Content | Invoke-Expression", stageContext);
            }
            if (stageIsStdinPowerShell(stage)) {
                const file = previous ? getContentFileOperand(previous) : undefined;
                if (file) {
                    analyzePowerShellFile(file, "stdin | pwsh -Command -", stageContext);
                } else {
                    const script = stageLiteralScript(previousStage);
                    if (script) analyzeScriptArgument(script, "stdin | pwsh -Command -", stageContext);
                }
            }
        }
        const definition = functionDefinition(stage);
        if (definition) {
            functions.set(definition.name.toLowerCase(), scriptHasRiskyProducer(definition.body, stageContext, 0));
            previousInfo = stageInfo(stage, stageContext);
            previousStage = stage;
            continue;
        }

        const info = context.config.allowReadOnlyProducers
            ? stageInfo(stage, stageContext)
            : { quick: false, quiet: false, name: undefined };
        analyzeStage(stage, command, stageContext, risk, previousInfo);

        const ref = extractCommandRef(stage);
        const canonical = ref ? canonicalCmdlet(ref.name) : undefined;
        if (ref && functions.has(ref.name.toLowerCase())) calledFunctions.add(ref.name.toLowerCase());
        if (ref && canonical && stagePreservesOutput(ref, canonical, stageContext) && !risk.risky) {
            risk.preserved = true;
        }

        const shaping = stageIsShaping(stage, stageContext);
        if (isRiskyProducer(info, shaping, context.config.allowReadOnlyProducers)) {
            risk = { ...risk, risky: true, preserved: false, name: info.name ?? risk.name };
        }
        previousInfo = info;
        previousStage = stage;
    }

    for (const subcommand of subcommands) {
        if (subcommandIsFunctionBody(stages, subcommand)) {
            const definition = subcommandFunctionDefinition(stages, subcommand);
            if (!definition || !calledFunctions.has(definition.name.toLowerCase())) continue;
        }
        analyzeCommand(subcommand.content, {
            ...localContext,
            depth: context.depth + 1,
            inheritedRisk: subcommandInheritsRisk(stages, subcommand) ? risk : undefined,
            source: makeSource(context.source, subcommand.source),
        });
    }
}

export function evaluatePowerShellCommand(
    command: unknown,
    timeout: unknown,
    config: ShellFilterGuardConfig | ResolvedShellFilterGuardConfig = {},
    cwd: string = process.cwd(),
    source = "",
    depth = 0,
): PowerShellGuardDecision {
    const resolved = resolveShellFilterGuardConfig(config, normalizeCommandName);

    if (!resolved.enabled) return { blocked: false, findings: [] };
    if (typeof command !== "string" || !command.trim()) return { blocked: false, findings: [] };

    const gate = timeoutBlocks(timeout, resolved.timeoutThresholdSeconds);
    if (!gate.applies) return { blocked: false, findings: [] };

    const findings: PowerShellGuardFinding[] = [];
    analyzeCommand(command, {
        config: resolved,
        findings,
        depth,
        source,
        cwd,
        variables: new Map(),
        functions: new Map(),
        benchmarking: /\b(?:Measure-Command|Diagnostics\.Stopwatch|Stopwatch\]::StartNew|\.StartNew\(\))/i.test(command),
    });

    if (findings.length === 0) return { blocked: false, findings: [] };
    return {
        blocked: true,
        findings,
        reason: formatGuardReason(findings, {
            threshold: resolved.timeoutThresholdSeconds,
            toolName: "powershell",
            redirectAdvice:
                "Prefer `Tee-Object -FilePath <file>` or `Out-File`/`Set-Content` when you also want a copy.",
            extraAdvice:
                "For existence or single-item checks, prefer `Test-Path`, `Get-Item`, `Get-ChildItem -Filter`, or `Select-String -Path` instead of truncating a pipeline. ",
        }),
    };
}
