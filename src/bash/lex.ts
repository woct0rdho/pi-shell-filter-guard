import { isWhitespace } from "../common/text.ts";
import type { RedirectToken } from "./tokenizer.ts";

// Read heredoc bodies after the command line that declared them. The bodies
// are not shell words. Consuming them here keeps their contents out of the
// token stream. The body is kept on the redirect token so the analyzer can
// decide whether it is data, an executable script, or an unquoted heredoc
// whose expansions still run.
export function consumeHeredocBodies(command: string, start: number, pending: RedirectToken[]): number {
    let i = start;
    for (const token of pending) {
        const delimiter = token.target ?? "";
        let body = "";
        while (i <= command.length) {
            let lineEnd = command.indexOf("\n", i);
            if (lineEnd < 0) lineEnd = command.length;
            const line = command.slice(i, lineEnd);
            const bodyLine = token.op === "<<-" ? line.replace(/^\t+/, "") : line;
            const candidate = bodyLine.replace(/\r$/, "");
            if (candidate === delimiter) {
                i = lineEnd < command.length ? lineEnd + 1 : lineEnd;
                break;
            }
            body += `${bodyLine}${lineEnd < command.length ? "\n" : ""}`;
            i = lineEnd < command.length ? lineEnd + 1 : command.length;
            if (lineEnd >= command.length) break;
        }
        token.heredocBody = body;
    }
    return i;
}

// Read a shell word, decoding quotes and extracting command substitutions.
export function readWord(
    command: string,
    start: number,
    substitutions: string[],
): { end: number; value: string; raw: string } {
    let i = start;
    let value = "";

    while (i < command.length) {
        const ch = command[i];

        // Bash extglob word: `@(a|b)`, `?(...)`, `*(...)`, `+(...)`,
        // `!(...)`. A `|` inside this group is part of the pattern, not a
        // pipeline. `! (cmd)` with whitespace remains the negation operator.
        if ("@+?*!".includes(ch) && command[i + 1] === "(") {
            const end = balancingParenEnd(command, i + 1);
            value += command.slice(i, end);
            i = end;
            continue;
        }

        // Process substitution used as an argument, for example
        // `diff <(cmd) <(cmd2)` or `cmd >(tee log)`. It is a word, not a
        // redirect.
        if ((ch === ">" || ch === "<") && command[i + 1] === "(") {
            const end = balancingParenEnd(command, i + 1);
            substitutions.push(command.slice(i + 2, end - 1));
            value += command.slice(i, end);
            i = end;
            continue;
        }

        if (isWhitespace(ch) || ch === "\n" || "|&;(){}<>".includes(ch)) break;

        if (ch === "\\") {
            if (command[i + 1] === "\n") {
                i += 2;
                continue;
            }
            if (i + 1 < command.length) {
                value += command[i + 1];
                i += 2;
            } else {
                value += ch;
                i += 1;
            }
            continue;
        }

        if (ch === "'") {
            const end = command.indexOf("'", i + 1);
            if (end < 0) {
                value += command.slice(i + 1);
                i = command.length;
            } else {
                value += command.slice(i + 1, end);
                i = end + 1;
            }
            continue;
        }

        if (ch === '"') {
            i += 1;
            while (i < command.length && command[i] !== '"') {
                const inner = command[i];
                if (inner === "\\") {
                    const next = command[i + 1];
                    if (next === "\n") {
                        i += 2;
                    } else if (next === '"' || next === "\\" || next === "$" || next === "`") {
                        value += next;
                        i += 2;
                    } else {
                        value += inner;
                        i += 1;
                    }
                } else if (inner === "$" && command[i + 1] === "(" && command[i + 2] !== "(") {
                    const end = balancingParenEnd(command, i + 1);
                    substitutions.push(command.slice(i + 2, end - 1));
                    value += command.slice(i, end);
                    i = end;
                } else if (inner === "$" && command[i + 1] === "{") {
                    const end = parameterExpansionEnd(command, i + 2);
                    collectSubstitutions(command.slice(i + 2, Math.max(i + 2, end - 1)), substitutions);
                    value += command.slice(i, end);
                    i = end;
                } else if (inner === "`") {
                    const end = backtickEnd(command, i + 1);
                    substitutions.push(command.slice(i + 1, end - 1));
                    value += command.slice(i, end);
                    i = end;
                } else {
                    value += inner;
                    i += 1;
                }
            }
            if (i < command.length) i += 1; // closing quote
            continue;
        }

        if (ch === "$" && command[i + 1] === "'") {
            let end = i + 2;
            while (end < command.length) {
                if (command[end] === "\\") {
                    end += 2;
                    continue;
                }
                if (command[end] === "'") break;
                end += 1;
            }
            if (end >= command.length) {
                value += command.slice(i + 2);
                i = command.length;
            } else {
                value += decodeAnsiC(command.slice(i + 2, end));
                i = end + 1;
            }
            continue;
        }

        if (ch === "$" && command[i + 1] === "(" && command[i + 2] === "(") {
            // Arithmetic expansion: `|` and `<<` inside are operators, not pipes
            // or redirects. Command substitutions inside it still execute.
            const end = balancingDoubleParenEnd(command, i + 1);
            collectSubstitutions(command.slice(i + 2, Math.max(i + 2, end - 1)), substitutions);
            value += command.slice(i, end);
            i = end;
            continue;
        }

        if (ch === "$" && command[i + 1] === "(") {
            const end = balancingParenEnd(command, i + 1);
            substitutions.push(command.slice(i + 2, end - 1));
            value += command.slice(i, end);
            i = end;
            continue;
        }

        if (ch === "`") {
            const end = backtickEnd(command, i + 1);
            substitutions.push(command.slice(i + 1, end - 1));
            value += command.slice(i, end);
            i = end;
            continue;
        }

        if (ch === "$" && command[i + 1] === "{" ) {
            const end = parameterExpansionEnd(command, i + 2);
            collectSubstitutions(command.slice(i + 2, Math.max(i + 2, end - 1)), substitutions);
            value += command.slice(i, end);
            i = end;
            continue;
        }

        value += ch;
        i += 1;
    }

    return { end: i, value, raw: command.slice(start, i) };
}

