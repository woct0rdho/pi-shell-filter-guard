import { isDigit, isWhitespace } from "../common/text.ts";
import {
    consumeHeredocBodies,
    readWord,
    balancingParenEnd,
    balancingDoubleParenEnd,
    backtickEnd,
    parameterExpansionEnd,
    collectSubstitutions,
} from "./lex.ts";
import { isPipe } from "./stages.ts";
import type { RedirectToken, Token } from "./token-types.ts";

export type {
    OperatorToken,
    RedirectToken,
    Stage,
    Token,
    Word,
    WordToken,
} from "./token-types.ts";

export function isAssignment(value: string): boolean {
    return /^[A-Za-z_][A-Za-z0-9_]*=/.test(value);
}

function readRedirectTarget(
    command: string,
    start: number,
    substitutions: string[],
): { end: number; value: string; raw: string } {
    let i = start;
    while (i < command.length && (isWhitespace(command[i]) || (command[i] === "\\" && command[i + 1] === "\n"))) {
        i += command[i] === "\\" ? 2 : 1;
    }
    if (i >= command.length || command[i] === "\n") {
        return { end: i, value: "", raw: "" };
    }

    // `2>&1`, `2>&-` and similar fd words.
    const fdMatch = /^[0-9]+-?/.exec(command.slice(i));
    if (fdMatch) {
        const end = i + fdMatch[0].length;
        return { end, value: fdMatch[0], raw: fdMatch[0] };
    }

    if (command[i] === "&") {
        const match = /^&[0-9-]+/.exec(command.slice(i));
        if (match) {
            const end = i + match[0].length;
            return { end, value: match[0].slice(1), raw: match[0] };
        }
        // `>&file` and `2>&file`: the `&` is part of the redirect operator,
        // and the filename follows it.
        i += 1;
    }

    // Process substitution used as a redirect target: `> >(tee log)`.
    if ((command[i] === ">" || command[i] === "<") && command[i + 1] === "(") {
        const end = balancingParenEnd(command, i + 1);
        substitutions.push(command.slice(i + 2, end - 1));
        return { end, value: command.slice(i, end), raw: command.slice(i, end) };
    }

    return readWord(command, i, substitutions);
}

