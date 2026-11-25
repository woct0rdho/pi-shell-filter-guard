import { SHELLS } from "./commands.ts";
import { sshCommandArgument } from "./remote.ts";
import { hasShellSyntaxCheck, shellCommandArgument, shellScriptFile } from "./shell-options.ts";
import type { WordLike } from "./help.ts";
import { baseName } from "./text.ts";
import {
    adbShellPayload,
    containerExecPayload,
    runuserPayload,
    scriptPayload,
    suPayload,
    systemdRunPayload,
    tmuxPayload,
} from "./wrappers.ts";

// A wrapper that runs Bash-like code. `script` and `file` are mutually
// exclusive. File wrappers are kept separate because reading a local script
// depends on the caller's filesystem view.
export type BashWrapperInvocation = {
    script?: string;
    file?: string;
    label: string;
    remote: boolean;
};

function wrapperName(value: string): string {
    return baseName(value).toLowerCase().replace(/\.(?:exe|com|bat|cmd)$/, "");
}

export const WSL_VALUE_OPTIONS = new Set([
    "--cd",
    "--distribution",
    "--name",
    "--shell-type",
    "--user",
    "--vhd",
    "--web-download-user-agent",
    "-d",
    "-u",
]);

// Wrappers whose missing payload means "no command to inspect" rather than
// "fall through to a generic command reference".
const BASH_SCRIPT_WRAPPER_NAMES = new Set(["adb", "runuser", "script", "ssh", "su", "systemd-run", "tmux"]);

export function isBashScriptWrapper(name: string): boolean {
    return BASH_SCRIPT_WRAPPER_NAMES.has(wrapperName(name));
}

function shellInvocation(name: string, args: readonly WordLike[]): BashWrapperInvocation | undefined {
    const script = shellCommandArgument(args);
    if (script) return { script, label: `${name} -c`, remote: false };

    if (hasShellSyntaxCheck(args)) return undefined;
    const file = shellScriptFile(args);
    return file ? { file, label: `${name} script`, remote: false } : undefined;
}

function wslInvocation(args: readonly WordLike[]): BashWrapperInvocation | undefined {
    let shellIndex = 0;
    while (shellIndex < args.length) {
        const value = args[shellIndex].value;
        if (value === "--") {
            shellIndex += 1;
            break;
        }
        if (!value.startsWith("-") || value === "-") break;
        const option = value.includes("=") ? value.slice(0, value.indexOf("=")) : value;
        shellIndex += 1;
        if (WSL_VALUE_OPTIONS.has(option) && !value.includes("=") && shellIndex < args.length) shellIndex += 1;
    }
    const relative = args.slice(shellIndex).findIndex((arg) => SHELLS.has(wrapperName(arg.value)));
    if (relative < 0) return undefined;
    shellIndex += relative;
    const name = wrapperName(args[shellIndex].value);
    const shellArgs = args.slice(shellIndex + 1);
    const script = shellCommandArgument(shellArgs);
    if (script) return { script, label: `${name} -c via wsl`, remote: true };

    if (hasShellSyntaxCheck(shellArgs)) return undefined;
    const file = shellScriptFile(shellArgs);
    return file ? { file, label: `${name} script via wsl`, remote: true } : undefined;
}

// Return the shell command launched by a wrapper. This is the single source of
// truth for wrapper kinds that both analyzers need to inspect as Bash code.
export function bashWrapperInvocation(
    name: string,
    args: readonly WordLike[],
): BashWrapperInvocation | undefined {
    const command = wrapperName(name);

    if (SHELLS.has(command)) return shellInvocation(command, args);
    if (command === "ssh") {
        const script = sshCommandArgument(args);
        return script ? { script, label: "ssh remote command", remote: true } : undefined;
    }
    if (command === "wsl") return wslInvocation(args);
    if (command === "adb") {
        const payload = adbShellPayload(args);
        return payload ? { script: payload.script, label: payload.label, remote: true } : undefined;
    }
    if (command === "su" || command === "runuser") {
        const payload = command === "su" ? suPayload(args) : runuserPayload(args);
        return payload ? { script: payload.script, label: payload.label, remote: false } : undefined;
    }
    if (command === "script") {
        const payload = scriptPayload(args);
        return payload ? { script: payload.script, label: payload.label, remote: false } : undefined;
    }
    if (command === "systemd-run") {
        const payload = systemdRunPayload(args);
        return payload ? { script: payload.script, label: payload.label, remote: false } : undefined;
    }
    if (command === "tmux") {
        const payload = tmuxPayload(args);
        return payload ? { script: payload.script, label: payload.label, remote: false } : undefined;
    }
    const container = containerExecPayload(command, args);
    return container ? { script: container.script, label: container.label, remote: true } : undefined;
}
