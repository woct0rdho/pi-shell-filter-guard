import { isDigit, isWhitespace } from "../common/text.ts";
import {
    addHereStringSubcommands,
    addSubcommand,
    findBracketEnd,
    findHereStringEnd,
    hereStringBody,
    readDoubleQuoted,
    readSingleQuoted,
} from "./lex.ts";
import type {
    RedirectToken,
    Stage,
    Subcommand,
    Token,
    Word,
    WordToken,
} from "./token-types.ts";

export type {
    OperatorToken,
    RedirectToken,
    Stage,
    Subcommand,
    Token,
    Word,
    WordToken,
} from "./token-types.ts";

function addHashtableSubexpressions(
    content: string,
    offset: number,
    subcommands: Subcommand[],
): void {
    const nested = tokenizePowerShell(content);
    for (const subcommand of nested.subcommands) {
        if (subcommand.source !== "subexpression" && subcommand.source !== "hashtable value") continue;
        addSubcommand(
            subcommands,
            subcommand.content,
            "hashtable value",
            offset + subcommand.start,
        );
    }
}

export function readWord(
    command: string,
    start: number,
    subcommands: Subcommand[],
): { end: number; value: string; raw: string; quoted: boolean } {
    let i = start;
    let value = "";
    let sawQuote = false;
    let onlyQuoted = true;

    if (command[i] === "@" && (command[i + 1] === '"' || command[i + 1] === "'")) {
        const end = findHereStringEnd(command, i);
        const raw = command.slice(i, end);
        if (command[i + 1] === '"') {
            const body = hereStringBody(raw);
            if (body !== undefined) {
                addHereStringSubcommands(body, i + raw.indexOf("\n") + 1, subcommands);
            }
        }
        return { end, value: raw, raw, quoted: true };
    }
    if (command.startsWith("--%", i)) {
        let end = command.indexOf("\n", i);
        if (end < 0) end = command.length;
        return { end, value: command.slice(i, end), raw: command.slice(i, end), quoted: false };
    }

    while (i < command.length) {
        const ch = command[i];

        if (isWhitespace(ch) || ch === "\n" || "|;)}<>".includes(ch) || ch === "&") break;

        if (ch === "`") {
            if (command[i + 1] === "\n") {
                i += 2;
                continue;
            }
            if (i + 1 < command.length) {
                value += command[i + 1];
                onlyQuoted = false;
                i += 2;
            } else {
                value += ch;
                onlyQuoted = false;
                i += 1;
            }
            continue;
        }

        if (ch === "'") {
            sawQuote = true;
            const quoted = readSingleQuoted(command, i);
            value += quoted.value;
            i = quoted.end;
            continue;
        }

        if (ch === '"') {
            sawQuote = true;
            const quoted = readDoubleQuoted(command, i, subcommands);
            value += quoted.value;
            i = quoted.end;
            continue;
        }

        if (ch === "@" && (command[i + 1] === '"' || command[i + 1] === "'")) {
            const end = findHereStringEnd(command, i);
            const raw = command.slice(i, end);
            if (command[i + 1] === '"') {
                const body = hereStringBody(raw);
                if (body !== undefined) {
                    addHereStringSubcommands(body, i + raw.indexOf("\n") + 1, subcommands);
                }
            }
            value += raw;
            onlyQuoted = false;
            i = end;
            continue;
        }

        if (ch === "$" && command[i + 1] === "{") {
            const end = command.indexOf("}", i + 2);
            const stop = end < 0 ? command.length : end + 1;
            value += command.slice(i, stop);
            onlyQuoted = false;
            i = stop;
            continue;
        }

        if (ch === "$" && command[i + 1] === "(") {
            const end = findBracketEnd(command, i + 1);
            addSubcommand(subcommands, command.slice(i + 2, Math.max(i + 2, end - 1)), "subexpression", i);
            value += command.slice(i, end);
            onlyQuoted = false;
            i = end;
            continue;
        }

        if (ch === "@" && (command[i + 1] === "(" || command[i + 1] === "{")) {
            const openIndex = i + 1;
            const end = findBracketEnd(command, openIndex);
            // A hashtable literal is data, not a script block. Its keys and
            // quoted values must stay opaque, but nested parenthesized
            // expressions still execute. Scan only subexpressions, not
            // script-block values, to avoid false positives such as
            // `@{ tail = 1 }`.
            if (command[i + 1] === "(") {
                addSubcommand(
                    subcommands,
                    command.slice(openIndex + 1, Math.max(openIndex + 1, end - 1)),
                    "subexpression",
                    i,
                );
            } else {
                addHashtableSubexpressions(
                    command.slice(openIndex + 1, Math.max(openIndex + 1, end - 1)),
                    i + 2,
                    subcommands,
                );
            }
            value += command.slice(i, end);
            onlyQuoted = false;
            i = end;
            continue;
        }

        if (ch === "(" || ch === "{") {
            const end = findBracketEnd(command, i);
            addSubcommand(
                subcommands,
                command.slice(i + 1, Math.max(i + 1, end - 1)),
                ch === "(" ? "subexpression" : "script block",
                i,
            );
            value += command.slice(i, end);
            onlyQuoted = false;
            i = end;
            continue;
        }

        value += ch;
        onlyQuoted = false;
        i += 1;
    }

    return { end: i, value, raw: command.slice(start, i), quoted: sawQuote && onlyQuoted };
}