function isQuotedHeredocDelimiter(raw: string): boolean {
    // Any quote or backslash in the delimiter suppresses expansion. This
    // covers <<'EOF', <<"EOF", <<\EOF, and <<$'EOF'.
    return /["'\\]/.test(raw.trim());
}

function parseRedirect(
    command: string,
    start: number,
    substitutions: string[],
): RedirectToken | undefined {
    let i = start;
    let fd: number | undefined;
    if (isDigit(command[i])) {
        const fdStart = i;
        while (isDigit(command[i])) i += 1;
        if (command[i] !== ">" && command[i] !== "<") return undefined;
        fd = Number(command.slice(fdStart, i));
    }

    if (command.startsWith("&>>", i)) {
        const opEnd = i + 3;
        const target = readRedirectTarget(command, opEnd, substitutions);
        return {
            kind: "redirect",
            op: "&>>",
            start,
            end: target.end,
            raw: command.slice(start, target.end),
            target: target.value,
            targetRaw: target.raw,
        };
    }
    if (command.startsWith("&>", i)) {
        const opEnd = i + 2;
        const target = readRedirectTarget(command, opEnd, substitutions);
        return {
            kind: "redirect",
            op: "&>",
            start,
            end: target.end,
            raw: command.slice(start, target.end),
            target: target.value,
            targetRaw: target.raw,
        };
    }

    const ops = ["<<-", "<<<", "<<", "<&", "<>", "<", "&>>", "&>", ">>", ">&", ">|", ">"];
    // Longest match first: `<<` must not be consumed as a plain `<`, and
    // `>>` must not be consumed as a plain `>`.
    const op = ops.find((candidate) => command.startsWith(candidate, i));
    if (!op) return undefined;

    const opEnd = i + op.length;
    const target = readRedirectTarget(command, opEnd, substitutions);
    const heredoc = op === "<<" || op === "<<-";
    return {
        kind: "redirect",
        op,
        fd,
        start,
        end: target.end,
        raw: command.slice(start, target.end),
        target: target.value,
        targetRaw: target.raw,
        ...(heredoc
            ? {
                  heredoc: true,
                  heredocQuoted: isQuotedHeredocDelimiter(target.raw),
              }
            : {}),
    };
}

function readConditional(command: string, start: number, substitutions: string[]): number {
    let i = start + 2;
    while (i < command.length) {
        const ch = command[i];
        if (ch === "\\") {
            i += 2;
            continue;
        }
        if (ch === "'") {
            const end = command.indexOf("'", i + 1);
            i = end < 0 ? command.length : end + 1;
            continue;
        }
        if (ch === '"') {
            i += 1;
            while (i < command.length && command[i] !== '"') {
                if (command[i] === "\\") {
                    i += 2;
                } else if (command[i] === "$" && command[i + 1] === "(") {
                    const end = balancingParenEnd(command, i + 1);
                    substitutions.push(command.slice(i + 2, Math.max(i + 2, end - 1)));
                    i = end;
                } else if (command[i] === "`") {
                    const end = backtickEnd(command, i + 1);
                    substitutions.push(command.slice(i + 1, Math.max(i + 1, end - 1)));
                    i = end;
                } else {
                    i += 1;
                }
            }
            if (i < command.length) i += 1;
            continue;
        }
        if (ch === "`") {
            const end = backtickEnd(command, i + 1);
            substitutions.push(command.slice(i + 1, Math.max(i + 1, end - 1)));
            i = end;
            continue;
        }
        if (ch === "$" && command[i + 1] === "(") {
            if (command[i + 2] === "(") {
                const end = balancingDoubleParenEnd(command, i + 1);
                collectSubstitutions(command.slice(i + 2, Math.max(i + 2, end - 2)), substitutions);
                i = end;
            } else {
                const end = balancingParenEnd(command, i + 1);
                substitutions.push(command.slice(i + 2, Math.max(i + 2, end - 1)));
                i = end;
            }
            continue;
        }
        if (ch === "$" && command[i + 1] === "{") {
            const end = parameterExpansionEnd(command, i + 2);
            collectSubstitutions(command.slice(i + 2, Math.max(i + 2, end - 1)), substitutions);
            i = end;
            continue;
        }
        if ((ch === "<" || ch === ">") && command[i + 1] === "(") {
            const end = balancingParenEnd(command, i + 1);
            substitutions.push(command.slice(i + 2, Math.max(i + 2, end - 1)));
            i = end;
            continue;
        }
        if (ch === "]" && command[i + 1] === "]") return i + 2;
        i += 1;
    }
    return command.length;
}

function readArithmeticCommand(command: string, start: number, substitutions: string[]): number {
    const end = balancingDoubleParenEnd(command, start);
    collectSubstitutions(command.slice(start + 2, Math.max(start + 2, end - 2)), substitutions);
    return end;
}

export function tokenizeShell(command: string): { tokens: Token[]; substitutions: string[] } {
    const tokens: Token[] = [];
    const substitutions: string[] = [];
    const pendingHeredocs: RedirectToken[] = [];
    let i = 0;
    let atWordStart = true;

    while (i < command.length) {
        const ch = command[i];

        if (ch === "\\" && command[i + 1] === "\n") {
            i += 2;
            continue;
        }

        if (ch === "\n") {
            tokens.push({ kind: "op", value: "\n", start: i, end: i + 1, raw: "\n" });
            i += 1;
            if (pendingHeredocs.length > 0) {
                i = consumeHeredocBodies(command, i, pendingHeredocs);
                pendingHeredocs.length = 0;
            }
            atWordStart = true;
            continue;
        }

        if (isWhitespace(ch)) {
            i += 1;
            atWordStart = true;
            continue;
        }

        if (ch === "#" && atWordStart) {
            while (i < command.length && command[i] !== "\n") i += 1;
            continue;
        }

        if (atWordStart && command.startsWith("[[", i)) {
            const end = readConditional(command, i, substitutions);
            tokens.push({
                kind: "word",
                value: command.slice(i, end),
                raw: command.slice(i, end),
                start: i,
                end,
            });
            i = end;
            atWordStart = false;
            continue;
        }

        if (atWordStart && command.startsWith("((", i)) {
            const end = readArithmeticCommand(command, i, substitutions);
            tokens.push({
                kind: "word",
                value: command.slice(i, end),
                raw: command.slice(i, end),
                start: i,
                end,
            });
            i = end;
            atWordStart = false;
            continue;
        }

        if (ch === "&" && command[i + 1] === "&") {
            tokens.push({ kind: "op", value: "&&", start: i, end: i + 2, raw: "&&" });
            i += 2;
            atWordStart = true;
            continue;
        }
        if (ch === "|" && command[i + 1] === "|") {
            tokens.push({ kind: "op", value: "||", start: i, end: i + 2, raw: "||" });
            i += 2;
            atWordStart = true;
            continue;
        }
        if (ch === "|" && command[i + 1] === "&") {
            tokens.push({ kind: "op", value: "|&", start: i, end: i + 2, raw: "|&" });
            i += 2;
            atWordStart = true;
            continue;
        }
        if (ch === "|") {
            tokens.push({ kind: "op", value: "|", start: i, end: i + 1, raw: "|" });
            i += 1;
            atWordStart = true;
            continue;
        }
        if (ch === ";") {
            tokens.push({ kind: "op", value: ";", start: i, end: i + 1, raw: ";" });
            i += 1;
            atWordStart = true;
            continue;
        }
        if (ch === "&") {
            // `&>` / `&>>` are output redirects, not background separators.
            if (command[i + 1] === ">") {
                const redirect = parseRedirect(command, i, substitutions);
                if (redirect) {
                    tokens.push(redirect);
                    i = redirect.end;
                    atWordStart = false;
                    continue;
                }
            }
            tokens.push({ kind: "op", value: "&", start: i, end: i + 1, raw: "&" });
            i += 1;
            atWordStart = true;
            continue;
        }
        if (ch === "{" && command[i + 1] === "}") {
            const last = tokens[tokens.length - 1];
            const afterFunction = last !== undefined && last.kind === "op" && last.value === ")";
            let hasStageContent = false;
            for (let j = tokens.length - 1; j >= 0; j -= 1) {
                const token = tokens[j];
                if (
                    token.kind === "op" &&
                    (token.value === ";" ||
                        token.value === "\n" ||
                        token.value === "&&" ||
                        token.value === "||" ||
                        isPipe(token))
                ) {
                    break;
                }
                hasStageContent = true;
            }
            if (hasStageContent && !afterFunction) {
                tokens.push({ kind: "word", value: "{}", raw: "{}", start: i, end: i + 2 });
                i += 2;
                atWordStart = false;
                continue;
            }
        }

        if (ch === "(" || ch === ")" || ch === "{" || ch === "}") {
            tokens.push({ kind: "op", value: ch, start: i, end: i + 1, raw: ch });
            i += 1;
            atWordStart = true;
            continue;
        }

        const processSubstitution = (ch === ">" || ch === "<") && command[i + 1] === "(";
        if (!processSubstitution && (ch === ">" || ch === "<" || (isDigit(ch) && /^[0-9]+[<>]/.test(command.slice(i))))) {
            const redirect = parseRedirect(command, i, substitutions);
            if (redirect) {
                tokens.push(redirect);
                if (redirect.heredoc) pendingHeredocs.push(redirect);
                i = redirect.end;
                atWordStart = false;
                continue;
            }
        }

        const word = readWord(command, i, substitutions);
        if (word.end === i) {
            // Defensive fallback: consume one character so a malformed token
            // cannot loop forever.
            i += 1;
            continue;
        }
        tokens.push({
            kind: "word",
            value: word.value,
            raw: word.raw,
            start: i,
            end: word.end,
        });
        i = word.end;
        atWordStart = false;
    }

    return { tokens, substitutions };
}
