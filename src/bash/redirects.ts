import { isNonRegularSinkTarget, isNullSinkTarget } from "../common/sinks.ts";
import { resolveBashWord } from "./variables.ts";
import type { AnalyzeContext, BashGuardFinding } from "./types.ts";
import type { RedirectToken, Stage } from "./token-types.ts";

export function inputConsumesUpstream(stage: Stage): boolean {
    for (const token of stage.tokens) {
        if (token.kind !== "redirect") continue;
        if (token.op === "<" || token.op === "<>") {
            const target = token.target ?? "";
            if (target.startsWith("<(") || target.startsWith(">(")) return true;
            continue;
        }
        if (token.op === "<<<") {
            if (!staticHereString(token)) return true;
            continue;
        }
        if (token.op === "<<" || token.op === "<<-") continue;
    }
    return false;
}

export function classifyRedirect(
    token: RedirectToken,
    context: AnalyzeContext,
    stageQuick: boolean,
    stageQuiet: boolean,
): BashGuardFinding | undefined {
    if (!context.config.blockRedirects) return undefined;
    if (!token.op.includes(">")) return undefined;

    const op = token.op;
    const rawTarget = token.target ?? "";
    const target = rawTarget ? resolveBashWord(rawTarget, context.variables) : "";

    // Pure input redirections and fd duplication into the same captured
    // streams do not hide anything from Pi. `<>` is also an output redirect
    // and must fall through to the sink check below.
    if (op === "<" || op === "<<" || op === "<<-" || op === "<<<" || op === "<&") return undefined;
    if ((op === ">&" || op === "&>") && /^[0-9]+$/.test(target)) return undefined;
    if (op === "<&" && /^[0-9]+$/.test(target)) return undefined;

    // Closing an output fd discards it.
    if (op === ">&" && target === "-") {
        const fdPrefix = token.fd === undefined ? "" : String(token.fd);
        return {
            kind: token.fd === 2 ? "stderr-redirect" : "redirect",
            pattern: `${fdPrefix}${op}${target}`,
            snippet: "",
        };
    }

    // A process-substitution target is not a plain file redirect. Its inner
    // command is analyzed separately, so do not guess here.
    if (target.startsWith(">(") || target.startsWith("<(")) return undefined;
    if (!target) return undefined;

    // Redirects to a regular file are fine: they preserve a copy without
    // hiding the stream from Pi. Only discard sinks (character devices,
    // FIFOs, sockets, /dev/null, ...) are rejected.
    if (!isNonRegularSinkTarget(target, context.cwd)) return undefined;

    const isStderrOnly = token.fd === 2 && !op.startsWith("&>") && !op.includes("&>");
    if (stageQuiet && isNullSinkTarget(target, context.cwd)) return undefined;
    if (
        stageQuick &&
        context.config.allowQuickStderrNull &&
        isStderrOnly &&
        isNullSinkTarget(target, context.cwd)
    ) {
        return undefined;
    }
    const fdPrefix = token.fd === undefined ? "" : String(token.fd);
    const pattern = `${fdPrefix}${op} ${rawTarget}`.trim();
    const kind = isStderrOnly ? "stderr-redirect" : "redirect";
    return {
        kind,
        pattern,
        snippet: "",
    };
}

export function staticHereString(token: RedirectToken): boolean {
    const raw = (token.targetRaw ?? "").trim();
    if (!raw) return false;
    if (/^\$'[\s\S]*'$/.test(raw) || /^'[\s\S]*'$/.test(raw)) return true;
    return !/[$`]/.test(raw);
}
