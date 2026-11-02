import { statSync } from "node:fs";
import { homedir } from "node:os";
import { join, normalize, resolve } from "node:path";

// Known Unix discard sinks.
const SPECIAL_SINK_TARGETS = new Set([
    "/dev/console",
    "/dev/full",
    "/dev/null",
    "/dev/ptmx",
    "/dev/random",
    "/dev/stdin",
    "/dev/tty",
    "/dev/urandom",
    "/dev/zero",
]);

function baseName(value: string): string {
    const trimmed = value.trim().replace(/^["']+|["']+$/g, "");
    const slash = Math.max(trimmed.lastIndexOf("\\"), trimmed.lastIndexOf("/"));
    return (slash >= 0 ? trimmed.slice(slash + 1) : trimmed).trim();
}

export function expandHomeTarget(target: string): string {
    if (target === "~") return homedir();
    if (target.startsWith("~/") || target.startsWith("~\\")) return join(homedir(), target.slice(2));
    return target;
}

export function isSafeStreamTarget(target: string): boolean {
    const normalized = normalize(target);
    return (
        normalized === "/dev/stdout" ||
        normalized === "/dev/stderr" ||
        /^\/dev\/fd\/[12]$/.test(normalized) ||
        /^\/proc\/(?:self|thread-self|\d+)\/fd\/[12]$/.test(normalized)
    );
}

export function isSpecialSinkPath(value: string): boolean {
    if (!value) return false;
    const expanded = expandHomeTarget(value);
    if (SPECIAL_SINK_TARGETS.has(value) || SPECIAL_SINK_TARGETS.has(expanded)) return true;
    return SPECIAL_SINK_TARGETS.has(expanded.replace(/\\/g, "/"));
}

export function isWindowsSpecialSink(value: string): boolean {
    if (process.platform !== "win32") return false;
    const stem = baseName(value).split(".")[0].toUpperCase();
    return (
        stem === "NUL" ||
        stem === "CON" ||
        stem === "PRN" ||
        stem === "AUX" ||
        /^(?:COM|LPT)[1-9]$/.test(stem)
    );
}

export function isNullSinkTarget(target: string, cwd: string, targetQuoted = false): boolean {
    const value = target.trim();
    if (!value) return false;
    if (!targetQuoted && /^\$(?:null|\{null\})$/i.test(value)) return true;
    const expanded = expandHomeTarget(value);
    if (
        target === "/dev/null" ||
        expanded === "/dev/null" ||
        expanded.replace(/\\/g, "/") === "/dev/null"
    ) {
        return true;
    }
    if (isSpecialSinkPath(expanded) && baseName(expanded).toLowerCase() === "null") return true;
    if (normalize(resolve(cwd, expanded)) === "/dev/null") return true;
    if (process.platform === "win32") {
        return baseName(expanded).split(".")[0].toUpperCase() === "NUL";
    }
    return false;
}

export function isNonRegularSinkTarget(target: string, cwd: string): boolean {
    if (!target) return false;
    if (isSafeStreamTarget(target)) return false;
    if (target.startsWith(">(") || target.startsWith("<(")) return false;

    const expanded = expandHomeTarget(target);
    if (isSpecialSinkPath(expanded)) return true;
    if (isWindowsSpecialSink(expanded)) return true;

    // Shell expansion can change the target at runtime. Do not guess. Allow
    // it rather than flagging a regular file we cannot inspect.
    if (/[$`*?[\]{}]/.test(target)) return false;

    try {
        const stats = statSync(normalize(resolve(cwd, expanded)), { throwIfNoEntry: false });
        if (!stats) return false; // The shell will create a regular file.
        if (stats.isFile() || stats.isDirectory()) return false;
        return true; // Character/block device, FIFO, socket, ...
    } catch {
        return false;
    }
}
