import type { WordLike } from "./help.ts";

const FIND_EXEC_OPTIONS = new Set(["-exec", "-execdir", "-ok", "-okdir"]);
const FD_EXEC_OPTIONS = new Set(["--exec", "--exec-batch", "-X", "-x"]);
const XARGS_VALUE_OPTIONS = new Set([
    "--arg-file",
    "--delimiter",
    "--eof",
    "--max-args",
    "--max-chars",
    "--max-lines",
    "--max-procs",
    "--replace",
    "-E",
    "-I",
    "-L",
    "-P",
    "-a",
    "-d",
    "-n",
    "-s",
]);

function hasFindExec(args: readonly WordLike[]): boolean {
    return args.some((arg) => FIND_EXEC_OPTIONS.has(arg.value));
}

function hasFdExec(args: readonly WordLike[]): boolean {
    return args.some((arg) => FD_EXEC_OPTIONS.has(arg.value));
}

// Return each command passed to `find -exec`, `-execdir`, `-ok`, or
// `-okdir`. The command ends at `;` or `+`, exactly as find terminates it.
export function findExecCommands<T extends WordLike>(args: readonly T[]): T[][] {
    const commands: T[][] = [];
    for (let index = 0; index < args.length; index += 1) {
        if (!FIND_EXEC_OPTIONS.has(args[index].value)) continue;
        const command: T[] = [];
        for (index += 1; index < args.length; index += 1) {
            const value = args[index].value;
            if (value === ";" || value === "+" || value === "\\;") break;
            command.push(args[index]);
        }
        if (command.length > 0) commands.push(command);
    }
    return commands;
}

// `fd -x` and `-X` consume the rest of the argument list as the command and
// its arguments. `fd` replaces `{}` with paths but the command text itself is
// still useful to the shell analyzer.
export function fdExecCommands<T extends WordLike>(args: readonly T[]): T[][] {
    const commands: T[][] = [];
    for (let index = 0; index < args.length; index += 1) {
        if (!FD_EXEC_OPTIONS.has(args[index].value)) continue;
        const command: T[] = [];
        for (index += 1; index < args.length && !FD_EXEC_OPTIONS.has(args[index].value); index += 1) {
            command.push(args[index]);
        }
        index -= 1;
        if (command.length > 0) commands.push(command);
    }
    return commands;
}

// Return the command executed by xargs after its own options. Undefined means
// xargs was invoked without a command (its default is echo).
export function xargsCommand<T extends WordLike>(args: readonly T[]): T[] | undefined {
    let index = 0;
    while (index < args.length) {
        const value = args[index].value;
        if (value === "--") {
            index += 1;
            break;
        }
        if (!value.startsWith("-") || value === "-") break;
        index += 1;
        if (XARGS_VALUE_OPTIONS.has(value) && index < args.length) index += 1;
    }
    return index < args.length ? args.slice(index) : undefined;
}

// A command is a potentially long producer when it runs another command on
// behalf of the caller, even if its own query is read-only.
export function hasExecutionOption(name: string, args: readonly WordLike[]): boolean {
    if (name === "find") return hasFindExec(args);
    if (name === "fd") return hasFdExec(args);
    return false;
}

// Reconstruct command text for a nested shell. Raw words preserve quoting when
// the source language has it. Decoded values are the fallback.
export function commandText(args: readonly WordLike[]): string {
    return args.map((arg) => arg.raw ?? arg.value).join(" ").trim();
}
