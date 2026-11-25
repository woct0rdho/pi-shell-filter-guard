import { MAX_NESTING_DEPTH, SHELLS, isCommonQuickCommand } from "../common/commands.ts";
import {
    bashWrapperInvocation,
    isBashScriptWrapper,
    type BashWrapperInvocation,
} from "../common/bash-wrappers.ts";
import { fdExecCommands, findExecCommands, xargsCommand } from "../common/command-runners.ts";
import { optionValue } from "../common/remote.ts";
import { optionRemainder, shellScriptFile } from "../common/shell-options.ts";
import { decodePowerShellEncodedCommand, isContainerCommand, trapPayload } from "../common/wrappers.ts";
import { readLocalScript } from "../common/script-file.ts";
import { baseName } from "../common/text.ts";
import { skipOptions } from "./commands.ts";
import { ENV_VALUE_OPTIONS, PERF_SUBCOMMAND_VALUE_OPTIONS, PERF_VALUE_OPTIONS } from "./wrapper-options.ts";
import { launcherWords } from "./launchers.ts";
import { COMMAND_QUERY_TOOLS, SHELL_KEYWORDS } from "./constants.ts";
import { isAssignment, type Word } from "./tokenizer.ts";
import type { AnalyzeContext, CommandRef } from "./types.ts";
import { resolveBashWord } from "./variables.ts";

export type BashWrapperHooks = {
    analyzeBash: (script: string, label: string, context: AnalyzeContext, stdinPiped: boolean, remote?: boolean) => void;
    analyzePowerShell: (script: string, label: string, context: AnalyzeContext) => void;
    analyzePowerShellFile: (file: string, label: string, context: AnalyzeContext) => void;
    analyzeBashFile: (file: string, label: string, context: AnalyzeContext) => void;
    riskBash: (script: string, context: AnalyzeContext) => boolean;
    riskPowerShell: (script: string, context: AnalyzeContext) => boolean;
    riskPowerShellFile: (file: string, context: AnalyzeContext) => boolean;
};

function wrapperRef(
    name: string,
    args: Word[],
    script: string,
    context: AnalyzeContext,
    hooks: BashWrapperHooks,
): CommandRef {
    return { name, args, quick: !hooks.riskBash(script, context) };
}

function remoteContext(context: AnalyzeContext): AnalyzeContext {
    return { ...context, remote: true };
}

function powershellWrapperRef(
    name: string,
    args: Word[],
    script: string,
    context: AnalyzeContext,
    hooks: BashWrapperHooks,
): CommandRef {
    return { name, args, quick: !hooks.riskPowerShell(script, context) };
}

function bashScriptWrapperRef(
    name: string,
    args: Word[],
    invocation: BashWrapperInvocation,
    context: AnalyzeContext,
    hooks: BashWrapperHooks,
): CommandRef {
    const script = invocation.script ? resolveBashWord(invocation.script, context.variables) : "";
    if (script) hooks.analyzeBash(script, invocation.label, context, false, invocation.remote);
    const riskContext = invocation.remote ? remoteContext(context) : context;
    const quick = isCommonQuickCommand(name, args) || !hooks.riskBash(script, riskContext);
    return { name, args, quick };
}


