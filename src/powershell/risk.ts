import { commandRisk } from "../bash/risk.ts";
import type { BashWrapperHooks } from "../bash/wrappers.ts";
import type { AnalyzeContext as BashAnalyzeContext } from "../bash/types.ts";
import { bashWrapperInvocation } from "../common/bash-wrappers.ts";
import { isCommonQuickCommand } from "../common/commands.ts";
import { hereStringBody } from "./lex.ts";
import { canonicalCmdlet, extractCommandRef } from "./policy.ts";
import { isShapingStage, producerInfo } from "./producers.ts";
import {
    functionDefinition,
    SCRIPT_BLOCK_HOSTS,
    scriptBlockBodies,
    statementKeyword,
} from "./statements.ts";
import { readLocalScript } from "../common/script-file.ts";
import { splitStages, tokenizePowerShell } from "./tokenizer.ts";
import { collectVariableSources, resolveVariableValue } from "./variables.ts";
import { powershellWrapperScript } from "./wrapper-scripts.ts";
import type { AnalyzeContext, CommandRef } from "./types.ts";
import type { Stage, Subcommand } from "./token-types.ts";
import { isRiskyProducer, type ProducerInfo } from "../common/pipeline.ts";

export type { PipelineRisk } from "../common/pipeline.ts";

function scriptFileContent(file: string | undefined, context: AnalyzeContext): string | undefined {
    if (!isPowerShellFile(file)) return undefined;
    return readLocalScript(resolveVariableValue(file, context.variables) ?? file, context.cwd);
}

function isPowerShellFile(value: string | undefined): value is string {
    return value !== undefined && /\.ps1$/i.test(value);
}

function refScriptContent(ref: CommandRef, context: AnalyzeContext): string | undefined {
    if (ref.name.startsWith("$")) {
        const source = resolveVariableValue(ref.name, context.variables);
        if (source && /\.ps1$/i.test(source)) return readLocalScript(source, context.cwd);
    }
    return scriptFileContent(ref.name, context);
}

export function powershellRiskContext(context: BashAnalyzeContext): AnalyzeContext {
    return {
        config: context.config,
        findings: [],
        depth: context.depth,
        source: context.source,
        cwd: context.cwd,
        variables: new Map(),
        functions: new Map(context.functions),
        benchmarking: false,
    };
}

export function powershellFileRisk(file: string, context: BashAnalyzeContext): boolean {
    const content = readLocalScript(file, context.cwd);
    return content === undefined
        ? true
        : scriptHasRiskyProducer(content, powershellRiskContext(context), 0);
}

const bashRiskHooks: BashWrapperHooks = {
    analyzeBash: () => {},
    analyzePowerShell: () => {},
    analyzePowerShellFile: () => {},
    analyzeBashFile: () => {},
    riskBash: (script, context) => commandRisk(script, context, bashRiskHooks),
    riskPowerShell: (script, context) =>
        scriptHasRiskyProducer(script, powershellRiskContext(context), 0),
    riskPowerShellFile: powershellFileRisk,
};

function bashRiskContext(context: AnalyzeContext, remote = false): BashAnalyzeContext {
    return {
        config: context.config,
        findings: [],
        depth: context.depth,
        stdinPiped: false,
        source: context.source,
        cwd: context.cwd,
        variables: new Map(),
        functions: new Map(context.functions),
        remote,
    };
}

type BashWrapperAssessment = { script: string; remote: boolean };

function bashScriptRisk(script: string, context: AnalyzeContext, remote = false): boolean {
    return commandRisk(script, bashRiskContext(context, remote), bashRiskHooks, 0);
}

function stageBashWrapperScript(
    ref: CommandRef,
    canonical: string,
): BashWrapperAssessment | undefined {
    const invocation = bashWrapperInvocation(canonical, ref.args);
    return invocation?.script
        ? { script: invocation.script, remote: invocation.remote }
        : undefined;
}

function scriptProducerInfo(name: string, script: string, context: AnalyzeContext): ProducerInfo {
    const risky = scriptHasRiskyProducer(script, context, 0);
    return { quick: !risky, quiet: !risky, name };
}