function decodeAnsiC(value: string): string {
    return value.replace(/\\(.)/g, (_match, ch: string) => {
        if (ch === "n") return "\n";
        if (ch === "t") return "\t";
        if (ch === "r") return "\r";
        return ch;
    });
}

type HeredocSpec = {
    delimiter: string;
    stripTabs: boolean;
};

function heredocSpecAt(command: string, start: number): { spec: HeredocSpec; end: number } | undefined {
    if (command[start] !== "<" || command[start + 1] !== "<") return undefined;
    if (command[start + 2] === "<") return undefined;
    let i = start + 2;
    let stripTabs = false;
    if (command[i] === "-") {
        stripTabs = true;
        i += 1;
    }
    while (isWhitespace(command[i]) || command[i] === "\n") i += 1;
    let delimiter = "";
    while (i < command.length) {
        const ch = command[i];
        if (isWhitespace(ch) || ch === "\n" || "|&;()<>".includes(ch)) break;
        if (ch === "\\") {
            if (i + 1 < command.length) delimiter += command[i + 1];
            i += 2;
            continue;
        }
        if (ch === "'" || ch === '"') {
            const quote = ch;
            i += 1;
            while (i < command.length && command[i] !== quote) {
                if (quote === '"' && command[i] === "\\" && i + 1 < command.length) {
                    delimiter += command[i + 1];
                    i += 2;
                } else {
                    delimiter += command[i];
                    i += 1;
                }
            }
            if (i < command.length) i += 1;
            continue;
        }
        delimiter += ch;
        i += 1;
    }
    if (!delimiter) return undefined;
    return { spec: { delimiter, stripTabs }, end: i };
}

function skipHeredocBodies(command: string, start: number, pending: HeredocSpec[]): number {
    let i = start;
    for (const spec of pending) {
        while (i <= command.length) {
            let lineEnd = command.indexOf("\n", i);
            if (lineEnd < 0) lineEnd = command.length;
            const line = command.slice(i, lineEnd);
            const candidate = (spec.stripTabs ? line.replace(/^\t+/, "") : line).replace(/\r$/, "");
            i = lineEnd < command.length ? lineEnd + 1 : lineEnd;
            if (candidate === spec.delimiter || lineEnd >= command.length) break;
        }
    }
    return i;
}

