import { commandText, fdExecCommands, findExecCommands, xargsCommand } from "../common/command-runners.ts";
import { SHELLS } from "../common/commands.ts";
import { addFinding } from "../common/findings.ts";
import { readLocalScript } from "../common/script-file.ts";
import { baseName } from "../common/text.ts";
import { shellCommandArgument, shellScriptFile } from "../common/shell-options.ts";
import { sshCommandArgument } from "../common/remote.ts";
import {
    adbShellPayload,
    containerExecPayload,
    decodePowerShellEncodedCommand,
    runuserPayload,
    scriptPayload,
    suPayload,
    systemdRunPayload,
    tmuxPayload,
} from "../common/wrappers.ts";
import { evaluateBashCommand } from "../bash/guard.ts";
import {
    canonicalCmdlet,
    commandArgument,
    makeSource,
    parameterName,
    parameterValue,
    switchArgument,
} from "./policy.ts";
import { hereStringBody } from "./lex.ts";
import { readWord } from "./tokenizer.ts";
import { fileReadExpression } from "./files.ts";
import { resolveVariableValue, sourceCommandInfo } from "./variables.ts";
import { analyzeCommand } from "./analyzer.ts";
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

export function literalStringValue(value: string): string {
    const parsed = readWord(value, 0, []);
    return parsed.end === value.length ? parsed.value : value;
}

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

export function analyzeBashPayload(script: string | undefined, source: string, context: AnalyzeContext): void {
    if (!script || !script.trim()) return;
    const label = makeSource(context.source, source);
    const decision = evaluateBashCommand(script, undefined, context.config, context.cwd, label, context.depth + 1);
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

    if (canonical === "invoke-expression") {
        const script = commandArgument(ref.args, ["command"]) ??
            ref.args.filter((arg) => parameterName(arg.value) === undefined).map((arg) => arg.value).join(" ");
        const resolved = script ? resolveScriptValue(script, context) : undefined;
        analyzeScriptArgument(resolved ?? script, "Invoke-Expression", context, true);
        return;
    }

    if (canonical === "adb") {
        const payload = adbShellPayload(ref.args);
        if (payload) analyzeBashPayload(payload.script, payload.label, context);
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

    if (canonical === "su" || canonical === "runuser") {
        const payload = canonical === "su" ? suPayload(ref.args) : runuserPayload(ref.args);
        if (payload) analyzeBashPayload(payload.script, payload.label, context);
        return;
    }

    if (canonical === "script") {
        const payload = scriptPayload(ref.args);
        if (payload) analyzeBashPayload(payload.script, payload.label, context);
        return;
    }

    if (canonical === "systemd-run") {
        const payload = systemdRunPayload(ref.args);
        if (payload) analyzeBashPayload(payload.script, payload.label, context);
        return;
    }

    if (canonical === "tmux") {
        const payload = tmuxPayload(ref.args);
        if (payload) analyzeBashPayload(payload.script, payload.label, context);
        return;
    }

    if (["docker", "kubectl", "nerdctl", "podman"].includes(canonical)) {
        const payload = containerExecPayload(canonical, ref.args);
        if (payload) analyzeScriptArgument(payload.script, payload.label, context);
        return;
    }

    if (canonical === "pwsh" || canonical === "powershell") {
        const encoded = parameterValue(ref.args, ["encodedcommand", "e", "ec"]);
        const decoded = decodePowerShellEncodedCommand(encoded);
        if (decoded) {
            analyzeScriptArgument(decoded, "pwsh -EncodedCommand", context);
            return;
        }
        const command = commandArgument(ref.args, ["command", "c"]);
        if (command) {
            analyzeScriptArgument(command, "pwsh -Command", context);
            return;
        }
        const file = parameterValue(ref.args, ["file"]) ??
            ref.args.find((arg) => parameterName(arg.value) === undefined && /\.ps1$/i.test(arg.value))?.value;
        analyzePowerShellFile(file ? resolveScriptText(file, context) : undefined, "pwsh -File", context);
        return;
    }

    if (canonical === "cmd") {
        analyzeScriptArgument(switchArgument(ref.args, ["/c", "/k"]), "cmd /c", context);
        return;
    }

    if (canonical === "ssh") {
        const script = sshCommandArgument(ref.args);
        analyzeBashPayload(script ? resolveScriptText(script, context) : undefined, "ssh remote command", context);
        return;
    }

    if (canonical === "wsl") {
        const shellIndex = ref.args.findIndex((arg) => SHELLS.has(canonicalCmdlet(baseName(arg.value))));
        if (shellIndex >= 0) {
            const shellName = canonicalCmdlet(baseName(ref.args[shellIndex].value));
            const shellArgs = ref.args.slice(shellIndex + 1);
            const script = shellCommandArgument(shellArgs);
            if (script) {
                analyzeBashPayload(resolveScriptText(script, context), `${shellName} -c via wsl`, context);
            } else {
                analyzeBashFile(shellScriptFile(shellArgs), `${shellName} script via wsl`, context);
            }
        }
        return;
    }

    if (SHELLS.has(canonical)) {
        const script = shellCommandArgument(ref.args);
        if (script) {
            analyzeBashPayload(resolveScriptText(script, context), `${canonical} -c`, context);
        } else {
            analyzeBashFile(shellScriptFile(ref.args), `${canonical} script`, context);
        }
    }
}
