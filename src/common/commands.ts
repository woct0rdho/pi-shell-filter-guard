// Shared command policy for the single shell filter extension.

import {
    COMMON_LOSSY_FILTERS,
    COMMON_QUICK_EXTERNAL_COMMANDS,
    PAGERS,
    QUICK_GIT_SUBCOMMANDS,
    TRUNCATORS,
} from "./command-data.ts";

export * from "./command-data.ts";

import { canonicalCommandShape } from "./command-shape.ts";
import { hasExecutionOption } from "./command-runners.ts";
import { isHelpOrVersionRequest } from "./help.ts";
import { isSharedQuickCommand } from "./read-only.ts";

// Return the git subcommand after global options and their values.
export function gitSubcommand(args: readonly { value: string }[]): string | undefined {
    const valueOptions = new Set([
        "--config-env",
        "--exec-path",
        "--git-dir",
        "--namespace",
        "--work-tree",
        "-C",
        "-c",
    ]);
    let index = 0;
    while (index < args.length) {
        const value = args[index].value;
        if (value === "--") {
            index += 1;
            break;
        }
        if (value.startsWith("-") && value !== "-") {
            const optionName = value.includes("=") ? value.slice(0, value.indexOf("=")) : value;
            index += 1;
            if (valueOptions.has(optionName) && !value.includes("=") && index < args.length) index += 1;
            continue;
        }
        break;
    }
    return args[index]?.value;
}

// Common shaping stages that should not raise pipeline risk.
export function isCommonShapingCommand(name: string): boolean {
    return (
        TRUNCATORS.has(name) ||
        PAGERS.has(name) ||
        COMMON_LOSSY_FILTERS.has(name) ||
        name === "tee"
    );
}

function isFollowMode(name: string, args: readonly { value: string }[]): boolean {
    if (name === "journalctl") {
        return args.some((arg) => arg.value === "-f" || arg.value === "--follow" || arg.value.startsWith("--follow="));
    }
    if (name === "dmesg") {
        return args.some((arg) => arg.value === "-w" || arg.value === "--follow" || arg.value.startsWith("--follow="));
    }
    return false;
}

// Help, shared read-only predicates, quick externals, and quick git.
export function isCommonQuickCommand(name: string, args: readonly { value: string }[]): boolean {
    const shape = canonicalCommandShape(name, args);
    if (shape.name !== name) return isCommonQuickCommand(shape.name, shape.args);
    if (name === "pytest" && args.some((arg) => ["--collect-only", "--co"].includes(arg.value.toLowerCase()))) {
        return true;
    }
    if (hasExecutionOption(name, args)) return false;
    if (isFollowMode(name, args)) return false;
    if (isHelpOrVersionRequest(args)) return true;
    if (name === "git") {
        const subcommand = gitSubcommand(args);
        return subcommand !== undefined && QUICK_GIT_SUBCOMMANDS.has(subcommand);
    }
    if (name === "ctest") {
        return args.some((arg) => {
            const value = arg.value.toLowerCase();
            return value === "-n" || value === "--show-only" || value.startsWith("--show-only=");
        });
    }
    if (name === "ncu") {
        return args.some((arg) => {
            const value = arg.value.toLowerCase();
            return (
                value === "--query-metrics" ||
                value === "--query-metrics-mode" ||
                value.startsWith("--query-metrics=")
            );
        });
    }
    if (name === "ninja") {
        return args.some((arg) => arg.value === "-t" || arg.value.startsWith("-t"));
    }
    if (name === "wsl") {
        return args.some((arg) =>
            ["--list", "--status", "--version", "-l"].includes(arg.value.toLowerCase()),
        );
    }
    return COMMON_QUICK_EXTERNAL_COMMANDS.has(name) || isSharedQuickCommand(name, args);
}
