import type { WordLike } from "./help.ts";
import { optionArgument } from "./shell-options.ts";
import { baseName } from "./text.ts";

export type ShellLanguage = "bash" | "powershell";

export type ShellPayload = {
    script: string;
    language: ShellLanguage;
    label: string;
};

const ADB_VALUE_OPTIONS = new Set(["-H", "-L", "-P", "-s"]);

function joinedWords(args: readonly WordLike[], start: number): string | undefined {
    const words = args.slice(start).map((arg) => arg.value);
    if (words[0] === "--") words.shift();
    const script = words.join(" ").trim();
    return script || undefined;
}

type NestedCommand = {
    name: string;
    args: WordLike[];
};

const ENV_VALUE_OPTIONS = new Set(["--chdir", "--split-string", "--unset", "-C", "-S", "-u"]);

// Return the command after `env` and its options/assignments. Undefined means
// either there is no nested command or the form cannot be interpreted safely
// (for example `env -S` with an opaque command string).
export function envCommand(args: readonly WordLike[]): NestedCommand | undefined {
    let index = 0;
    while (index < args.length) {
        const value = args[index].value;
        if (value === "--") {
            index += 1;
            break;
        }
        if (value === "-S" || value === "--split-string" || value.startsWith("--split-string=")) {
            return undefined;
        }
        if (value.startsWith("--")) {
            const option = value.includes("=") ? value.slice(0, value.indexOf("=")) : value;
            index += 1;
            if (ENV_VALUE_OPTIONS.has(option) && !value.includes("=") && index < args.length) index += 1;
            continue;
        }
        if (value.startsWith("-") && value !== "-") {
            index += 1;
            if (ENV_VALUE_OPTIONS.has(value) && index < args.length) index += 1;
            continue;
        }
        break;
    }
    while (index < args.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(args[index].value)) index += 1;
    if (index >= args.length) return undefined;
    return { name: args[index].value, args: args.slice(index + 1) };
}

// Return the command after the `command` builtin. `command -v`/`-V` are
// queries, not execution, so they intentionally return undefined.
export function commandCommand(args: readonly WordLike[]): NestedCommand | undefined {
    let index = 0;
    while (index < args.length) {
        const value = args[index].value;
        if (value === "--") {
            index += 1;
            break;
        }
        if (value === "-v" || value === "-V" || value.startsWith("-v") || value.startsWith("-V")) {
            return undefined;
        }
        if (value.startsWith("-") && value !== "-") {
            index += 1;
            continue;
        }
        break;
    }
    if (index >= args.length) return undefined;
    return { name: args[index].value, args: args.slice(index + 1) };
}

function adbSubcommandIndex(args: readonly WordLike[]): number {
    let index = 0;
    while (index < args.length) {
        const value = args[index].value;
        if (value === "--") {
            index += 1;
            break;
        }
        if (!value.startsWith("-") || value === "-") break;
        index += 1;
        if (ADB_VALUE_OPTIONS.has(value) && index < args.length) index += 1;
    }
    return index;
}

// `adb shell`, `adb exec-out`, and `adb exec-in` all run a command through
// the Android shell. The payload is POSIX-shell-like, so the Bash analyzer is
// the closest available parser.
export function adbShellPayload(args: readonly WordLike[]): ShellPayload | undefined {
    const index = adbSubcommandIndex(args);
    const subcommand = args[index]?.value.toLowerCase();
    if (subcommand !== "shell" && subcommand !== "exec-out" && subcommand !== "exec-in") {
        return undefined;
    }
    const script = joinedWords(args, index + 1);
    return script ? { script, language: "bash", label: `adb ${subcommand}` } : undefined;
}

function suLikePayload(args: readonly WordLike[], label: string): ShellPayload | undefined {
    const script = optionArgument(args, ["-c", "--command"]);
    if (script) return { script, language: "bash", label };
    const separator = args.findIndex((arg) => arg.value === "--");
    if (separator < 0) return undefined;
    const command = joinedWords(args, separator + 1);
    return command ? { script: command, language: "bash", label } : undefined;
}

export function suPayload(args: readonly WordLike[]): ShellPayload | undefined {
    return suLikePayload(args, "su -c");
}

export function runuserPayload(args: readonly WordLike[]): ShellPayload | undefined {
    return suLikePayload(args, "runuser -c");
}

export function scriptPayload(args: readonly WordLike[]): ShellPayload | undefined {
    const script = optionArgument(args, ["-c", "--command"]);
    return script ? { script, language: "bash", label: "script -c" } : undefined;
}

