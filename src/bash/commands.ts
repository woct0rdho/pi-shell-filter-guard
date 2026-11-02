import { COMMON_LOSSY_FILTERS, PAGERS, TRUNCATORS } from "../common/commands.ts";
import { isHelpOrVersionRequest } from "../common/help.ts";
import type { ResolvedShellFilterGuardConfig } from "../common/config.ts";
import type { BashGuardFinding, CommandRef } from "./types.ts";
import type { Word } from "./tokenizer.ts";

export function skipOptions(words: Word[], valueOptions: Set<string> = new Set()): Word[] {
    let i = 0;
    while (i < words.length) {
        const value = words[i].value;
        if (value === "--") {
            i += 1;
            break;
        }
        if (value.startsWith("-") && value !== "-") {
            const optionName = value.includes("=") ? value.slice(0, value.indexOf("=")) : value;
            i += 1;
            if (valueOptions.has(optionName) && !value.includes("=") && i < words.length) i += 1;
            continue;
        }
        break;
    }
    return words.slice(i);
}

function sedIsInPlace(args: Word[]): boolean {
    return args.some((arg) => {
        const value = arg.value;
        return (
            value === "--in-place" ||
            value.startsWith("--in-place=") ||
            /^-i(?![a-zA-Z])/.test(value) ||
            value.startsWith("-i.")
        );
    });
}

function awkIsInPlace(args: Word[]): boolean {
    for (let i = 0; i < args.length; i += 1) {
        if (args[i].value === "-i" && (args[i + 1]?.value === "inplace" || args[i + 1]?.value === "inplace.awk")) {
            return true;
        }
        if (args[i].value.startsWith("--include=") && args[i].value.includes("inplace")) return true;
    }
    return false;
}

function isIdentityJqFilter(value: string): boolean {
    return value === "." || value === ". " || value === "-c ." || value === "-r .";
}

function jqFilterIsLossy(args: Word[]): boolean {
    const valueOptions = new Set([
        "--arg",
        "--argfile",
        "--argjson",
        "--args",
        "--binary",
        "--from-file",
        "--indent",
        "--jsonargs",
        "--library-path",
        "--rawfile",
        "--run-tests",
        "--slurpfile",
        "--tab",
        "-L",
        "-f",
    ]);
    for (let i = 0; i < args.length; i += 1) {
        const value = args[i].value;
        if (value === "--") {
            const rest = args.slice(i + 1);
            return rest.length > 0 && !isIdentityJqFilter(rest[0].value);
        }
        if (value.startsWith("-") && value !== "-") {
            if (valueOptions.has(value)) {
                if (value === "--args" || value === "--jsonargs") continue;
                i += 1;
            }
            continue;
        }
        if (value === "-") return false;
        return !isIdentityJqFilter(value);
    }
    return false;
}

function sortUnique(args: Word[]): boolean {
    return args.some((arg) => {
        if (arg.value === "--unique") return true;
        if (arg.value.startsWith("--")) return false;
        if (!arg.value.startsWith("-") || arg.value === "-") return false;
        return arg.value.slice(1).includes("u");
    });
}

function shufTruncates(args: Word[]): boolean {
    return args.some((arg) => {
        const value = arg.value;
        if (value === "--head-count" || value === "--head-count=") return true;
        if (value.startsWith("--")) return false;
        return /^-[A-Za-z]*n[A-Za-z]*$/.test(value);
    });
}

export function classifyCommand(
    ref: CommandRef,
    stdinPiped: boolean,
    inputRedirected: boolean,
    snippet: string,
    config: ResolvedShellFilterGuardConfig,
): BashGuardFinding[] {
    const name = ref.name;
    const args = ref.args;
    if (config.ignoredCommands.has(name)) return [];

    const consumesOutput = stdinPiped || inputRedirected;
    const finding = (kind: BashGuardFinding["kind"], pattern: string): BashGuardFinding[] => [
        { kind, pattern, snippet },
    ];

    const asksForHelp = isHelpOrVersionRequest(args);
    if (TRUNCATORS.has(name)) return asksForHelp ? [] : finding("truncator", name);
    if (PAGERS.has(name)) return asksForHelp ? [] : finding("pager", name);

    if (name === "sed" && sedIsInPlace(args)) return [];
    if (name === "awk" && awkIsInPlace(args)) return [];

    if (["jq", "yq", "gojq", "jaq"].includes(name)) {
        if (consumesOutput && jqFilterIsLossy(args)) return finding("filter", name);
        return [];
    }

    if (name === "sort") {
        if (consumesOutput && sortUnique(args)) return finding("filter", `${name} -u`);
        return [];
    }

    if (name === "shuf") {
        if (consumesOutput && shufTruncates(args)) return finding("truncator", `${name} -n`);
        return [];
    }

    if (name === "tee") return [];

    if (COMMON_LOSSY_FILTERS.has(name) || config.extraFilters.has(name)) {
        if (consumesOutput) return finding("filter", name);
        return [];
    }

    return [];
}