export function unwrapCommandWords(
    words: Word[],
    stdinPiped: boolean,
    context: AnalyzeContext,
    recursion: number,
    hooks: BashWrapperHooks,
): CommandRef[] {
    const unwrap = (nextWords: Word[], nextStdin: boolean, nextRecursion: number): CommandRef[] =>
        unwrapCommandWords(nextWords, nextStdin, context, nextRecursion, hooks);

    if (recursion > MAX_NESTING_DEPTH || words.length === 0) return [];
    let rest = words;

    while (rest.length > 0 && (rest[0].value === "!" || isAssignment(rest[0].value))) {
        rest = rest.slice(1);
    }
    if (rest.length === 0) return [];

    if (rest[0].value.startsWith("$(")) return [];
    const name = baseName(resolveBashWord(rest[0].value, context.variables));
    const args = rest.slice(1);

    if (SHELL_KEYWORDS.has(name)) return [];
    if (COMMAND_QUERY_TOOLS.has(name)) return [];
    if (name === "command" && args.some((arg) => arg.value === "-v" || arg.value === "-V")) return [];

    const launcher = launcherWords(name, args);
    if (launcher !== undefined) return unwrap(launcher, stdinPiped, recursion + 1);

    if (isBashScriptWrapper(name)) {
        const invocation = bashWrapperInvocation(name, args);
        if (!invocation) return [];
        return [bashScriptWrapperRef(name, args, invocation, context, hooks)];
    }

    if (isContainerCommand(name)) {
        const invocation = bashWrapperInvocation(name, args);
        if (invocation) return [bashScriptWrapperRef(name, args, invocation, context, hooks)];
    }

    if (name === "trap") {
        const payload = trapPayload(args);
        if (!payload) return [];
        hooks.analyzeBash(payload.script, payload.label, context, false);
        return [wrapperRef(name, args, payload.script, context, hooks)];
    }

    if (name === "cmd" || name === "cmd.exe") {
        const script = optionRemainder(args, ["/c", "/k"]);
        if (!script) return [];
        const resolved = resolveBashWord(script, context.variables);
        hooks.analyzePowerShell(resolved, "cmd /c", context);
        return [powershellWrapperRef(name, args, resolved, context, hooks)];
    }

    if (name === "powershell" || name === "powershell.exe" || name === "pwsh" || name === "pwsh.exe") {
        const encoded = optionValue(args, ["-e", "-ec", "-encodedcommand"]);
        const decoded = decodePowerShellEncodedCommand(encoded);
        if (decoded) {
            hooks.analyzePowerShell(decoded, `${name} -EncodedCommand`, context);
            return [powershellWrapperRef(name, args, decoded, context, hooks)];
        }
        const script = optionRemainder(args, ["-c", "-command", "c", "command"]);
        if (script) {
            const resolved = resolveBashWord(script, context.variables);
            hooks.analyzePowerShell(resolved, `${name} -Command`, context);
            return [powershellWrapperRef(name, args, resolved, context, hooks)];
        }
        const file = resolveBashWord(
            optionValue(args, ["-f", "-file"]) ??
                args.find((arg) => !arg.value.startsWith("-"))?.value ?? "",
            context.variables,
        );
        hooks.analyzePowerShellFile(file, `${name} -File`, context);
        const content = readLocalScript(file, context.cwd);
        return [{
            name,
            args,
            ...(content === undefined ? {} : { quick: !hooks.riskPowerShell(content, context) }),
        }];
    }

    if (["command", "builtin", "exec", "nohup", "setsid", "unbuffer", "eatmydata", "fakeroot"].includes(name)) {
        return unwrap(skipOptions(args), stdinPiped, recursion + 1);
    }

    if (name === "env") {
        const split = optionValue(args, ["-S", "--split-string"]);
        if (split) {
            const script = resolveBashWord(split, context.variables);
            hooks.analyzeBash(script, "env -S", context, stdinPiped || context.stdinPiped);
            return [wrapperRef(name, args, script, context, hooks)];
        }
        let next = skipOptions(
            args,
            ENV_VALUE_OPTIONS,
        );
        while (next.length > 0 && isAssignment(next[0].value)) next = next.slice(1);
        return unwrap(next, stdinPiped, recursion + 1);
    }

    if (name === "nice") {
        let next = args;
        while (next.length > 0) {
            if (next[0].value === "-n" || next[0].value === "--adjustment") {
                next = next.slice(2);
            } else if (next[0].value.startsWith("-n") && next[0].value.length > 2) {
                next = next.slice(1);
            } else if (/^-\d+$/.test(next[0].value) || next[0].value.startsWith("--")) {
                next = next.slice(1);
            } else {
                break;
            }
        }
        return unwrap(next, stdinPiped, recursion + 1);
    }

    if (name === "perf") {
        let next = skipOptions(
            args,
            PERF_VALUE_OPTIONS,
        );
        const subcommand = next[0]?.value;
        if (subcommand && ["record", "stat", "top", "trace", "probe"].includes(subcommand)) {
            next = skipOptions(
                next.slice(1),
                PERF_SUBCOMMAND_VALUE_OPTIONS,
            );
        }
        return unwrap(next, stdinPiped, recursion + 1);
    }

    if (name === "heavy-run") {
        let next = skipOptions(args);
        if (next.length > 0 && next[0].value === "status") return [];
        return unwrap(next, stdinPiped, recursion + 1);
    }

    if (name === "xargs") {
        const next = xargsCommand(args);
        if (!next) return [];
        return unwrap(next, stdinPiped, recursion + 1);
    }

    if (name === "find") {
        // Keep `find` itself so pipeline-producer checks recognize it as a
        // read-only query. Each -exec target is classified separately.
        const refs: CommandRef[] = [{ name, args }];
        for (const execWords of findExecCommands(args)) {
            refs.push(...unwrap(execWords, false, recursion + 1));
        }
        return refs;
    }

    if (name === "fd") {
        const refs: CommandRef[] = [{ name, args }];
        for (const execWords of fdExecCommands(args)) {
            refs.push(...unwrap(execWords, false, recursion + 1));
        }
        return refs;
    }

    if (name === "source" || name === ".") {
        const file = shellScriptFile(args);
        if (file) {
            const resolved = resolveBashWord(file, context.variables);
            hooks.analyzeBashFile(resolved, name, context);
            const content = context.remote ? undefined : readLocalScript(resolved, context.cwd);
            return [{
                name,
                args,
                ...(content === undefined ? {} : { quick: !hooks.riskBash(content, context) }),
            }];
        }
        return [{ name, args }];
    }

    if (SHELLS.has(name)) {
        const invocation = bashWrapperInvocation(name, args);
        if (invocation?.script) {
            const script = resolveBashWord(invocation.script, context.variables);
            hooks.analyzeBash(
                script,
                invocation.label,
                context,
                context.stdinPiped || stdinPiped,
            );
            return [wrapperRef(name, args, script, context, hooks)];
        }
        if (invocation?.file) {
            const file = resolveBashWord(invocation.file, context.variables);
            hooks.analyzeBashFile(file, invocation.label, context);
            const content = readLocalScript(file, context.cwd);
            if (content !== undefined) {
                return [{ name, args, quick: !hooks.riskBash(content, context) }];
            }
        }
        return [{ name, args }];
    }

    if (name === "eval") {
        const script = args.map((arg) => resolveBashWord(arg.value, context.variables)).join(" ");
        if (!script.trim()) return [];
        hooks.analyzeBash(script, "eval", context, context.stdinPiped || stdinPiped);
        return [wrapperRef(name, args, script, context, hooks)];
    }

    return [{ name, args }];
}
