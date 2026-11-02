import { MAX_REPORTED_FINDINGS, MAX_SNIPPET_CHARS } from "./commands.ts";

export type ShellGuardFindingKind =
    | "truncator"
    | "pager"
    | "filter"
    | "redirect"
    | "stderr-redirect"
    | "discard";

export type ShellGuardFinding = {
    kind: ShellGuardFindingKind;
    pattern: string;
    snippet: string;
    source?: string;
    producer?: string;
};

export type ShellGuardDecision = {
    blocked: boolean;
    findings: ShellGuardFinding[];
    reason?: string;
};

export function addFinding(findings: ShellGuardFinding[], finding: ShellGuardFinding): void {
    if (findings.length >= MAX_REPORTED_FINDINGS) return;
    const key = `${finding.kind}|${finding.pattern}|${finding.snippet}|${finding.source ?? ""}|${finding.producer ?? ""}`;
    if (
        findings.some(
            (existing) =>
                `${existing.kind}|${existing.pattern}|${existing.snippet}|${existing.source ?? ""}|${existing.producer ?? ""}` === key,
        )
    ) {
        return;
    }
    findings.push(finding);
}

export function makeSnippet(value: string): string {
    const compact = value.replace(/\s+/g, " ").trim();
    return compact.length > MAX_SNIPPET_CHARS ? `${compact.slice(0, MAX_SNIPPET_CHARS - 3)}...` : compact;
}

export function timeoutBlocks(
    timeout: unknown,
    threshold: number,
): { applies: boolean; description: string } {
    if (typeof timeout !== "number" || !Number.isFinite(timeout)) {
        return { applies: true, description: "no timeout was given" };
    }
    if (timeout > threshold) {
        return { applies: true, description: `timeout ${timeout}s is longer than ${threshold}s` };
    }
    return { applies: false, description: `timeout ${timeout}s is at most ${threshold}s` };
}

function findingLabel(kind: ShellGuardFindingKind): string {
    switch (kind) {
        case "truncator":
            return "truncating command";
        case "pager":
            return "paging command";
        case "filter":
            return "output filter";
        case "discard":
            return "output discard";
        case "stderr-redirect":
            return "stderr discard redirect";
        default:
            return "discard redirect";
    }
}

export function formatGuardReason(
    findings: ShellGuardFinding[],
    options: {
        threshold: number;
        toolName: string;
        redirectAdvice?: string;
        extraAdvice?: string;
    },
): string {
    const lines: string[] = [];
    lines.push("Blocked: this command would hide output that Pi saves.");
    lines.push("Detected pattern(s):");
    for (const item of findings.slice(0, MAX_REPORTED_FINDINGS)) {
        const source = item.source ? ` (in ${item.source})` : "";
        const producer = item.producer ? ` (after producer \`${item.producer}\`)` : "";
        lines.push(
            `- ${findingLabel(item.kind)} \`${item.pattern}\`${source}${producer} in: ${item.snippet || "(command)"}`,
        );
    }
    const hasRedirect = findings.some(
        (item) => item.kind === "redirect" || item.kind === "stderr-redirect",
    );
    lines.push(
        "Retry without the filter and let Pi capture and summarize the full output. " +
            (hasRedirect
                ? `Redirecting to a regular file is allowed. ${options.redirectAdvice ?? ""} `
                : "") +
            (options.extraAdvice ?? "") +
            `If this command is genuinely short, set timeout to ${options.threshold} seconds or less to bypass this guard, or put the filter in a separate ${options.toolName} tool call.`,
    );
    return lines.join("\n");
}
