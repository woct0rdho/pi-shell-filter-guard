import { normalize, resolve } from "node:path";
import { statSync } from "node:fs";
import { expandHomeTarget, isNonRegularSinkTarget } from "../common/sinks.ts";
import { baseName } from "../common/text.ts";
import { skipOptions } from "./commands.ts";
import { staticHereString } from "./redirects.ts";
import type { AnalyzeContext, CommandRef } from "./types.ts";
import type { Stage } from "./tokenizer.ts";

export function looksLikeFileOperand(value: string, cwd: string): boolean {
    const trimmed = value.trim();
    if (!trimmed || trimmed === "-") return false;

    // head/tail operands are paths. Shell variables and subexpressions are
    // therefore file operands, not log filters.
    if (/^\$/.test(trimmed) || /^[("'@]/.test(trimmed)) return true;
    const expanded = expandHomeTarget(value);
    const resolved = normalize(resolve(cwd, expanded));
    try {
        const stats = statSync(resolved, { throwIfNoEntry: false });
        if (stats?.isFile()) return true;
        if (stats) return false; // Directory or another non-regular target.
    } catch {
        // Fall through to the name heuristic.
    }

    // A log created earlier in the same command may not exist yet. Treat a
    // path with an extension or a path component as a file target.
    const base = baseName(value);
    if (!base || base === "." || base === "..") return false;
    return /\.[A-Za-z0-9][A-Za-z0-9._-]*$/.test(base) || value.includes("/") || value.includes("\\");
}

export function headTailReadsFile(ref: CommandRef, stage: Stage, context: AnalyzeContext): boolean {
    if (ref.name !== "head" && ref.name !== "tail") return false;
    if (
        ref.name === "tail" &&
        ref.args.some((arg) => arg.value === "-f" || arg.value === "-F" || arg.value.startsWith("--follow"))
    ) {
        return false; // Following a live file is not a bounded inspection.
    }

    // `head < file` / `tail < file` is a read-only inspection. A static
    // here-string is the same kind of bounded input.
    for (const token of stage.tokens) {
        if (token.kind !== "redirect") continue;
        if (token.op === "<<<") {
            if (staticHereString(token)) return true;
            continue;
        }
        if (token.op === "<<" || token.op === "<<-") return true;
        if (token.op !== "<" && token.op !== "<>") continue;
        const target = token.target ?? "";
        if (target.startsWith("<(") || target.startsWith(">(")) continue;
        if (target && !isNonRegularSinkTarget(target, context.cwd)) return true;
    }

    const valueOptions =
        ref.name === "head"
            ? new Set(["--bytes", "--lines", "-c", "-n"])
            : new Set([
                  "--bytes",
                  "--group",
                  "--lines",
                  "--max-unchanged-stats",
                  "--pid",
                  "--sleep-interval",
                  "--user",
                  "-c",
                  "-n",
                  "-s",
              ]);
    for (const operand of skipOptions(ref.args, valueOptions)) {
        const value = operand.value;
        if (!value || value === "-" || value.startsWith("-")) continue;
        if (/^[+]?\d+$/.test(value)) continue;
        if (isNonRegularSinkTarget(value, context.cwd)) continue;
        if (looksLikeFileOperand(value, context.cwd)) return true;
    }
    return false;
}

