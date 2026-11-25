import { baseName } from "../common/text.ts";
import {
    QUIET_SIDE_EFFECT_CMDLETS,
    canonicalCmdlet,
    extractCommandRef,
    isQuickCommandName,
    isVariableName,
} from "./policy.ts";
import { findBracketEnd } from "./lex.ts";
import { splitStages, stageWords, tokenizePowerShell, type Stage, type Word } from "./tokenizer.ts";
import type { AnalyzeContext, CommandRef } from "./types.ts";

export function variableKey(name: string): string | undefined {
    const match = /^\$(?:\{)?([A-Za-z_][A-Za-z0-9_:]*)(?:\})?$/.exec(name.trim());
    return match ? match[1].toLowerCase() : undefined;
}

export function resolveVariableValue(
    value: string,
    variables: ReadonlyMap<string, string>,
): string | undefined {
    const key = variableKey(value);
    return key ? variables.get(key) : undefined;
}

export function applyStageVariableSources(stage: Stage, variables: Map<string, string>): void {
    const words = stageWords(stage);
    for (let i = 0; i < words.length; i += 1) {
        const word = words[i];
        // A quoted assignment can still be real when the left-hand side is
        // unquoted, for example `$code=@'...'@`. Do not treat a fully quoted
        // string such as `'$x=foo'` as an assignment.
        if (word.quoted && !/^\$[A-Za-z_][A-Za-z0-9_:]*\s*=/.test(word.raw.trim())) continue;

        if (isVariableName(word.value) && words[i + 1]?.value === "=") {
            const key = variableKey(word.value);
            if (!key || key.startsWith("env:")) continue;
            const rhs = words.slice(i + 2).map((item) => item.value).join(" ").trim();
            if (rhs) variables.set(key, rhs);
            continue;
        }

        const assignment = /^(\$[A-Za-z_][A-Za-z0-9_:{}]*)\s*=\s*([\s\S]*)$/.exec(word.value);
        if (assignment) {
            const key = variableKey(assignment[1]);
            if (!key || key.startsWith("env:")) continue;
            const rhs = [assignment[2], ...words.slice(i + 1).map((item) => item.value)]
                .join(" ")
                .trim();
            if (rhs) variables.set(key, rhs);
        }
    }
}

export function collectVariableSources(stages: Stage[]): Map<string, string> {
    const variables = new Map<string, string>();
    for (const stage of stages) applyStageVariableSources(stage, variables);
    return variables;
}

