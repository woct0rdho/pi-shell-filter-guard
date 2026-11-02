import { isWhitespace } from "../common/text.ts";
import type { Subcommand } from "./token-types.ts";

export function addSubcommand(list: Subcommand[], content: string, source: string, start: number): void {
    if (content.trim()) list.push({ content, source, start });
}

function decodeEscape(ch: string | undefined): string {
    switch (ch) {
        case "n":
            return "\n";
        case "t":
            return "\t";
        case "r":
            return "\r";
        case "0":
            return "\0";
        case "a":
            return "\x07";
        case "b":
            return "\b";
        case "f":
            return "\f";
        case "v":
            return "\v";
        case "e":
            return "\x1b";
        default:
            return ch ?? "";
    }
}

export function findHereStringEnd(command: string, start: number): number {
    const quote = command[start + 1];
    const close = `${quote}@`;
    let lineEnd = command.indexOf("\n", start + 2);
    while (lineEnd >= 0) {
        const lineStart = lineEnd + 1;
        let nextBreak = command.indexOf("\n", lineStart);
        if (nextBreak < 0) nextBreak = command.length;
        const line = command.slice(lineStart, nextBreak);
        if (line.startsWith(close)) {
            // PowerShell allows more tokens after the closing marker on the
            // same line, for example `"@ -ReferencedAssemblies X`. The marker
            // itself must be the first character of the line.
            return lineStart + close.length;
        }
        if (nextBreak >= command.length) break;
        lineEnd = nextBreak;
    }
    return command.length;
}

export function hereStringBody(value: string): string | undefined {
    const opening = /^@(['"])\r?\n/.exec(value);
    if (!opening) return undefined;
    const close = `${opening[1]}@`;
    let lineStart = opening[0].length;
    while (lineStart <= value.length) {
        let lineEnd = value.indexOf("\n", lineStart);
        if (lineEnd < 0) lineEnd = value.length;
        const line = value.slice(lineStart, lineEnd).replace(/\r$/, "");
        if (line.startsWith(close)) return value.slice(opening[0].length, lineStart);
        if (lineEnd >= value.length) break;
        lineStart = lineEnd + 1;
    }
    return undefined;
}

export function addHereStringSubcommands(
    body: string,
    offset: number,
    subcommands: Subcommand[],
): void {
    let index = 0;
    while (index < body.length) {
        if (body[index] === "`") {
            index += 2;
            continue;
        }
        if (body[index] === "$" && body[index + 1] === "(") {
            const end = findBracketEnd(body, index + 1);
            addSubcommand(
                subcommands,
                body.slice(index + 2, Math.max(index + 2, end - 1)),
                "here-string",
                offset + index,
            );
            index = end;
            continue;
        }
        index += 1;
    }
}

function skipSingleQuoted(command: string, start: number): number {
    let i = start + 1;
    while (i < command.length) {
        if (command[i] === "'") {
            if (command[i + 1] === "'") {
                i += 2;
                continue;
            }
            return i + 1;
        }
        i += 1;
    }
    return command.length;
}

function skipDoubleQuoted(command: string, start: number): number {
    let i = start + 1;
    while (i < command.length) {
        const ch = command[i];
        if (ch === "`") {
            i += 2;
            continue;
        }
        if (ch === '"') {
            if (command[i + 1] === '"') {
                i += 2;
                continue;
            }
            return i + 1;
        }
        if (ch === "$" && command[i + 1] === "(") {
            i = findBracketEnd(command, i + 1);
            continue;
        }
        i += 1;
    }
    return command.length;
}

// Given the index of an opening `(` or `{`, return the index just past its
// matching close. Strings, here-strings, comments, and nested brackets are
// skipped so operators inside them are not mistaken for structure.
export function findBracketEnd(command: string, openIndex: number): number {
    const stack: string[] = [];
    let i = openIndex;
    let atWordStart = true;

    while (i < command.length) {
        const ch = command[i];

        if (ch === "`") {
            i += 2;
            continue;
        }
        if (ch === "\n") {
            atWordStart = true;
            i += 1;
            continue;
        }
        if (isWhitespace(ch)) {
            atWordStart = true;
            i += 1;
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
        if (ch === "'") {
            i = skipSingleQuoted(command, i);
            atWordStart = false;
            continue;
        }
        if (ch === '"') {
            i = skipDoubleQuoted(command, i);
            atWordStart = false;
            continue;
        }
        if (ch === "@" && (command[i + 1] === '"' || command[i + 1] === "'")) {
            i = findHereStringEnd(command, i);
            atWordStart = false;
            continue;
        }
        if (ch === "$" && command[i + 1] === "{") {
            const end = command.indexOf("}", i + 2);
            i = end < 0 ? command.length : end + 1;
            atWordStart = false;
            continue;
        }
        if (ch === "(" || ch === "{") {
            stack.push(ch === "(" ? ")" : "}");
            i += 1;
            atWordStart = true;
            continue;
        }
        if (ch === ")" || ch === "}") {
            if (stack.length > 0 && stack[stack.length - 1] === ch) {
                stack.pop();
                if (stack.length === 0) return i + 1;
            }
            i += 1;
            atWordStart = true;
            continue;
        }

        i += 1;
        atWordStart = false;
    }

    return command.length;
}

export function readSingleQuoted(command: string, start: number): { end: number; value: string } {
    let i = start + 1;
    let value = "";
    while (i < command.length) {
        if (command[i] === "'") {
            if (command[i + 1] === "'") {
                value += "'";
                i += 2;
                continue;
            }
            return { end: i + 1, value };
        }
        value += command[i];
        i += 1;
    }
    return { end: i, value };
}

export function readDoubleQuoted(
    command: string,
    start: number,
    subcommands: Subcommand[],
): { end: number; value: string } {
    let i = start + 1;
    let value = "";
    while (i < command.length) {
        const ch = command[i];

        if (ch === "`") {
            if (command[i + 1] === "\n") {
                i += 2;
                continue;
            }
            value += decodeEscape(command[i + 1]);
            i += 2;
            continue;
        }
        if (ch === '"') {
            if (command[i + 1] === '"') {
                value += '"';
                i += 2;
                continue;
            }
            return { end: i + 1, value };
        }
        if (ch === "$" && command[i + 1] === "(") {
            const end = findBracketEnd(command, i + 1);
            addSubcommand(subcommands, command.slice(i + 2, Math.max(i + 2, end - 1)), "subexpression", i);
            value += command.slice(i, end);
            i = end;
            continue;
        }
        value += ch;
        i += 1;
    }
    return { end: i, value };
}
