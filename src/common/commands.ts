// Shared command policy for the single shell filter extension.

import { hasExecutionOption } from "./command-runners.ts";
import { isHelpOrVersionRequest } from "./help.ts";
import { isSharedQuickCommand } from "./read-only.ts";

export const MAX_NESTING_DEPTH = 6;
export const MAX_REPORTED_FINDINGS = 6;
export const MAX_SNIPPET_CHARS = 240;

// Commands that only show part of their input even when they are not in a pipe.
export const TRUNCATORS = new Set([
    "head",
    "tail",
]);

// Pagers do not return their input to Pi in a non-interactive tool call.
export const PAGERS = new Set([
    "less",
    "more",
    "most",
    "pg",
    "view",
]);

// Shells whose -c/-lc string is itself a command line worth inspecting.
export const SHELLS = new Set([
    "ash",
    "bash",
    "dash",
    "fish",
    "ksh",
    "mksh",
    "sh",
    "zsh",
]);

// External commands that select, collapse, or project lines. They are lossy
// when they consume another command's output, but a standalone search is not.
export const COMMON_LOSSY_FILTERS = new Set([
    "ack",
    "ack-grep",
    "ag",
    "awk",
    "csvcut",
    "csvgrep",
    "cut",
    "egrep",
    "fgrep",
    "fzf",
    "gawk",
    "gojq",
    "grep",
    "gsed",
    "jaq",
    "jq",
    "mawk",
    "miller",
    "mlr",
    "nawk",
    "pcregrep",
    "peco",
    "rg",
    "ripgrep",
    "sed",
    "sift",
    "sk",
    "tr",
    "ugrep",
    "uniq",
    "wc",
    "xsv",
    "yq",
]);

// Read-only external commands shared by both shells. The PowerShell-only
// additions are applied in the PowerShell analyzer.
export const COMMON_QUICK_EXTERNAL_COMMANDS = new Set([
    "[",
    "ack",
    "ack-grep",
    "ag",
    "apk",
    "apt-cache",
    "apt-mark",
    "awk",
    "base64",
    "bat",
    "bc",
    "blkid",
    "cat",
    "cd",
    "cksum",
    "column",
    "comm",
    "command",
    "csvcut",
    "csvgrep",
    "cut",
    "date",
    "df",
    "diff",
    "dmesg",
    "dpkg",
    "dpkg-query",
    "du",
    "dumpbin",
    "echo",
    "egrep",
    "env",
    "expand",
    "expr",
    "false",
    "fd",
    "fgrep",
    "file",
    "find",
    "findmnt",
    "fmt",
    "fold",
    "free",
    "gawk",
    "getconf",
    "git",
    "gojq",
    "grep",
    "gsed",
    "head",
    "hexdump",
    "hostnamectl",
    "hwinfo",
    "id",
    "ifconfig",
    "iostat",
    "ip",
    "jaq",
    "join",
    "journalctl",
    "jq",
    "llvm-nm",
    "llvm-objdump",
    "llvm-readelf",
    "locale",
    "loginctl",
    "ls",
    "lsb_release",
    "lsblk",
    "lscpu",
    "lshw",
    "lsinitramfs",
    "lsmod",
    "lspci",
    "lsusb",
    "mawk",
    "md5sum",
    "miller",
    "mlr",
    "modinfo",
    "mount",
    "mpstat",
    "nawk",
    "netstat",
    "nl",
    "nm",
    "nproc",
    "objdump",
    "od",
    "pacman",
    "paste",
    "pcregrep",
    "pedump",
    "pgrep",
    "popd",
    "printenv",
    "printf",
    "prlimit",
    "ps",
    "pstree",
    "pushd",
    "pwd",
    "readelf",
    "rev",
    "rg",
    "ripgrep",
    "rpm",
    "sed",
    "sensors",
    "seq",
    "sha1sum",
    "sha256sum",
    "sha512sum",
    "sift",
    "sigcheck",
    "sort",
    "ss",
    "stat",
    "strings",
    "sysctl",
    "systemctl",
    "tac",
    "tail",
    "test",
    "timedatectl",
    "tr",
    "tree",
    "true",
    "type",
    "udevadm",
    "ugrep",
    "ulimit",
    "uname",
    "unexpand",
    "uniq",
    "update-alternatives",
    "uptime",
    "vmstat",
    "wc",
    "where",
    "which",
    "whoami",
    "xsv",
    "xxd",
    "yes",
    "yq",
]);

// Git subcommands that only inspect repository state. Network or mutating
// subcommands such as fetch, clone, checkout, and rebase stay out.
export const QUICK_GIT_SUBCOMMANDS = new Set([
    "blame",
    "branch",
    "cat-file",
    "check-ignore",
    "config",
    "count-objects",
    "describe",
    "diff",
    "diff-files",
    "diff-index",
    "diff-tree",
    "for-each-ref",
    "grep",
    "hash-object",
    "help",
    "log",
    "ls-files",
    "ls-tree",
    "merge-base",
    "merge-tree",
    "name-rev",
    "range-diff",
    "reflog",
    "remote",
    "rev-list",
    "rev-parse",
    "shortlog",
    "show",
    "show-ref",
    "stash",
    "status",
    "symbolic-ref",
    "tag",
    "version",
    "whatchanged",
    "worktree",
]);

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
