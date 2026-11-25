import { commandText, fdExecCommands, findExecCommands, xargsCommand } from "../common/command-runners.ts";
import { bashWrapperInvocation } from "../common/bash-wrappers.ts";
import { addFinding } from "../common/findings.ts";
import { readLocalScript } from "../common/script-file.ts";
import { evaluateBashCommand } from "../bash/guard.ts";
import { canonicalCmdlet, makeSource } from "./policy.ts";
import { hereStringBody } from "./lex.ts";
import { fileReadExpression } from "./files.ts";
import { resolveVariableValue, sourceCommandInfo } from "./variables.ts";
import { analyzeCommand } from "./analyzer.ts";
import { powershellWrapperScript } from "./wrapper-scripts.ts";
import type { AnalyzeContext, CommandRef } from "./types.ts";

function stripOuterParens(value: string): string | undefined {
    if (!value.startsWith("(") || !value.endsWith(")")) return undefined;
    let depth = 0;
    for (let i = 0; i < value.length; i += 1) {
        if (value[i] === "(") depth += 1;
        else if (value[i] === ")") {
            depth -= 1;
            if (depth === 0) return i === value.length - 1 ? value.slice(1, -1) : undefined;
        }
    }
    return undefined;
}

export function resolveScriptText(value: string, context: AnalyzeContext): string {
    let script = value.trim();
    const direct = resolveScriptValue(script, context);
    if (direct !== undefined) return direct;
    if (/^@[A-Za-z_][A-Za-z0-9_:]*$/.test(script)) {
        const splatted = resolveScriptValue(`$${script.slice(1)}`, context);
        if (splatted !== undefined) return splatted;
    }
    const inner = stripOuterParens(script);
    if (inner !== undefined) return resolveScriptText(inner, context);
    return script;
}

export function analyzeScriptArgument(
    script: string | undefined,
    source: string,
    context: AnalyzeContext,
    readFileExpression = false,
): void {
    if (!script) return;
    script = resolveScriptText(script, context);
    const body = hereStringBody(script);
    if (body !== undefined) script = body;
    if (!script.trim()) return;
    if (readFileExpression) {
        const file = fileReadExpression(script);
        if (file) {
            analyzePowerShellFile(file, source, context);
            return;
        }
    }
    analyzeCommand(script, {
        ...context,
        depth: context.depth + 1,
        source: makeSource(context.source, source),
    });
}

export function resolveScriptValue(script: string, context: AnalyzeContext): string | undefined {
    return resolveVariableValue(script.trim(), context.variables);
}

export function scriptBlockCreateArgument(ref: CommandRef): string | undefined {
    const match =
        /^\[(?:System\.Management\.Automation\.)?ScriptBlock\]\s*::\s*Create\s*\(([\s\S]*)\)$/i.exec(
            ref.name.trim(),
        );
    return match?.[1]?.trim() || undefined;
}

export function analyzePowerShellFile(file: string | undefined, source: string, context: AnalyzeContext): void {
    if (!file) return;
    const resolved = resolveScriptText(file, context);
    const content = readLocalScript(resolved, context.cwd);
    if (!content) return;
    analyzeCommand(content, {
        ...context,
        depth: context.depth + 1,
        source: makeSource(context.source, `${source} ${resolved}`),
    });
}

export function analyzeBashPayload(
    script: string | undefined,
    source: string,
    context: AnalyzeContext,
    remote = false,
): void {
    if (!script || !script.trim()) return;
    const label = makeSource(context.source, source);
    const decision = evaluateBashCommand(
        script,
        undefined,
        context.config,
        context.cwd,
        label,
        context.depth + 1,
        remote,
    );
    for (const finding of decision.findings) {
        addFinding(context.findings, {
            ...finding,
            source: finding.source || label,
        });
    }
}

function analyzeBashFile(file: string | undefined, source: string, context: AnalyzeContext): void {
    if (!file) return;
    const resolved = resolveScriptText(file, context);
    const content = readLocalScript(resolved, context.cwd);
    if (content) analyzeBashPayload(content, `${source} ${resolved}`, context);
}

function resolvedCanonical(ref: CommandRef, canonical: string, context: AnalyzeContext): string {
    if (!canonical.startsWith("$")) return canonical;
    const info = sourceCommandInfo(ref.name, context, new Set());
    return info ? canonicalCmdlet(info.name) : canonical;
}

export function analyzeScriptWrapper(ref: CommandRef, canonical: string, context: AnalyzeContext): void {
    canonical = resolvedCanonical(ref, canonical, context);

    const wrapper = powershellWrapperScript(ref, canonical);
    if (wrapper) {
        if (wrapper.script) {
            analyzeScriptArgument(
                wrapper.script,
                wrapper.label,
                context,
                wrapper.readFileExpression,
            );
        } else if (wrapper.file) {
            analyzePowerShellFile(resolveScriptText(wrapper.file, context), wrapper.label, context);
        }
        return;
    }

    if (canonical === "find") {
        for (const command of findExecCommands(ref.args)) {
            analyzeBashPayload(commandText(command), "find -exec", context);
        }
        return;
    }

    if (canonical === "fd") {
        for (const command of fdExecCommands(ref.args)) {
            analyzeBashPayload(commandText(command), "fd -exec", context);
        }
        return;
    }

    if (canonical === "xargs") {
        const command = xargsCommand(ref.args);
        if (command) analyzeBashPayload(commandText(command), "xargs", context);
        return;
    }

    const bashWrapper = bashWrapperInvocation(canonical, ref.args);
    if (bashWrapper) {
        if (bashWrapper.script) {
            analyzeBashPayload(
                resolveScriptText(bashWrapper.script, context),
                bashWrapper.label,
                context,
                bashWrapper.remote,
            );
        } else if (bashWrapper.file) {
            analyzeBashFile(resolveScriptText(bashWrapper.file, context), bashWrapper.label, context);
        }
        return;
    }
}
