import { SHELLS } from "../common/commands.ts";
import { canonicalCmdlet, parameterName, parameterValue } from "./policy.ts";
import { literalStringValue } from "./script-values.ts";
import type { CommandRef } from "./types.ts";

export function startProcessScriptArgument(ref: CommandRef): { script: string; bash: boolean } | undefined {
    const file =
        parameterValue(ref.args, ["filepath"]) ??
        ref.args.find((arg) => parameterName(arg.value) === undefined && !arg.value.startsWith("-"))?.value;
    const executable = canonicalCmdlet(file ?? "");
    const bash = SHELLS.has(executable);
    const cmd = executable === "cmd";
    if (!bash && !cmd && executable !== "pwsh" && executable !== "powershell") return undefined;

    const index = ref.args.findIndex((arg) => parameterName(arg.value) === "argumentlist");
    if (index < 0) return undefined;
    let raw = ref.args.slice(index + 1).map((arg) => arg.raw).join(" ").trim();
    if (raw.startsWith("@(") && raw.endsWith(")")) raw = raw.slice(2, -1);
    let items = splitPowerShellArguments(raw).map(literalStringValue);
    if (items.length === 1) {
        const expanded = splitArgumentString(items[0]);
        if (expanded.length > 1) items = expanded;
    }
    const commandIndex = items.findIndex((item) =>
        cmd
            ? /^\/[ck]$/i.test(item.trim())
            : /^-(?:command|c|[A-Za-z]*c)$/i.test(item.trim()),
    );
    if (commandIndex < 0 || commandIndex + 1 >= items.length) return undefined;
    const script = items[commandIndex + 1];
    return script.trim() ? { script, bash } : undefined;
}

function splitPowerShellArguments(value: string): string[] {
    const result: string[] = [];
    let start = 0;
    let quote: string | undefined;
    let depth = 0;
    for (let i = 0; i < value.length; i += 1) {
        const ch = value[i];
        if (quote) {
            if (ch === "`" && quote === "\"") i += 1;
            else if (ch === quote) quote = undefined;
            continue;
        }
        if (ch === "'" || ch === "\"") {
            quote = ch;
        } else if (ch === "(" || ch === "[" || ch === "{") {
            depth += 1;
        } else if (ch === ")" || ch === "]" || ch === "}") {
            depth = Math.max(0, depth - 1);
        } else if (ch === "," && depth === 0) {
            result.push(value.slice(start, i).trim());
            start = i + 1;
        }
    }
    result.push(value.slice(start).trim());
    return result.filter(Boolean);
}

// Split a single `Start-Process -ArgumentList "..."` string on whitespace
// while keeping quoted arguments and nested brackets together.
function splitArgumentString(value: string): string[] {
    const result: string[] = [];
    let current = "";
    let quote: string | undefined;
    let depth = 0;
    for (let index = 0; index < value.length; index += 1) {
        const char = value[index];
        if (quote) {
            current += char;
            if (char === "`" && quote === '"') {
                if (index + 1 < value.length) current += value[index + 1];
                index += 1;
            } else if (char === quote) {
                quote = undefined;
            }
            continue;
        }
        if (char === "'" || char === '"') {
            quote = char;
            current += char;
            continue;
        }
        if (char === "(" || char === "[" || char === "{") depth += 1;
        else if (char === ")" || char === "]" || char === "}") depth = Math.max(0, depth - 1);
        if (/\s/.test(char) && depth === 0) {
            if (current) result.push(literalStringValue(current));
            current = "";
            continue;
        }
        current += char;
    }
    if (current) result.push(literalStringValue(current));
    return result;
}