export function isLiteralValueSource(source: string): boolean {
    const value = source.trim();
    if (/^@\{/.test(value)) return true;
    return /^[\['"0-9]/.test(value);
}

const MEMBER_ACCESS = /^(?:\.[A-Za-z_][A-Za-z0-9_]*|\[[^\]]+\])*$/;

export function expressionInner(value: string): string | undefined {
    const trimmed = value.trim();
    const openIndex = trimmed.startsWith("@(") || trimmed.startsWith("$(") ? 1 : trimmed.startsWith("(") ? 0 : -1;
    if (openIndex < 0) return undefined;
    const end = findBracketEnd(trimmed, openIndex);
    if (end <= openIndex + 1 || end > trimmed.length) return undefined;
    // Keep member/index access outside the expression quickness decision:
    // `(Invoke-WebRequest ...).Content` is still an Invoke-WebRequest result.
    if (!MEMBER_ACCESS.test(trimmed.slice(end).trim())) return undefined;
    return trimmed.slice(openIndex + 1, end - 1);
}

export function expressionQuickness(
    value: string,
    context: AnalyzeContext,
    seen: Set<string>,
    depth: number,
): boolean | undefined {
    const inner = expressionInner(value);
    if (inner === undefined) return undefined;
    if (!inner.trim() || isLiteralValueSource(inner)) return true;
    const info = sourceCommandInfo(inner, context, seen, depth + 1);
    if (!info) return false;
    return isQuickCommandName(info.name, info.args) || QUIET_SIDE_EFFECT_CMDLETS.has(canonicalCmdlet(info.name));
}

export function literalCommandName(source: string): string | undefined {
    const value = source.trim();
    const quoted = /^(['"])(.*?)\1/.exec(value);
    if (quoted) return baseName(quoted[2]);

    // Paths may contain spaces (`C:\Program Files\...\vcvars64.bat`), so
    // match lazily up to a known executable extension before any arguments.
    // Only do this when the source actually starts like a path. Otherwise a
    // command such as `Get-ChildItem C:\foo.exe` would be mistaken for a path.
    if (/^(?:[A-Za-z]:[\\/]|\\\\|\.{0,2}[\\/])/.test(value)) {
        const path = /^(.+?\.(?:exe|com|bat|cmd|ps1))(?=\s|$)/i.exec(value);
        if (path) return baseName(path[1]);
    }

    const bare = /^([^\s]+\.(?:exe|com|bat|cmd|ps1))(?=\s|$)/i.exec(value);
    if (bare) return baseName(bare[1]);

    const token = /^([^\s]+)$/.exec(value);
    return token && /[\\/]/.test(token[1]) ? baseName(token[1]) : undefined;
}

export function sourceCommandInfo(
    source: string,
    context: AnalyzeContext,
    seen: Set<string>,
    depth = 0,
): { name: string; args: Word[] } | undefined {
    if (depth > 4) return undefined;
    const value = source.trim();
    if (!value) return undefined;

    const getCommand = /Get-Command\s+([A-Za-z][\w.-]*)/i.exec(value);
    if (getCommand) return { name: getCommand[1], args: [] };

    const expression = expressionInner(value);
    if (expression !== undefined && expression !== value) {
        return sourceCommandInfo(expression, context, seen, depth + 1);
    }

    const literal = literalCommandName(value);
    if (literal) {
        const path = /^(.+?\.(?:exe|com|bat|cmd|ps1))(?=\s|$)/i.exec(value);
        const rest = path ? value.slice(path[1].length).trim() : "";
        const args: Word[] = rest
            ? rest.split(/\s+/).filter(Boolean).map((token) => ({
                  value: token.replace(/^["']|["']$/g, ""),
                  raw: token,
                  quoted: false,
              }))
            : [];
        return { name: literal, args };
    }

    const first = firstSourceRef(value);
    if (first) {
        if (isVariableName(first.name)) {
            const key = variableKey(first.name);
            if (key && !seen.has(key)) {
                const nested = context.variables.get(key);
                if (nested) {
                    const resolved = sourceCommandInfo(nested, context, new Set([...seen, key]), depth + 1);
                    if (resolved) {
                        return { name: resolved.name, args: first.args.length ? first.args : resolved.args };
                    }
                }
            }
            return undefined;
        }
        return { name: first.name, args: first.args };
    }

    return undefined;
}

export function firstSourceRef(source: string): CommandRef | undefined {
    const { tokens } = tokenizePowerShell(source);
    const stages = splitStages(source, tokens);
    return stages[0] ? extractCommandRef(stages[0]) : undefined;
}

export function dataVariableQuickness(
    key: string,
    context: AnalyzeContext,
    seen: Set<string>,
    depth = 0,
): boolean | undefined {
    if (depth > 4 || seen.has(key)) return undefined;
    const source = context.variables.get(key);
    if (!source) return undefined;
    const value = source.trim();

    if (isVariableName(value)) {
        const nestedKey = variableKey(value);
        return nestedKey ? dataVariableQuickness(nestedKey, context, new Set([...seen, key]), depth + 1) : undefined;
    }
    const expression = expressionQuickness(value, context, new Set([...seen, key]), depth + 1);
    if (expression !== undefined) return expression;
    const member = /^(\$[A-Za-z_][A-Za-z0-9_:]*)[.\[]/.exec(value);
    if (member) {
        const base = variableKey(member[1]);
        if (base && !seen.has(base)) {
            const known = dataVariableQuickness(base, context, new Set([...seen, key]), depth + 1);
            if (known !== undefined) return known;
        }
    }
    if (/^(?:[A-Za-z]:[\\/]|\\\\|[\\/])/.test(value)) return true;
    if (!/\s/.test(value) && /\.[A-Za-z0-9]{2,6}$/.test(baseName(value))) return true;

    const info = sourceCommandInfo(value, context, new Set([...seen, key]), depth + 1);
    if (!info) return false;
    return isQuickCommandName(info.name, info.args) || QUIET_SIDE_EFFECT_CMDLETS.has(canonicalCmdlet(info.name));
}

export function resolveVariableProducer(
    ref: CommandRef,
    stage: Stage,
    context: AnalyzeContext,
): { quick: boolean; quiet: boolean; name?: string } | undefined {
    const key = variableKey(ref.name);
    if (!key) return undefined;
    const source = context.variables.get(key);
    if (!source) return undefined;

    const called =
        stage.tokens.some(
            (token) => token.kind === "op" && (token.value === "&" || token.value === "."),
        ) || stage.tokens.some((token) => token.kind === "redirect" && token.op.includes(">"));

    if (called) {
        const info = sourceCommandInfo(source, context, new Set([key]));
        if (info) {
            const quick = isQuickCommandName(info.name, ref.args.length ? ref.args : info.args);
            return {
                quick,
                quiet: quick || QUIET_SIDE_EFFECT_CMDLETS.has(canonicalCmdlet(info.name)),
                name: info.name,
            };
        }
    }

    const quick = dataVariableQuickness(key, context, new Set());
    if (quick === undefined) return undefined;
    const info = sourceCommandInfo(source, context, new Set([key]));
    return {
        quick,
        quiet: quick || (info ? QUIET_SIDE_EFFECT_CMDLETS.has(canonicalCmdlet(info.name)) : false),
        name: info?.name ?? ref.name,
    };
}