// `systemd-run [options] -- command ...` is the unambiguous form. Without the
// separator, systemd-run options can consume the command name, so leave that
// case alone rather than guessing.
export function systemdRunPayload(args: readonly WordLike[]): ShellPayload | undefined {
    const index = args.findIndex((arg) => arg.value === "--");
    if (index < 0) return undefined;
    const script = joinedWords(args, index + 1);
    return script ? { script, language: "bash", label: "systemd-run" } : undefined;
}

const TMUX_VALUE_OPTIONS = new Set(["-c", "-e", "-n", "-s", "-t", "-x", "-y"]);

export function tmuxPayload(args: readonly WordLike[]): ShellPayload | undefined {
    const subcommand = args[0]?.value.toLowerCase();
    if (subcommand !== "new" && subcommand !== "new-session") return undefined;
    let index = 1;
    while (index < args.length) {
        const value = args[index].value;
        if (value === "--") {
            index += 1;
            break;
        }
        if (!value.startsWith("-") || value === "-") break;
        index += 1;
        if (TMUX_VALUE_OPTIONS.has(value) && index < args.length) index += 1;
    }
    const script = args.slice(index).map((arg) => arg.value).join(" ").trim();
    return script ? { script, language: "bash", label: "tmux new-session" } : undefined;
}

// Bash trap actions are shell code. Ignore options and empty actions. The
// first remaining word is the action and the rest are signal names.
export function trapPayload(args: readonly WordLike[]): ShellPayload | undefined {
    let index = 0;
    while (index < args.length && args[index].value.startsWith("-")) index += 1;
    const script = args[index]?.value;
    return script?.trim() ? { script, language: "bash", label: "trap" } : undefined;
}

const CONTAINER_COMMANDS = new Set(["docker", "kubectl", "nerdctl", "podman"]);

export function isContainerCommand(name: string): boolean {
    return CONTAINER_COMMANDS.has(baseName(name).toLowerCase().replace(/\.(?:exe|com|bat|cmd)$/, ""));
}

const CONTAINER_GLOBAL_VALUE_OPTIONS = new Set([
    "--config",
    "--context",
    "--host",
    "--log-level",
    "--tlscacert",
    "--tlscert",
    "--tlskey",
    "-H",
    "-c",
    "-l",
]);

const CONTAINER_EXEC_VALUE_OPTIONS = new Set([
    "--container",
    "--detach-keys",
    "--env",
    "--env-file",
    "--namespace",
    "--pod-running-timeout",
    "--user",
    "--workdir",
    "-c",
    "-e",
    "-n",
    "-u",
    "-w",
]);

function skipContainerOptions(
    args: readonly WordLike[],
    start: number,
    valueOptions: Set<string>,
): number {
    let index = start;
    while (index < args.length) {
        const value = args[index].value;
        if (value === "--") return index + 1;
        if (!value.startsWith("-") || value === "-") return index;
        index += 1;
        const option = value.includes("=") ? value.slice(0, value.indexOf("=")) : value;
        if (valueOptions.has(option) && !value.includes("=") && index < args.length) index += 1;
    }
    return index;
}

// Return the command after `docker exec`, `podman exec`, `nerdctl exec`, or
// `kubectl exec`. Global options before the subcommand and exec options before
// the container/pod are skipped. The command itself is returned as written so
// the target-language guard can inspect its shell/cmd/pwsh wrapper.
export function containerExecPayload(name: string, args: readonly WordLike[]): ShellPayload | undefined {
    const command = baseName(name).toLowerCase().replace(/\.(?:exe|com|bat|cmd)$/, "");
    if (!isContainerCommand(command)) return undefined;

    let index = skipContainerOptions(args, 0, CONTAINER_GLOBAL_VALUE_OPTIONS);
    if (args[index]?.value.toLowerCase() !== "exec") return undefined;
    index += 1;
    index = skipContainerOptions(args, index, CONTAINER_EXEC_VALUE_OPTIONS);
    if (index >= args.length) return undefined;

    // The first remaining operand is the container/pod. Everything after it is
    // the command. A literal `--` separator is optional for docker/podman and
    // common for kubectl.
    index += 1;
    if (args[index]?.value === "--") index += 1;
    const script = args.slice(index).map((arg) => arg.raw ?? arg.value).join(" ").trim();
    return script ? { script, language: "bash", label: `${command} exec` } : undefined;
}

export function decodePowerShellEncodedCommand(value: string | undefined): string | undefined {
    if (!value) return undefined;
    try {
        return Buffer.from(value, "base64").toString("utf16le") || undefined;
    } catch {
        return undefined;
    }
}
