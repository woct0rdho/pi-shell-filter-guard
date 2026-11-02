import { MAX_NESTING_DEPTH, SHELLS } from "../common/commands.ts";
import { fdExecCommands, findExecCommands, xargsCommand } from "../common/command-runners.ts";
import { optionValue, sshCommandArgument } from "../common/remote.ts";
import { hasShellSyntaxCheck, optionRemainder, shellCommandArgument, shellScriptFile } from "../common/shell-options.ts";
import {
    adbShellPayload,
    containerExecPayload,
    decodePowerShellEncodedCommand,
    runuserPayload,
    scriptPayload,
    suPayload,
    systemdRunPayload,
    tmuxPayload,
    trapPayload,
} from "../common/wrappers.ts";
import { readLocalScript } from "../common/script-file.ts";
import { baseName } from "../common/text.ts";
import { skipOptions } from "./commands.ts";
import { COMMAND_QUERY_TOOLS, SHELL_KEYWORDS } from "./constants.ts";
import { isAssignment, type Word } from "./tokenizer.ts";
import type { AnalyzeContext, CommandRef } from "./types.ts";
import { resolveBashWord } from "./variables.ts";

export type BashWrapperHooks = {
    analyzeBash: (script: string, label: string, context: AnalyzeContext, stdinPiped: boolean) => void;
    analyzePowerShell: (script: string, label: string, context: AnalyzeContext) => void;
    analyzePowerShellFile: (file: string, label: string, context: AnalyzeContext) => void;
    analyzeBashFile: (file: string, label: string, context: AnalyzeContext) => void;
    riskBash: (script: string, context: AnalyzeContext) => boolean;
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

    const name = baseName(resolveBashWord(rest[0].value, context.variables));
    const args = rest.slice(1);

    if (SHELL_KEYWORDS.has(name)) return [];
    if (COMMAND_QUERY_TOOLS.has(name)) return [];
    if (name === "command" && args.some((arg) => arg.value === "-v" || arg.value === "-V")) return [];

    if (name === "time") {
        return unwrap(
            skipOptions(rest.slice(1), new Set(["--format", "--output", "-f", "-o"])),
            stdinPiped,
            recursion + 1,
        );
    }

    if (name === "ssh" || name === "ssh.exe") {
        const script = sshCommandArgument(args);
        if (!script) return [];
        const resolved = resolveBashWord(script, context.variables);
        hooks.analyzeBash(resolved, "ssh", context, false);
        return [wrapperRef(name, args, resolved, context, hooks)];
    }

    if (name === "adb" || name === "adb.exe") {
        const payload = adbShellPayload(args);
        if (!payload) return [];
        hooks.analyzeBash(payload.script, payload.label, context, false);
        return [{ name, args }];
    }

    if (name === "su" || name === "runuser") {
        const payload = name === "su" ? suPayload(args) : runuserPayload(args);
        if (!payload) return [];
        hooks.analyzeBash(payload.script, payload.label, context, false);
        return [wrapperRef(name, args, payload.script, context, hooks)];
    }

    if (name === "script") {
        const payload = scriptPayload(args);
        if (!payload) return [];
        hooks.analyzeBash(payload.script, payload.label, context, false);
        return [wrapperRef(name, args, payload.script, context, hooks)];
    }

    if (name === "systemd-run") {
        const payload = systemdRunPayload(args);
        if (!payload) return [];
        hooks.analyzeBash(payload.script, payload.label, context, false);
        return [wrapperRef(name, args, payload.script, context, hooks)];
    }

    if (name === "trap") {
        const payload = trapPayload(args);
        if (!payload) return [];
        hooks.analyzeBash(payload.script, payload.label, context, false);
        return [wrapperRef(name, args, payload.script, context, hooks)];
    }

    if (name === "tmux") {
        const payload = tmuxPayload(args);
        if (!payload) return [];
        hooks.analyzeBash(payload.script, payload.label, context, false);
        return [wrapperRef(name, args, payload.script, context, hooks)];
    }

    if (["docker", "docker.exe", "kubectl", "kubectl.exe", "nerdctl", "nerdctl.exe", "podman", "podman.exe"].includes(name)) {
        const payload = containerExecPayload(name, args);
        if (payload) {
            hooks.analyzeBash(payload.script, payload.label, context, false);
            return [wrapperRef(name, args, payload.script, context, hooks)];
        }
    }

    if (name === "cmd" || name === "cmd.exe") {
        const script = optionRemainder(args, ["/c", "/k"]);
        if (script) {
            hooks.analyzePowerShell(resolveBashWord(script, context.variables), "cmd /c", context);
        }
        return [];
    }

    if (name === "powershell" || name === "powershell.exe" || name === "pwsh" || name === "pwsh.exe") {
        const encoded = optionValue(args, ["-e", "-ec", "-encodedcommand"]);
        const decoded = decodePowerShellEncodedCommand(encoded);
        if (decoded) {
            hooks.analyzePowerShell(decoded, `${name} -EncodedCommand`, context);
            return [];
        }
        const script = optionRemainder(args, ["-c", "-command", "c", "command"]);
        if (script) {
            hooks.analyzePowerShell(resolveBashWord(script, context.variables), `${name} -Command`, context);
            return [];
        }
        const file = resolveBashWord(
            optionValue(args, ["-f", "-file"]) ??
                args.find((arg) => !arg.value.startsWith("-"))?.value ?? "",
            context.variables,
        );
        hooks.analyzePowerShellFile(file, `${name} -File`, context);
        return [];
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
            new Set(["--chdir", "--split-string", "--unset", "-C", "-S", "-u"]),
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

    if (name === "ionice") {
        const next = skipOptions(args, new Set(["--class", "--classdata", "--pid", "-c", "-n", "-p"]));
        return unwrap(next, stdinPiped, recursion + 1);
    }

    if (name === "stdbuf") {
        const next = skipOptions(args, new Set(["--error", "--input", "--output", "-e", "-i", "-o"]));
        return unwrap(next, stdinPiped, recursion + 1);
    }

    if (name === "timeout" || name === "gtimeout") {
        let next = skipOptions(
            args,
            new Set(["--foreground", "--kill-after", "--preserve-status", "--signal", "-k", "-s"]),
        );
        if (next.length > 0) next = next.slice(1); // duration
        return unwrap(next, stdinPiped, recursion + 1);
    }

    if (name === "taskset") {
        const next = skipOptions(args, new Set(["--cpu-list", "--pid", "-c", "-p"]));
        return unwrap(next, stdinPiped, recursion + 1);
    }

    if (name === "numactl") {
        const next = skipOptions(
            args,
            new Set([
                "--bind",
                "--interleave",
                "--membind",
                "--offset",
                "--physcpubind",
                "--preferred",
                "--show",
            ]),
        );
        return unwrap(next, stdinPiped, recursion + 1);
    }

    if (name === "setpriv") {
        const next = skipOptions(
            args,
            new Set([
                "--bounding-set",
                "--inh-caps",
                "--init-groups",
                "--keep-groups",
                "--landlock-access",
                "--no-new-privs",
                "--reuid",
                "--regid",
                "--ruid",
                "--rgid",
                "--securebits",
                "--selinux-label",
            ]),
        );
        return unwrap(next, stdinPiped, recursion + 1);
    }

    if (name === "perf") {
        let next = skipOptions(
            args,
            new Set([
                "--cgroup",
                "--cpu",
                "--event",
                "--filter",
                "--output",
                "--pid",
                "--tid",
                "--uid",
                "-C",
                "-E",
                "-e",
                "-F",
                "-G",
                "-M",
                "-o",
                "-p",
                "-t",
            ]),
        );
        const subcommand = next[0]?.value;
        if (subcommand && ["record", "stat", "top", "trace", "probe"].includes(subcommand)) {
            next = skipOptions(
                next.slice(1),
                new Set([
                    "--call-graph",
                    "--count",
                    "--delay",
                    "--event",
                    "--filter",
                    "--freq",
                    "--interval",
                    "--output",
                    "--pid",
                    "--tid",
                    "--timeout",
                    "-C",
                    "-E",
                    "-e",
                    "-F",
                    "-g",
                    "-o",
                    "-p",
                    "-t",
                ]),
            );
        }
        return unwrap(next, stdinPiped, recursion + 1);
    }

    if (["sudo", "doas", "pkexec"].includes(name)) {
        const next = skipOptions(
            args,
            new Set([
                "--close-from",
                "--command-timeout",
                "--group",
                "--host",
                "--other-user",
                "--prompt",
                "--role",
                "--type",
                "--user",
                "-C",
                "-T",
                "-U",
                "-g",
                "-h",
                "-p",
                "-r",
                "-t",
                "-u",
            ]),
        );
        return unwrap(next, stdinPiped, recursion + 1);
    }

    if (name === "xvfb-run") {
        const next = skipOptions(
            args,
            new Set(["--auth-file", "--error-file", "--server-args", "--server-num", "--wait", "--xauth-protocol", "-e", "-f", "-n", "-p", "-s", "-w"]),
        );
        return unwrap(next, stdinPiped, recursion + 1);
    }

    if (name === "heavy-run") {
        let next = skipOptions(args);
        if (next.length > 0 && next[0].value === "status") return [];
        return unwrap(next, stdinPiped, recursion + 1);
    }

    if (name === "busybox" || name === "toybox") {
        return unwrap(args, stdinPiped, recursion + 1);
    }

    if (name === "flock") {
        let next = skipOptions(args, new Set(["--close", "--conflict-exit-code", "--no-fork", "--timeout", "-E", "-F", "-o", "-w"]));
        if (next.length > 0) next = next.slice(1); // lock file
        return unwrap(next, stdinPiped, recursion + 1);
    }

    if (name === "chroot") {
        let next = skipOptions(args, new Set(["--groups", "--userspec"]));
        if (next.length > 0) next = next.slice(1); // new root
        return unwrap(next, stdinPiped, recursion + 1);
    }

    if (name === "wsl" || name === "wsl.exe") {
        // Windows Subsystem for Linux: `wsl [-d distro] [-u user] [--] cmd`.
        // `-e/--exec` and management flags take no value, so skipping the
        // value-taking options is enough to reach `bash -lc "..."` or
        // `sh -lc "..."` and analyze the nested script.
        const next = skipOptions(
            args,
            new Set([
                "--cd",
                "--distribution",
                "--name",
                "--shell-type",
                "--user",
                "--vhd",
                "--web-download-user-agent",
                "-d",
                "-u",
            ]),
        );
        return unwrap(next, stdinPiped, recursion + 1);
    }

    if (name === "strace" || name === "ltrace") {
        const next = skipOptions(
            args,
            new Set([
                "--attach",
                "--decode-fds",
                "--delay-enter",
                "--delay-exit",
                "--env",
                "--fault",
                "--inject",
                "--interruptible",
                "--kill-on-exit",
                "--output",
                "--read",
                "--signal",
                "--status",
                "--string-limit",
                "--summary-sort-by",
                "--syscall",
                "--trace",
                "--trace-path",
                "--user",
                "--write",
                "-E",
                "-I",
                "-O",
                "-P",
                "-X",
                "-a",
                "-b",
                "-e",
                "-o",
                "-p",
                "-s",
                "-u",
            ]),
        );
        // `strace -p PID` has no command. Otherwise unwrap the traced command.
        return unwrap(next, stdinPiped, recursion + 1);
    }

    if (name === "valgrind") {
        const next = skipOptions(
            args,
            new Set(["--demangle", "--error-limit", "--gen-suppressions", "--log-fd", "--log-file", "--num-callers", "--suppressions", "--tool", "--trace-children-skip", "--vgdb"]),
        );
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
            const content = readLocalScript(resolved, context.cwd);
            return [{
                name,
                args,
                ...(content === undefined ? {} : { quick: !hooks.riskBash(content, context) }),
            }];
        }
        return [{ name, args }];
    }

    if (SHELLS.has(name)) {
        const script = shellCommandArgument(args);
        if (script) {
            const resolved = resolveBashWord(script, context.variables);
            hooks.analyzeBash(
                resolved,
                `${name} -c`,
                context,
                context.stdinPiped || stdinPiped,
            );
            return [wrapperRef(name, args, resolved, context, hooks)];
        }
        if (!hasShellSyntaxCheck(args)) {
            const file = shellScriptFile(args);
            if (file) {
                const resolved = resolveBashWord(file, context.variables);
                hooks.analyzeBashFile(resolved, `${name} script`, context);
                const content = readLocalScript(resolved, context.cwd);
                if (content !== undefined) {
                    return [{ name, args, quick: !hooks.riskBash(content, context) }];
                }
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