export function stageInfo(stage: Stage, context: AnalyzeContext) {
    const statement = statementKeyword(stage);
    if (statement) {
        const bodies = scriptBlockBodies(stage);
        if (bodies.length === 0) return { quick: true, quiet: true, name: statement };
        const risky = bodies.some((body) => scriptHasRiskyProducer(body, context, 0));
        return { quick: !risky, quiet: !risky, name: statement };
    }

    const ref = extractCommandRef(stage);
    if (!ref) return producerInfo(stage, context);
    const functionRisk = context.functions.get(ref.name.toLowerCase());
    if (functionRisk !== undefined) {
        return { quick: !functionRisk, quiet: !functionRisk, name: ref.name };
    }

    const canonical = canonicalCmdlet(ref.name);
    const bashWrapper = stageBashWrapperScript(ref, canonical);
    if (bashWrapper !== undefined) {
        const quick = isCommonQuickCommand(canonical, ref.args) ||
            !bashScriptRisk(bashWrapper.script, context, bashWrapper.remote);
        return { quick, quiet: quick, name: ref.name };
    }
    const fileScript = refScriptContent(ref, context);
    if (fileScript !== undefined) return scriptProducerInfo(ref.name, fileScript, context);
    const wrapper = powershellWrapperScript(ref, canonical);
    if (wrapper?.script) {
        const resolved = resolveVariableValue(wrapper.script, context.variables) ?? wrapper.script;
        const script = hereStringBody(resolved) ?? resolved;
        return scriptProducerInfo(ref.name, script, context);
    }
    if (wrapper?.file) {
        const wrapperFile = scriptFileContent(wrapper.file, context);
        if (wrapperFile !== undefined) return scriptProducerInfo(ref.name, wrapperFile, context);
    }
    if (canonical === "start-job" || canonical === "start-threadjob" || canonical === "measure-command") {
        return { quick: true, quiet: true, name: ref.name };
    }
    if (SCRIPT_BLOCK_HOSTS.has(canonical) || canonical === "invoke-command") {
        const bodies = scriptBlockBodies(stage);
        if (bodies.length > 0) {
            const risky = bodies.some((body) => scriptHasRiskyProducer(body, context, 0));
            return { quick: !risky, quiet: !risky, name: ref.name };
        }
    }
    if (ref.name.startsWith("$")) {
        const source = resolveVariableValue(ref.name, context.variables)?.trim();
        if (source?.startsWith("{") && source.endsWith("}")) {
            return scriptProducerInfo(ref.name, source.slice(1, -1), context);
        }
    }
    return producerInfo(stage, context);
}

export function stageIsShaping(stage: Stage, context: AnalyzeContext): boolean {
    if (statementKeyword(stage)) return false;
    const ref = extractCommandRef(stage);
    if (!ref) return false;
    if (context.functions.has(ref.name.toLowerCase())) return false;
    const canonical = canonicalCmdlet(ref.name);
    if (SCRIPT_BLOCK_HOSTS.has(canonical) && scriptBlockBodies(stage).length > 0) return false;
    return isShapingStage(ref, canonical);
}

export function scriptHasRiskyProducer(script: string, context: AnalyzeContext, depth: number): boolean {
    if (depth > 3 || !script.trim()) return false;
    const { tokens, subcommands } = tokenizePowerShell(script);
    const stages = splitStages(script, tokens);
    const variables = new Map(context.variables);
    for (const [key, value] of collectVariableSources(stages)) variables.set(key, value);
    const localContext: AnalyzeContext = {
        ...context,
        variables,
        functions: new Map(context.functions),
        depth: context.depth + 1,
    };

    for (const stage of stages) {
        const definition = functionDefinition(stage);
        if (definition) {
            localContext.functions.set(
                definition.name.toLowerCase(),
                scriptHasRiskyProducer(definition.body, localContext, depth + 1),
            );
            continue;
        }
        const info = stageInfo(stage, localContext);
        const shaping = stageIsShaping(stage, localContext);
        if (isRiskyProducer(info, shaping, context.config.allowReadOnlyProducers)) return true;
    }
    for (const subcommand of subcommands) {
        if (scriptHasRiskyProducer(subcommand.content, localContext, depth + 1)) return true;
    }
    return false;
}

function stageContainsOffset(stage: Stage, offset: number): boolean {
    const first = stage.tokens[0]?.start;
    const last = stage.tokens[stage.tokens.length - 1]?.end;
    return first !== undefined && last !== undefined && offset >= first && offset < last;
}

export function subcommandInheritsRisk(stages: Stage[], subcommand: Subcommand): boolean {
    if (subcommand.source !== "script block") return false;
    const owner = stages.find((stage) => stageContainsOffset(stage, subcommand.start));
    if (!owner) return false;
    if (statementKeyword(owner) || functionDefinition(owner)) return false;
    const ref = extractCommandRef(owner);
    if (!ref) return false;
    const canonical = canonicalCmdlet(ref.name);
    return SCRIPT_BLOCK_HOSTS.has(canonical);
}

export function subcommandFunctionDefinition(
    stages: Stage[],
    subcommand: Subcommand,
): { name: string; body: string } | undefined {
    if (subcommand.source !== "script block") return undefined;
    const owner = stages.find((stage) => stageContainsOffset(stage, subcommand.start));
    return owner ? functionDefinition(owner) : undefined;
}

export function subcommandIsFunctionBody(stages: Stage[], subcommand: Subcommand): boolean {
    return subcommandFunctionDefinition(stages, subcommand) !== undefined;
}