function parseRedirect(
    command: string,
    start: number,
    subcommands: Subcommand[],
): RedirectToken | undefined {
    let i = start;
    let fd: string | undefined;

    if (isDigit(command[i])) {
        const digitsStart = i;
        while (isDigit(command[i])) i += 1;
        if (command[i] !== ">") return undefined;
        fd = command.slice(digitsStart, i);
    } else if (command[i] === "*" && command[i + 1] === ">") {
        fd = "*";
        i += 1;
    } else if (command[i] !== ">") {
        return undefined;
    }

    let op = "";
    if (command.startsWith(">>", i)) {
        op = ">>";
        i += 2;
    } else if (command[i] === ">") {
        op = ">";
        i += 1;
    } else {
        return undefined;
    }

    while (isWhitespace(command[i])) i += 1;

    let duplication = false;
    let target = "";
    let targetQuoted = false;
    let end = i;

    if (command[i] === "&") {
        const match = /^&(\d+)/.exec(command.slice(i));
        if (match) {
            duplication = true;
            target = match[1];
            end = i + match[0].length;
        }
    }

    if (!duplication) {
        const targetWord = readWord(command, i, subcommands);
        if (targetWord.end > i) {
            target = targetWord.value;
            targetQuoted = targetWord.quoted;
            end = targetWord.end;
        }
    }

    return {
        kind: "redirect",
        op,
        fd,
        target,
        targetQuoted,
        duplication,
        start,
        end,
        raw: command.slice(start, end),
    };
}

export function tokenizePowerShell(command: string): { tokens: Token[]; subcommands: Subcommand[] } {
    const tokens: Token[] = [];
    const subcommands: Subcommand[] = [];
    let i = 0;
    let atWordStart = true;

    while (i < command.length) {
        const ch = command[i];

        if (ch === "`" && command[i + 1] === "\n") {
            i += 2;
            atWordStart = true;
            continue;
        }
        if (ch === "\n") {
            tokens.push({ kind: "op", value: "\n", start: i, end: i + 1, raw: "\n" });
            i += 1;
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
        if (ch === "<" && command[i + 1] === "#") {
            const end = command.indexOf("#>", i + 2);
            i = end < 0 ? command.length : end + 2;
            atWordStart = true;
            continue;
        }

        if (command.startsWith("&&", i)) {
            tokens.push({ kind: "op", value: "&&", start: i, end: i + 2, raw: "&&" });
            i += 2;
            atWordStart = true;
            continue;
        }
        if (command.startsWith("||", i)) {
            tokens.push({ kind: "op", value: "||", start: i, end: i + 2, raw: "||" });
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
            tokens.push({ kind: "op", value: "&", start: i, end: i + 1, raw: "&" });
            i += 1;
            atWordStart = true;
            continue;
        }

        if (ch === "(" || ch === "{") {
            const end = findBracketEnd(command, i);
            addSubcommand(
                subcommands,
                command.slice(i + 1, Math.max(i + 1, end - 1)),
                ch === "(" ? "subexpression" : "script block",
                i,
            );
            tokens.push({
                kind: "word",
                value: command.slice(i, end),
                raw: command.slice(i, end),
                quoted: false,
                start: i,
                end,
            });
            i = end;
            atWordStart = false;
            continue;
        }

        if (ch === ")" || ch === "}") {
            i += 1;
            atWordStart = true;
            continue;
        }

        if (ch === ">" || (isDigit(ch) && /^[0-9]+>/.test(command.slice(i))) || (ch === "*" && command[i + 1] === ">")) {
            const redirect = parseRedirect(command, i, subcommands);
            if (redirect) {
                tokens.push(redirect);
                i = redirect.end;
                atWordStart = false;
                continue;
            }
        }

        const word = readWord(command, i, subcommands);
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
            quoted: word.quoted,
            start: i,
            end: word.end,
        });
        i = word.end;
        atWordStart = false;
    }

    return { tokens, subcommands };
}

function isCallOperatorContext(current: Token[]): boolean {
    if (current.length === 0) return true;
    const last = current[current.length - 1];
    if (last.kind === "word" && /=\s*$/.test(last.value)) return true;
    return last.kind === "op" && ["|", ";", "&&", "||"].includes(last.value);
}

export function splitStages(command: string, tokens: Token[]): Stage[] {
    const stages: Stage[] = [];
    let current: Token[] = [];
    let pipedInput = false;

    const flush = (): void => {
        if (current.length === 0) {
            pipedInput = false;
            return;
        }
        const start = current[0].start;
        const end = current[current.length - 1].end;
        stages.push({ tokens: current, pipedInput, snippet: command.slice(start, end).trim() });
        current = [];
        pipedInput = false;
    };

    for (const token of tokens) {
        if (token.kind === "op") {
            if (token.value === "|") {
                flush();
                pipedInput = true;
                continue;
            }
            if (token.value === "&") {
                if (isCallOperatorContext(current)) {
                    current.push(token);
                    continue;
                }
                flush();
                pipedInput = false;
                continue;
            }
            if (token.value === "\n" && pipedInput && current.length === 0) {
                // A newline immediately after `|` continues the pipeline.
                continue;
            }
            if (token.value === ";" || token.value === "\n" || token.value === "&&" || token.value === "||") {
                flush();
                pipedInput = false;
                continue;
            }
        }
        current.push(token);
    }
    flush();
    return stages;
}

export function stageWords(stage: Stage): Word[] {
    return stage.tokens
        .filter((token): token is WordToken => token.kind === "word")
        .filter((token) => token.value !== "!")
        .map((token) => ({ value: token.value, raw: token.raw, quoted: token.quoted }));
}
