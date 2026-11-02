import { QUIET_SIDE_EFFECT_CMDLETS, canonicalCmdlet, isQuickCommandName, isVariableName } from "./policy.ts";
import {
    dataVariableQuickness,
    expressionQuickness,
    isLiteralValueSource,
    sourceCommandInfo,
    variableKey,
} from "./variables.ts";
import type { AnalyzeContext } from "./types.ts";
import type { Word } from "./tokenizer.ts";

export function voidDiscardArgument(value: string | undefined): string | undefined {
    const match = /^\[(?:System\.)?Void\]\s*\(([\s\S]*)\)$/i.exec(value?.trim() ?? "");
    return match?.[1]?.trim() || undefined;
}

export function nullAssignmentRhs(word: Word, words: Word[], index: number): string | undefined {
    const inline = /^\$(?:null|\{null\})\s*=\s*(.*)$/i.exec(word.value);
    if (inline) return inline[1].trim() || words[index + 1]?.value;
    if (/^\$(?:null|\{null\})$/i.test(word.value) && words[index + 1]?.value === "=") {
        return words[index + 2]?.value;
    }
    return undefined;
}

export function nullAssignmentIsValue(rhs: string | undefined, context: AnalyzeContext): boolean {
    if (!rhs) return true;
    const value = rhs.trim();
    if (!value) return true;
    if (/^@\{/.test(value)) return true;

    const expression = expressionQuickness(value, context, new Set(), 0);
    if (expression !== undefined) return expression;
    if (isLiteralValueSource(value)) return true;

    if (isVariableName(value)) {
        const key = variableKey(value);
        const known = key ? dataVariableQuickness(key, context, new Set()) : undefined;
        return known ?? true;
    }
    const member = /^(\$[A-Za-z_][A-Za-z0-9_:]*)[.\[]/.exec(value);
    if (member) {
        const key = variableKey(member[1]);
        const known = key ? dataVariableQuickness(key, context, new Set()) : undefined;
        return known ?? true;
    }

    const info = sourceCommandInfo(value, context, new Set());
    if (!info) return false;
    return isQuickCommandName(info.name, info.args) || QUIET_SIDE_EFFECT_CMDLETS.has(canonicalCmdlet(info.name));
}

export function errorActionPreferenceDiscard(words: Word[]): string | undefined {
    for (let i = 0; i < words.length; i += 1) {
        const word = words[i];
        if (word.quoted) continue;
        const inline = /^\$ErrorActionPreference\s*=\s*["']?(SilentlyContinue|Ignore)["']?$/i.exec(word.value);
        if (inline) return inline[1];
        if (word.value.toLowerCase() !== "$erroractionpreference") continue;
        if (words[i + 1]?.value !== "=") continue;
        const value = words[i + 2]?.value.replace(/^["']|["']$/g, "");
        if (value && /^(?:SilentlyContinue|Ignore)$/i.test(value)) return value;
    }
    return undefined;
}