export function balancingParenEnd(command: string, openIndex: number): number {
    let depth = 0;
    let quote: "'" | '"' | "`" | undefined;
    let atWordStart = true;
    const pendingHeredocs: HeredocSpec[] = [];
    for (let i = openIndex; i < command.length; i += 1) {
        const ch = command[i];
        if (quote) {
            if (ch === "\\" && quote !== "'") {
                i += 1;
            } else if (ch === quote) {
                quote = undefined;
                atWordStart = false;
            }
            continue;
        }
        if (ch === "\\") {
            i += 1;
            atWordStart = false;
            continue;
        }
        if (ch === "\n") {
            i += 1;
            if (pendingHeredocs.length > 0) {
                i = skipHeredocBodies(command, i, pendingHeredocs);
                pendingHeredocs.length = 0;
            }
            atWordStart = true;
            i -= 1;
            continue;
        }
        if (isWhitespace(ch)) {
            atWordStart = true;
            continue;
        }
        if (ch === "#" && atWordStart) {
            while (i < command.length && command[i] !== "\n") i += 1;
            atWordStart = true;
            continue;
        }
        if (ch === "'" || ch === '"' || ch === "`") {
            quote = ch;
            atWordStart = false;
            continue;
        }
        if (ch === "<" && command[i + 1] === "<") {
            const heredoc = heredocSpecAt(command, i);
            if (heredoc) {
                pendingHeredocs.push(heredoc.spec);
                i = heredoc.end - 1;
                atWordStart = false;
                continue;
            }
        }
        if (ch === "(") {
            depth += 1;
            atWordStart = true;
        } else if (ch === ")") {
            depth -= 1;
            if (depth === 0) return i + 1;
            atWordStart = true;
        } else {
            atWordStart = "|&;<>{}()".includes(ch);
        }
    }
    return command.length;
}

export function balancingDoubleParenEnd(command: string, openIndex: number): number {
    // openIndex points at the first `(` of `$(())`.
    let depth = 0;
    for (let i = openIndex; i < command.length; i += 1) {
        if (command[i] === "(") depth += 1;
        else if (command[i] === ")") {
            depth -= 1;
            if (depth === 0) {
                return i < command.length - 1 && command[i + 1] === ")" ? i + 2 : i + 1;
            }
        }
    }
    return command.length;
}

export function backtickEnd(command: string, start: number): number {
    for (let i = start; i < command.length; i += 1) {
        if (command[i] === "\\") {
            i += 1;
        } else if (command[i] === "`") {
            return i + 1;
        }
    }
    return command.length;
}

export function parameterExpansionEnd(command: string, start: number): number {
    let depth = 0;
    for (let i = start; i < command.length; i += 1) {
        if (command[i] === "\\") {
            i += 1;
        } else if (command[i] === "{") {
            depth += 1;
        } else if (command[i] === "}") {
            if (depth === 0) return i + 1;
            depth -= 1;
        }
    }
    return command.length;
}

// Find command substitutions nested inside a parameter or arithmetic
// expansion. These execute even though the surrounding text is one shell
// word, so they need the same analysis as top-level `$()` and backticks.
export function collectSubstitutions(text: string, substitutions: string[]): void {
    let i = 0;
    while (i < text.length) {
        const ch = text[i];
        if (ch === "\\") {
            i += 2;
            continue;
        }
        if (ch === "'") {
            const end = text.indexOf("'", i + 1);
            i = end < 0 ? text.length : end + 1;
            continue;
        }
        if (ch === "`") {
            const end = backtickEnd(text, i + 1);
            substitutions.push(text.slice(i + 1, Math.max(i + 1, end - 1)));
            i = end;
            continue;
        }
        if (ch === "$" && text[i + 1] === "(") {
            if (text[i + 2] === "(") {
                const end = balancingDoubleParenEnd(text, i + 1);
                collectSubstitutions(text.slice(i + 2, Math.max(i + 2, end - 1)), substitutions);
                i = end;
            } else {
                const end = balancingParenEnd(text, i + 1);
                substitutions.push(text.slice(i + 2, Math.max(i + 2, end - 1)));
                i = end;
            }
            continue;
        }
        if (ch === "$" && text[i + 1] === "{") {
            const end = parameterExpansionEnd(text, i + 2);
            collectSubstitutions(text.slice(i + 2, Math.max(i + 2, end - 1)), substitutions);
            i = end;
            continue;
        }
        i += 1;
    }
}

