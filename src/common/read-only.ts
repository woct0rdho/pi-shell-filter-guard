import { isHelpOrVersionRequest, type WordLike } from "./help.ts";

import {
    ADB_QUICK_SHELL_COMMANDS,
    ADB_READ_ONLY_SUBCOMMANDS,
    ADB_VALUE_OPTIONS,
    GH_READ_ONLY_SUBCOMMANDS,
    MUTATING_GH_API_METHODS,
    MUTATING_GH_API_OPTIONS,
    NPM_READ_ONLY_SUBCOMMANDS,
    SHARED_QUICK_COMMANDS,
} from "./read-only-data.ts";

// Read-only commands that are safe to filter in either shell. The entries are
// intentionally conservative: commands that can mutate state or that commonly
// run for a long time stay out, or are restricted to a read-only subcommand.
function normalizedName(value: string): string {
    const trimmed = value.trim().replace(/^["']+|["']+$/g, "");
    const slash = Math.max(trimmed.lastIndexOf("\\"), trimmed.lastIndexOf("/"));
    const base = (slash >= 0 ? trimmed.slice(slash + 1) : trimmed).trim();
    return base.toLowerCase().replace(/\.(?:bat|cmd|com|exe|ps1)$/, "");
}

function positional(args: readonly WordLike[]): string[] {
    const result: string[] = [];
    for (let i = 0; i < args.length; i += 1) {
        const value = args[i].value;
        if (value === "--") {
            result.push(...args.slice(i + 1).map((arg) => arg.value));
            break;
        }
        if (value.startsWith("-") && value !== "-") continue;
        result.push(value);
    }
    return result;
}

function ghIsReadOnly(args: readonly WordLike[]): boolean {
    const words = positional(args);
    const top = words[0]?.toLowerCase();
    const sub = words[1]?.toLowerCase();
    if (!top) return false;
    if (top === "api") {
        for (let i = 0; i < args.length; i += 1) {
            const value = args[i].value;
            if (!MUTATING_GH_API_OPTIONS.has(value)) continue;
            if (
                value === "-F" ||
                value === "-f" ||
                value === "--field" ||
                value === "--input" ||
                value === "--raw-field"
            ) {
                return false;
            }
            const method = args[i + 1]?.value?.toUpperCase();
            if (method && MUTATING_GH_API_METHODS.has(method)) return false;
            if (value === "--method" || value === "-X") {
                if (method && !["GET", "HEAD"].includes(method)) return false;
            }
        }
        return true;
    }
    if (top === "search") return true;
    const allowed = GH_READ_ONLY_SUBCOMMANDS.get(top);
    return allowed !== undefined && sub !== undefined && allowed.has(sub);
}

function pipIsReadOnly(args: readonly WordLike[]): boolean {
    const first = positional(args)[0]?.toLowerCase();
    return first !== undefined && new Set(["check", "freeze", "list", "show"]).has(first);
}

function npmIsReadOnly(args: readonly WordLike[]): boolean {
    const first = positional(args)[0]?.toLowerCase();
    if (first === "version") return args.length === 1;
    return first !== undefined && NPM_READ_ONLY_SUBCOMMANDS.has(first);
}

function adbSubcommand(args: readonly WordLike[]): string | undefined {
    let i = 0;
    while (i < args.length) {
        const value = args[i].value;
        if (value === "--") {
            i += 1;
            break;
        }
        if (value.startsWith("-") && value !== "-") {
            const optionName = value.includes("=") ? value.slice(0, value.indexOf("=")) : value;
            i += 1;
            if (ADB_VALUE_OPTIONS.has(optionName) && !value.includes("=") && i < args.length) i += 1;
            continue;
        }
        break;
    }
    return args[i]?.value;
}

function adbShellIsQuick(args: readonly WordLike[]): boolean {
    const index = args.findIndex((arg) => arg.value.toLowerCase() === "shell");
    if (index < 0) return false;
    const inner = args.slice(index + 1).find((arg) => !arg.value.startsWith("-"));
    if (!inner) return false;
    const text = inner.value.trim();
    if (/^(?:logcat|dumpsys|cat|dd|tar|ls|find|ps)\b/i.test(text)) return false;
    const first = text.split(/\s+/)[0]?.replace(/["']/g, "") ?? "";
    return ADB_QUICK_SHELL_COMMANDS.has(normalizedName(first));
}

function adbIsReadOnly(args: readonly WordLike[]): boolean {
    const subcommand = adbSubcommand(args)?.toLowerCase();
    if (!subcommand) return false;
    if (subcommand === "logcat") {
        return args.some((arg) => arg.value === "-c" || arg.value === "--clear");
    }
    if (subcommand === "shell") return adbShellIsQuick(args);
    return ADB_READ_ONLY_SUBCOMMANDS.has(subcommand);
}

function npxIsReadOnly(args: readonly WordLike[]): boolean {
    const joined = args.map((arg) => arg.value).join(" ").toLowerCase();
    return joined.includes("@electron/asar") && /(?:^|\s)list(?:\s|$)/.test(joined);
}

function sevenZipIsReadOnly(args: readonly WordLike[]): boolean {
    const subcommand = positional(args)[0]?.toLowerCase();
    return subcommand === "l" || subcommand === "t" || subcommand === "i";
}

function curlIsReadOnly(args: readonly WordLike[]): boolean {
    const headerOnly = args.some((arg) => arg.value === "-I" || arg.value.toLowerCase() === "--head");
    const bodyToNull = args.some((arg, index) =>
        ["-o", "--output"].includes(arg.value.toLowerCase()) &&
        /^(?:nul|\/dev\/null|\$null)$/i.test(args[index + 1]?.value.replace(/^["']|["']$/g, "") ?? ""),
    );
    return headerOnly || bodyToNull;
}

function sqliteIsReadOnly(args: readonly WordLike[]): boolean {
    const words = positional(args);
    if (words.length < 2) return false;
    const sql = words.slice(1).join(" ").trim().toLowerCase();
    if (!sql) return false;
    if (sql.startsWith(".")) {
        return new Set([".databases", ".fullschema", ".indexes", ".schema", ".tables"]).has(sql);
    }
    return /^(?:explain|pragma|select|with)\b/.test(sql);
}

function rocmProfIsReadOnly(args: readonly WordLike[]): boolean {
    return args.some((arg) => {
        const value = arg.value.toLowerCase();
        return value === "--help" || value === "--list-counters" || value === "--version";
    });
}

function amdSmiIsReadOnly(args: readonly WordLike[]): boolean {
    const first = positional(args)[0]?.toLowerCase();
    return first !== undefined && new Set(["list", "metric", "static", "version"]).has(first);
}

function rocmSmiIsReadOnly(args: readonly WordLike[]): boolean {
    if (args.length === 0) return true;
    return args.every((arg) => {
        const value = arg.value.toLowerCase();
        return value === "--version" || value.startsWith("--show");
    });
}

function clangFormatIsReadOnly(args: readonly WordLike[]): boolean {
    return args.some((arg) => {
        const value = arg.value.toLowerCase();
        return value === "--dry-run" || value === "--help" || value === "--version";
    });
}

function yapfIsReadOnly(args: readonly WordLike[]): boolean {
    return args.some((arg) => {
        const value = arg.value.toLowerCase();
        return value === "--check" || value === "--diff" || value === "--help" || value === "--version";
    });
}

function ruffIsReadOnly(args: readonly WordLike[]): boolean {
    const first = positional(args)[0]?.toLowerCase();
    if (first === "check") return true;
    if (first === "format") {
        return args.some((arg) => arg.value.toLowerCase() === "--check");
    }
    return args.some((arg) => ["--help", "--version"].includes(arg.value.toLowerCase()));
}

function tyIsReadOnly(args: readonly WordLike[]): boolean {
    const first = positional(args)[0]?.toLowerCase();
    return first === "check" || args.some((arg) => ["--help", "--version"].includes(arg.value.toLowerCase()));
}

function unzipIsReadOnly(args: readonly WordLike[]): boolean {
    return args.some((arg) => {
        const value = arg.value.toLowerCase();
        return value === "-l" || value === "-z" || value === "--list";
    });
}

function ldconfigIsReadOnly(args: readonly WordLike[]): boolean {
    return args.some((arg) => {
        const value = arg.value.toLowerCase();
        return value === "-p" || value === "--print-cache";
    });
}

function heavyRunIsReadOnly(args: readonly WordLike[]): boolean {
    return positional(args)[0]?.toLowerCase() === "status";
}

// Shared read-only producer predicate. Language-specific guards should call
// this after their own alias/command normalization. `args` are command words
// after the command name.
export function isSharedQuickCommand(name: string, args: readonly WordLike[] = []): boolean {
    const canonical = normalizedName(name);
    if (isHelpOrVersionRequest(args)) return true;
    if (SHARED_QUICK_COMMANDS.has(canonical)) return true;
    switch (canonical) {
        case "amd-smi":
            return amdSmiIsReadOnly(args);
        case "clang-format":
            return clangFormatIsReadOnly(args);
        case "gh":
            return ghIsReadOnly(args);
        case "heavy-run":
            return heavyRunIsReadOnly(args);
        case "ldconfig":
            return ldconfigIsReadOnly(args);
        case "7z":
        case "7za":
        case "7zr":
            return sevenZipIsReadOnly(args);
        case "adb":
            return adbIsReadOnly(args);
        case "curl":
            return curlIsReadOnly(args);
        case "npm":
            return npmIsReadOnly(args);
        case "npx":
            return npxIsReadOnly(args);
        case "pip":
            return pipIsReadOnly(args);
        case "rocprofv3":
            return rocmProfIsReadOnly(args);
        case "rocm-smi":
            return rocmSmiIsReadOnly(args);
        case "ruff":
            return ruffIsReadOnly(args);
        case "sqlite3":
            return sqliteIsReadOnly(args);
        case "ty":
            return tyIsReadOnly(args);
        case "unzip":
            return unzipIsReadOnly(args);
        case "yapf":
            return yapfIsReadOnly(args);
        default:
            return false;
    }
}
