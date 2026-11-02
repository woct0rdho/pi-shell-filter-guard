import { isCommonQuickCommand } from "../common/commands.ts";
import { isHelpOrVersionRequest } from "../common/help.ts";
import { baseName } from "../common/text.ts";
import { commandCommand, envCommand } from "../common/wrappers.ts";
import {
    CMDLET_ALIASES,
    WINDOWS_QUICK_EXTERNAL_COMMANDS,
    QUICK_CMDLETS,
    QUIET_SIDE_EFFECT_CMDLETS,
} from "./policy-data.ts";

export * from "./policy-data.ts";

import { stageWords, type Stage, type Word } from "./tokenizer.ts";
import type { CommandRef } from "./types.ts";

export function normalizeCommandName(value: string): string {
    return canonicalCmdlet(baseName(value));
}

const MAX_SOURCE_CHARS = 80;

// Command references normally need a path basename, but expressions such as
// `[regex]::Matches(...)` or `(Invoke-RestMethod ...).tree` are not paths.
// Splitting those on `/` or `\` corrupts the command name and defeats the
// read-only producer checks.
export function commandRefName(value: string): string {
    const trimmed = value.trim();
    if (/^[\[({@$]/.test(trimmed)) return trimmed;
    return baseName(trimmed);
}

export function canonicalCmdlet(name: string): string {
    const lower = baseName(name).toLowerCase().replace(/\.(?:exe|com|bat|cmd)$/, "");
    return CMDLET_ALIASES[lower] ?? lower;
}

export function isVariableName(value: string): boolean {
    return /^\$[A-Za-z_][A-Za-z0-9_:]*$/.test(value) || /^\$\{[^}]+\}$/.test(value);
}

export function makeSource(parent: string, child: string): string {
    const value = parent ? `${parent} > ${child}` : child;
    return value.length > MAX_SOURCE_CHARS ? `${value.slice(0, MAX_SOURCE_CHARS - 3)}...` : value;
}

export function extractCommandRef(stage: Stage): CommandRef | undefined {
    const words = stageWords(stage);
    const called =
        stage.tokens.some((token) => token.kind === "op" && (token.value === "&" || token.value === ".")) ||
        words[0]?.value === ".";
    let i = 0;

    while (i < words.length && (words[i].value === "&" || words[i].value === ".")) i += 1;

    while (i < words.length) {
        const value = words[i].value;

        // `$x = command`: the assignment target and `=` are separate words.
        if (isVariableName(value) && words[i + 1]?.value === "=") {
            i += 2;
            continue;
        }

        // `$x=command` without spaces around `=`.
        const assignment = /^(\$[A-Za-z_][A-Za-z0-9_:]*)\s*=\s*(.*)$/.exec(value);
        if (assignment) {
            const rest = assignment[2].trim();
            if (rest) {
                return { name: commandRefName(rest), args: words.slice(i + 1) };
            }
            i += 1;
            continue;
        }

        // Typed variable assignment such as `[int]$x = ...`.
        if (/^\[[^\]]+\]\s*\$/.test(value)) {
            i += 1;
            continue;
        }

        // `foreach ($item in $collection)` headers are not commands. The
        // pipeline source starts after `in`.
        if (isVariableName(value) && words[i + 1]?.value === "in") {
            i += 2;
            continue;
        }

        // `cmd /c` scripts sometimes start with the cmd.exe `call` builtin.
        if (baseName(value).toLowerCase() === "call" && words[i + 1]) {
            i += 1;
            continue;
        }

        break;
    }

    if (i >= words.length) return undefined;
    if (words[i].quoted && !called) return undefined;
    return { name: commandRefName(words[i].value), args: words.slice(i + 1) };
}

export function parameterName(value: string): string | undefined {
    if (value.length < 2 || value[0] !== "-" || value[1] === "-") return undefined;
    const match = /^-([A-Za-z][A-Za-z0-9]*)/.exec(value);
    return match ? match[1].toLowerCase() : undefined;
}

// Return the canonical parameter name matched by an argument. PowerShell
// accepts unambiguous prefixes (`-Fir`, sometimes `-F`), so a unique prefix
// of one of the names counts as present.
export function findParameter(args: Word[], names: string[]): string | undefined {
    for (const arg of args) {
        const name = parameterName(arg.value);
        if (!name) continue;

        const exact = names.find((candidate) => candidate === name);
        if (exact) return exact;

        const prefixMatches = names.filter((candidate) => candidate.startsWith(name));
        if (prefixMatches.length === 1) return prefixMatches[0];
    }
    return undefined;
}

export function hasParameter(args: Word[], names: string[]): boolean {
    return findParameter(args, names) !== undefined;
}

export function commandArgument(args: Word[], names: string[]): string | undefined {
    for (let i = 0; i < args.length; i += 1) {
        const value = args[i].value;
        const name = parameterName(value);
        if (!name) continue;
        const full = names.find((candidate) => candidate === name) ??
            (name.length >= 2 ? names.find((candidate) => candidate.startsWith(name)) : undefined);
        if (!full) continue;

        const colon = value.indexOf(":");
        const inline = colon >= 0 ? value.slice(colon + 1) : "";
        const rest = args.slice(i + 1).map((arg) => arg.value).join(" ");
        const script = [inline, rest].filter(Boolean).join(" ");
        return script.trim() ? script : undefined;
    }
    return undefined;
}

export function switchArgument(args: Word[], names: string[]): string | undefined {
    for (let i = 0; i < args.length; i += 1) {
        if (names.includes(args[i].value.toLowerCase())) {
            const script = args.slice(i + 1).map((arg) => arg.value).join(" ");
            return script.trim() ? script : undefined;
        }
        const lower = args[i].value.toLowerCase();
        for (const name of names) {
            if (!lower.startsWith(`${name}:`) && !lower.startsWith(`${name}=`)) continue;
            const inline = args[i].value.slice(name.length + 1);
            const rest = args.slice(i + 1).map((arg) => arg.value).join(" ");
            const script = [inline, rest].filter(Boolean).join(" ").trim();
            return script || undefined;
        }
    }
    return undefined;
}

// `bash -c`, `bash -lc`, `sh --command`, ...

export const GET_CONTENT_VALUE_PARAMS = new Set([
    "credential",
    "delay",
    "delimiter",
    "ea",
    "encoding",
    "erroraction",
    "errorvariable",
    "ev",
    "exclude",
    "filter",
    "first",
    "head",
    "include",
    "informationaction",
    "informationvariable",
    "inputobject",
    "iv",
    "last",
    "literalpath",
    "outvariable",
    "ov",
    "path",
    "pipelinevariable",
    "progressaction",
    "pspath",
    "pv",
    "readcount",
    "stream",
    "tail",
    "totalcount",
    "wa",
    "warningaction",
    "warningvariable",
    "wv",
]);

export const EXTERNAL_HEAD_TAIL_VALUE_PARAMS = new Set([
    "bytes",
    "c",
    "lines",
    "max-unchanged-stats",
    "n",
    "pid",
    "s",
    "sleep-interval",
]);

export const FILE_SINK_VALUE_PARAMS = new Set([
    "credential",
    "culture",
    "delimiter",
    "depth",
    "ea",
    "encoding",
    "erroraction",
    "errorvariable",
    "filepath",
    "informationaction",
    "informationvariable",
    "inputobject",
    "literalpath",
    "outvariable",
    "path",
    "pipelinevariable",
    "progressaction",
    "pspath",
    "quote",
    "separator",
    "stream",
    "use",
    "value",
    "warningaction",
    "warningvariable",
    "width",
]);

export function parameterMatches(name: string, candidates: Set<string>): boolean {
    if (candidates.has(name)) return true;
    const matches = [...candidates].filter((candidate) => candidate.startsWith(name));
    return matches.length === 1;
}

export function parameterValue(args: Word[], names: string[]): string | undefined {
    for (let i = 0; i < args.length; i += 1) {
        const value = args[i].value;
        const name = parameterName(value);
        if (!name) continue;
        const full =
            names.find((candidate) => candidate === name) ??
            (name.length >= 2 ? names.find((candidate) => candidate.startsWith(name)) : undefined);
        if (!full) continue;
        const colon = value.indexOf(":");
        if (colon >= 0) return value.slice(colon + 1).trim() || undefined;
        return args[i + 1]?.value;
    }
    return undefined;
}

export function positionalOperands(args: Word[], valueParams: Set<string>): string[] {
    const result: string[] = [];
    for (let i = 0; i < args.length; i += 1) {
        const value = args[i].value;
        const name = parameterName(value);
        if (name) {
            if (parameterMatches(name, valueParams) && !value.includes(":")) i += 1;
            continue;
        }
        if (value.startsWith("-")) continue;
        result.push(value);
    }
    return result;
}

export function errorActionDiscard(args: Word[]): string | undefined {
    const value = parameterValue(args, ["erroraction", "ea"]);
    if (!value) return undefined;
    const first = value.trim().split(/\s+/)[0];
    return /^(?:silentlycontinue|ignore)$/i.test(first) ? first : undefined;
}

export function isValueExpressionStageName(name: string): boolean {
    if (/^\$(?:env:|\{env:)/i.test(name)) return true;
    if (/^\$(?:true|false|null|HOME|PWD|PSVersionTable|args|matches|Error|Host|PID|OFS|ShellId|LASTEXITCODE|input)\b/i.test(name)) {
        return true;
    }
    if (/^(?:[-+]?(?:\d+(?:\.\d*)?|\.\d+)|true|false|null)\b/i.test(name)) return true;
    if (/^\(\s*(?:[-+]?\d|\$|@|\[|'|")/.test(name)) return true;
    if (/^@\(\s*(?:[-+]?\d|\$|@|\[|'|")/.test(name)) return true;
    if (/^@\{/.test(name)) return true;
    return false;
}

export function isQuickCommandName(name: string, args: Word[]): boolean {
    const trimmedName = name.trim();
    if (isHelpOrVersionRequest(args)) return true;
    if (trimmedName.startsWith("[") || isValueExpressionStageName(trimmedName)) return true;
    const canonical = canonicalCmdlet(name);
    if (canonical === "env") {
        if (
            args.some(
                (arg) =>
                    arg.value === "-S" ||
                    arg.value === "--split-string" ||
                    arg.value.startsWith("--split-string="),
            )
        ) {
            return false;
        }
        const nested = envCommand(args);
        return nested ? isQuickCommandName(nested.name, nested.args as Word[]) : true;
    }
    if (canonical === "command") {
        const nested = commandCommand(args);
        return nested ? isQuickCommandName(nested.name, nested.args as Word[]) : true;
    }
    if (canonical === "get-content" && hasParameter(args, ["wait"])) return false;
    if (isCommonQuickCommand(canonical, args)) return true;
    return QUICK_CMDLETS.has(canonical) || WINDOWS_QUICK_EXTERNAL_COMMANDS.has(canonical);
}

export function isQuietSideEffectRef(ref: CommandRef): boolean {
    return QUIET_SIDE_EFFECT_CMDLETS.has(canonicalCmdlet(ref.name));
}
