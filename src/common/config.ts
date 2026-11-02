import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const DEFAULT_TIMEOUT_THRESHOLD_SECONDS = 10;

export type ShellFilterGuardConfig = {
    enabled?: boolean;
    timeoutThresholdSeconds?: number;
    blockRedirects?: boolean;
    blockDiscards?: boolean;
    allowReadOnlyProducers?: boolean;
    allowQuickStderrNull?: boolean;
    notify?: boolean;
    extraFilters?: string[];
    ignoredCommands?: string[];
};

export type ResolvedShellFilterGuardConfig = {
    enabled: boolean;
    timeoutThresholdSeconds: number;
    blockRedirects: boolean;
    blockDiscards: boolean;
    allowReadOnlyProducers: boolean;
    allowQuickStderrNull: boolean;
    notify: boolean;
    extraFilters: Set<string>;
    ignoredCommands: Set<string>;
};

export function parseBoolean(value: unknown, fallback: boolean): boolean {
    if (typeof value === "boolean") return value;
    if (typeof value === "string") {
        if (value === "1" || value.toLowerCase() === "true") return true;
        if (value === "0" || value.toLowerCase() === "false") return false;
    }
    return fallback;
}

export function parseNumber(value: unknown, fallback: number): number {
    if (typeof value === "number" && Number.isFinite(value) && value >= 0) return value;
    if (typeof value === "string" && value.trim() !== "") {
        const parsed = Number(value);
        if (Number.isFinite(parsed) && parsed >= 0) return parsed;
    }
    return fallback;
}

export function parseNameList(value: unknown): string[] {
    if (Array.isArray(value)) {
        return value.filter((item): item is string => typeof item === "string");
    }
    if (typeof value === "string") {
        return value
            .split(",")
            .map((item) => item.trim())
            .filter(Boolean);
    }
    return [];
}

export function configPath(): string {
    const agentDir = process.env.PI_CODING_AGENT_DIR || join(homedir(), ".pi", "agent");
    return join(agentDir, "shell-filter-guard.json");
}

export function resolveShellFilterGuardConfig(
    config: ShellFilterGuardConfig | ResolvedShellFilterGuardConfig = {},
    normalize: (name: string) => string = (name) => name,
): ResolvedShellFilterGuardConfig {
    if (config.extraFilters instanceof Set && config.ignoredCommands instanceof Set) {
        return config as ResolvedShellFilterGuardConfig;
    }
    const raw = config as ShellFilterGuardConfig;
    return {
        enabled: raw.enabled ?? true,
        timeoutThresholdSeconds: raw.timeoutThresholdSeconds ?? DEFAULT_TIMEOUT_THRESHOLD_SECONDS,
        blockRedirects: raw.blockRedirects ?? true,
        blockDiscards: raw.blockDiscards ?? true,
        allowReadOnlyProducers: raw.allowReadOnlyProducers ?? true,
        allowQuickStderrNull: raw.allowQuickStderrNull ?? true,
        notify: raw.notify ?? false,
        extraFilters: new Set(parseNameList(raw.extraFilters).map(normalize)),
        ignoredCommands: new Set(parseNameList(raw.ignoredCommands).map(normalize)),
    };
}

// Read the single extension config and environment. Returns a plain config.
// Each shell resolves its own command-name normalization.
export function loadShellFilterGuardConfig(): ShellFilterGuardConfig {
    let fileConfig: ShellFilterGuardConfig = {};
    const path = configPath();
    if (existsSync(path)) {
        try {
            const parsed = JSON.parse(readFileSync(path, "utf8")) as unknown;
            if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
                fileConfig = parsed as ShellFilterGuardConfig;
            }
        } catch {
            // A broken config must not break the session.
        }
    }

    const env = process.env;
    return {
        enabled: parseBoolean(env.PI_SHELL_FILTER_GUARD ?? fileConfig.enabled, true),
        timeoutThresholdSeconds: parseNumber(
            env.PI_SHELL_FILTER_GUARD_TIMEOUT ?? fileConfig.timeoutThresholdSeconds,
            DEFAULT_TIMEOUT_THRESHOLD_SECONDS,
        ),
        blockRedirects: parseBoolean(
            env.PI_SHELL_FILTER_GUARD_REDIRECTS ?? fileConfig.blockRedirects,
            true,
        ),
        blockDiscards: parseBoolean(
            env.PI_SHELL_FILTER_GUARD_DISCARDS ?? fileConfig.blockDiscards,
            true,
        ),
        allowReadOnlyProducers: parseBoolean(
            env.PI_SHELL_FILTER_GUARD_READ_ONLY ?? fileConfig.allowReadOnlyProducers,
            true,
        ),
        allowQuickStderrNull: parseBoolean(
            env.PI_SHELL_FILTER_GUARD_QUICK_STDERR ?? fileConfig.allowQuickStderrNull,
            true,
        ),
        notify: parseBoolean(env.PI_SHELL_FILTER_GUARD_NOTIFY ?? fileConfig.notify, false),
        extraFilters: [
            ...parseNameList(fileConfig.extraFilters),
            ...parseNameList(env.PI_SHELL_FILTER_GUARD_EXTRA_FILTERS),
        ],
        ignoredCommands: [
            ...parseNameList(fileConfig.ignoredCommands),
            ...parseNameList(env.PI_SHELL_FILTER_GUARD_IGNORED_COMMANDS),
        ],
    };
}
