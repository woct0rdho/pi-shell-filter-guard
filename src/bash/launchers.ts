import { WSL_VALUE_OPTIONS } from "../common/bash-wrappers.ts";
import { skipOptions } from "./commands.ts";
import {
    CHROOT_VALUE_OPTIONS,
    FLOCK_VALUE_OPTIONS,
    IONICE_VALUE_OPTIONS,
    NUMACTL_VALUE_OPTIONS,
    SETPRIV_VALUE_OPTIONS,
    STDBUF_VALUE_OPTIONS,
    STRACE_VALUE_OPTIONS,
    SUDO_VALUE_OPTIONS,
    TASKSET_VALUE_OPTIONS,
    TIMEOUT_VALUE_OPTIONS,
    TIME_VALUE_OPTIONS,
    VALGRIND_VALUE_OPTIONS,
    XVFB_VALUE_OPTIONS,
} from "./wrapper-options.ts";
import type { Word } from "./tokenizer.ts";

type Launcher = {
    options: Set<string>;
    operands: number;
};

// Generic command launchers: skip their options and leading operands, then
// unwrap the command they execute. Wrappers with command-specific parsing
// (`env`, `nice`, `perf`, `xargs`, `heavy-run`) remain in the shell wrapper
// dispatcher.
const LAUNCHERS = new Map<string, Launcher>([
    ["busybox", { options: new Set(), operands: 0 }],
    ["chroot", { options: CHROOT_VALUE_OPTIONS, operands: 1 }],
    ["doas", { options: SUDO_VALUE_OPTIONS, operands: 0 }],
    ["flock", { options: FLOCK_VALUE_OPTIONS, operands: 1 }],
    ["gtimeout", { options: TIMEOUT_VALUE_OPTIONS, operands: 1 }],
    ["ionice", { options: IONICE_VALUE_OPTIONS, operands: 0 }],
    ["ltrace", { options: STRACE_VALUE_OPTIONS, operands: 0 }],
    ["numactl", { options: NUMACTL_VALUE_OPTIONS, operands: 0 }],
    ["pkexec", { options: SUDO_VALUE_OPTIONS, operands: 0 }],
    ["setpriv", { options: SETPRIV_VALUE_OPTIONS, operands: 0 }],
    ["stdbuf", { options: STDBUF_VALUE_OPTIONS, operands: 0 }],
    ["strace", { options: STRACE_VALUE_OPTIONS, operands: 0 }],
    ["sudo", { options: SUDO_VALUE_OPTIONS, operands: 0 }],
    ["taskset", { options: TASKSET_VALUE_OPTIONS, operands: 0 }],
    ["time", { options: TIME_VALUE_OPTIONS, operands: 0 }],
    ["timeout", { options: TIMEOUT_VALUE_OPTIONS, operands: 1 }],
    ["toybox", { options: new Set(), operands: 0 }],
    ["valgrind", { options: VALGRIND_VALUE_OPTIONS, operands: 0 }],
    ["wsl", { options: WSL_VALUE_OPTIONS, operands: 0 }],
    ["wsl.exe", { options: WSL_VALUE_OPTIONS, operands: 0 }],
    ["xvfb-run", { options: XVFB_VALUE_OPTIONS, operands: 0 }],
]);

export function launcherWords(name: string, args: Word[]): Word[] | undefined {
    const launcher = LAUNCHERS.get(name);
    if (!launcher) return undefined;
    let next = skipOptions(args, launcher.options);
    if (launcher.operands > 0) next = next.slice(launcher.operands);
    return next;
}
