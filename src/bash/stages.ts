import { SHELL_KEYWORDS } from "./constants.ts";
import type { Stage, Token, Word, WordToken } from "./token-types.ts";

function isGroupToken(token: Token): boolean {
    return token.kind === "op" && ["(", ")", "{", "}"].includes(token.value);
}

function isSeparator(token: Token): boolean {
    return token.kind === "op" && [";", "&&", "||", "&", "\n"].includes(token.value);
}

export function isPipe(token: Token): boolean {
    return token.kind === "op" && (token.value === "|" || token.value === "|&");
}

export function splitStages(command: string, tokens: Token[]): Stage[] {
    const stages: Stage[] = [];
    let current: Token[] = [];
    let pipedInput = false;
    let caseState: "none" | "header" | "pattern" | "body" = "none";

    const flush = (): void => {
        if (current.length === 0) {
            pipedInput = false;
            return;
        }
        const start = current[0].start;
        const end = current[current.length - 1].end;
        const snippet = command.slice(start, end).trim();
        stages.push({ tokens: current, pipedInput, start, end, snippet });
        current = [];
        pipedInput = false;
    };

    for (let index = 0; index < tokens.length; index += 1) {
        const token = tokens[index];

        if (
            caseState === "none" &&
            token.kind === "word" &&
            token.value === "case" &&
            current.every(
                (item) =>
                    (item.kind === "word" && SHELL_KEYWORDS.has(item.value)) ||
                    (item.kind === "op" && isGroupToken(item)),
            )
        ) {
            caseState = "header";
            current = [];
            pipedInput = false;
            continue;
        }
        if (caseState === "header") {
            if (token.kind === "word" && token.value === "in") caseState = "pattern";
            continue;
        }
        if (caseState === "pattern") {
            if (token.kind === "op" && token.value === ")") {
                caseState = "body";
                current = [];
            } else if (token.kind === "word" && token.value === "esac") {
                caseState = "none";
                current = [];
            }
            continue;
        }
        if (caseState === "body") {
            if (token.kind === "word" && token.value === "esac" && current.length === 0) {
                caseState = "none";
                current = [];
                continue;
            }
            const next = tokens[index + 1];
            if (
                token.kind === "op" &&
                token.value === ";" &&
                next?.kind === "op" &&
                (next.value === ";" || next.value === "&")
            ) {
                flush();
                caseState = "pattern";
                index += 1;
                continue;
            }
        }

        if (isPipe(token)) {
            flush();
            pipedInput = true;
            continue;
        }
        // A newline immediately after `|` is a line continuation, not a
        // command separator.
        if (token.kind === "op" && token.value === "\n" && pipedInput && current.length === 0) {
            continue;
        }
        if (isSeparator(token)) {
            flush();
            pipedInput = false;
            continue;
        }
        if (isGroupToken(token)) {
            current.push(token);
            continue;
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
        .map((token) => ({ value: token.value, raw: token.raw }));
}
