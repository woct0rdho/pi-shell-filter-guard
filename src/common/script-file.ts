import { readFileSync, statSync } from "node:fs";
import { normalize, resolve } from "node:path";

import { expandHomeTarget } from "./sinks.ts";

const MAX_SCRIPT_BYTES = 1_000_000;

// Read a literal local script path. Dynamic paths, globs, and oversized files
// are deliberately left to the shell: the guard cannot know what they execute.
export function readLocalScript(file: string | undefined, cwd: string): string | undefined {
    if (!file || /[$`*?[\]{}]/.test(file)) return undefined;
    const expanded = expandHomeTarget(file);
    const path = normalize(resolve(cwd, expanded));
    try {
        const stats = statSync(path, { throwIfNoEntry: false });
        if (!stats?.isFile() || stats.size > MAX_SCRIPT_BYTES) return undefined;
        const content = readFileSync(path, "utf8");
        if (!content.trim() || content.includes("\0")) return undefined;
        return content;
    } catch {
        return undefined;
    }
}
