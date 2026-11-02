import type { WordLike } from "./help.ts";

// Shell options that consume the following word. Long options are listed
// explicitly. Short options that end in `o`/`O` are handled as a cluster so
// forms such as `bash -euo pipefail -c ...` are not mistaken for `-c`.
const SHELL_VALUE_OPTIONS = new Set([
    "--init-file",
    "--rcfile",
    "+o",
    "-O",
    "-o",
]);

function shellOptionValue(value: string): boolean {
    if (SHELL_VALUE_OPTIONS.has(value)) return true;
    return /^-[A-Za-z]*[oO]$/.test(value);
}

function isShellCommandFlag(value: string): boolean {
    return value === "-c" || value === "--command" || /^-[A-Za-z]*c[A-Za-z]*$/.test(value);
}

function isShellStdinFlag(value: string): boolean {
    return value === "-s" || /^-[A-Za-z]*s[A-Za-z]*$/.test(value);
}

// Extract the script passed to `sh -c`, `bash -lc`, `bash -o pipefail -c`,
// etc. The first operand after `-c` is the script. Later operands are `$0`,
// `$1`, ... and must not be folded into the analyzed command.
// Returns undefined for a shell invocation without `-c`.
export function shellCommandArgument(args: readonly WordLike[]): string | undefined {
    for (let i = 0; i < args.length; i += 1) {
        const value = args[i].value;
        if (value === "--") continue;
        if (isShellCommandFlag(value)) {
            const script = args[i + 1]?.value;
            return script?.trim() ? script : undefined;
        }
        if (shellOptionValue(value)) {
            i += 1;
            continue;
        }
        if (value.startsWith("-") && value !== "-") continue;
        break;
    }
    return undefined;
}

// Find the first positional script operand for `bash script.sh`,
// `source script.sh`, or `. script.sh`. Syntax-only `-n` invocations are not
// script execution and are ignored here.
export function shellScriptFile(args: readonly WordLike[]): string | undefined {
    for (let i = 0; i < args.length; i += 1) {
        const value = args[i].value;
        if (value === "--") {
            i += 1;
            continue;
        }
        if (isShellCommandFlag(value) || isShellStdinFlag(value)) return undefined;
        if (value === "-n" || value === "--noexec") return undefined;
        if (shellOptionValue(value)) {
            i += 1;
            continue;
        }
        if (value.startsWith("-") && value !== "-") continue;
        return value === "-" ? undefined : value;
    }
    return undefined;
}

export function hasShellSyntaxCheck(args: readonly WordLike[]): boolean {
    return args.some((arg) => arg.value === "-n" || arg.value === "--noexec");
}

// Return the value of an option, including short-option clusters such as
// `script -qec 'cmd'` and `su -lc 'cmd'`. This is deliberately narrower than a
// full getopt parser: it only handles the option families used by wrappers.
export function optionArgument(
    args: readonly WordLike[],
    names: readonly string[],
): string | undefined {
    const wanted = new Set(names.map((name) => name.toLowerCase()));
    for (let index = 0; index < args.length; index += 1) {
        const value = args[index].value;
        const lower = value.toLowerCase();
        if (wanted.has(lower)) return args[index + 1]?.value;

        for (const name of wanted) {
            if (lower.startsWith(`${name}=`)) return value.slice(name.length + 1);
            if (lower.startsWith(`${name}:`)) return value.slice(name.length + 1);
        }

        if (!/^-[A-Za-z]{1,4}$/.test(value)) continue;
        for (const name of wanted) {
            if (!/^-[A-Za-z]$/.test(name)) continue;
            const position = value.indexOf(name[1]);
            if (position < 1) continue;
            if (position === value.length - 1) return args[index + 1]?.value;
            return value.slice(position + 1);
        }
    }
    return undefined;
}

// Return everything after an option such as `cmd /c` or `pwsh -Command`.
// This is the wrapper counterpart of `shellCommandArgument`: unlike the old
// single-value helper, it keeps all remaining words as one command line.
export function optionRemainder(args: readonly WordLike[], names: readonly string[]): string | undefined {
    const wanted = new Set(names.map((name) => name.toLowerCase()));
    for (let i = 0; i < args.length; i += 1) {
        const value = args[i].value;
        const lower = value.toLowerCase();
        let inline = "";
        let matched = wanted.has(lower);
        if (!matched) {
            for (const name of wanted) {
                if (lower.startsWith(`${name}:`)) {
                    matched = true;
                    inline = value.slice(name.length + 1);
                    break;
                }
                if (lower.startsWith(`${name}=`)) {
                    matched = true;
                    inline = value.slice(name.length + 1);
                    break;
                }
            }
        }
        if (!matched) continue;
        const rest = args.slice(i + 1).map((arg) => arg.value).join(" ");
        const command = [inline, rest].filter(Boolean).join(" ").trim();
        return command || undefined;
    }
    return undefined;
}
