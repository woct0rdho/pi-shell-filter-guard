import type { WordLike } from "./help.ts";

const SSH_VALUE_OPTIONS = new Set([
    "-B",
    "-D",
    "-E",
    "-F",
    "-I",
    "-J",
    "-L",
    "-O",
    "-Q",
    "-R",
    "-S",
    "-W",
    "-b",
    "-c",
    "-e",
    "-i",
    "-l",
    "-m",
    "-o",
    "-p",
    "-w",
]);

// Extract the remote command from an `ssh` argument list. Options before the
// host are skipped. The first non-option is the destination and the remainder
// is the command passed to the remote shell. Returns undefined for an
// interactive ssh session or a help/version invocation.
export function sshCommandArgument(args: readonly WordLike[]): string | undefined {
    let index = 0;
    while (index < args.length) {
        const value = args[index].value;
        if (value === "--") {
            index += 1;
            break;
        }
        if (!value.startsWith("-") || value === "-") break;
        index += 1;
        if (SSH_VALUE_OPTIONS.has(value) && index < args.length) index += 1;
    }
    if (index >= args.length) return undefined;
    index += 1; // destination host
    if (index >= args.length) return undefined;
    const command = args.slice(index).map((arg) => arg.value).join(" ").trim();
    return command || undefined;
}

// Return the value that follows one of the named options. Used for wrappers
// such as `pwsh -Command` and `cmd /c`. The option matching is exact
// (case-insensitive), not PowerShell parameter-prefix matching.
export function optionValue(args: readonly WordLike[], names: readonly string[]): string | undefined {
    const wanted = new Set(names.map((name) => name.toLowerCase()));
    for (let i = 0; i < args.length; i += 1) {
        const value = args[i].value;
        const lower = value.toLowerCase();
        if (wanted.has(lower) && i + 1 < args.length) return args[i + 1].value;
        for (const name of wanted) {
            const prefix = `${name}:`;
            if (lower.startsWith(prefix)) return value.slice(name.length + 1);
            const equals = `${name}=`;
            if (lower.startsWith(equals)) return value.slice(name.length + 1);
        }
    }
    return undefined;
}
