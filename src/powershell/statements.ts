import { stageWords, type Stage } from "./tokenizer.ts";

// Cmdlets that execute a script-block argument per input object. They are
// shaping stages for their own output, but the block can still run an
// expensive producer and must contribute to pipeline risk.
export const SCRIPT_BLOCK_HOSTS = new Set([
    "foreach-object",
    "format-custom",
    "format-list",
    "format-table",
    "format-wide",
    "group-object",
    "measure-object",
    "select-object",
    "sort-object",
    "where-object",
]);

const STATEMENT_KEYWORDS = new Set([
    "catch",
    "do",
    "finally",
    "for",
    "foreach",
    "if",
    "switch",
    "try",
    "until",
    "while",
]);

// Return the statement keyword for a compound stage, or undefined for a
// regular command. `foreach` is both a statement and a ForEach-Object alias.
// Only the form with a parenthesized header is a statement.
export function statementKeyword(stage: Stage): string | undefined {
    const words = stageWords(stage);
    const first = words.find((word) => word.value !== "!");
    if (!first) return undefined;
    const keyword = first.value.toLowerCase();
    if (keyword === "foreach" && !words.some((word) => word.value.startsWith("("))) {
        return undefined;
    }
    return STATEMENT_KEYWORDS.has(keyword) ? keyword : undefined;
}

// Script-block words in a stage. Hashtables (`@{...}`) and here-strings are
// not script blocks and stay out of this list.
export function scriptBlockBodies(stage: Stage): string[] {
    return stageWords(stage)
        .map((word) => word.raw.trim())
        .filter((value) => value.startsWith("{") && value.endsWith("}"))
        .map((value) => value.slice(1, -1));
}

export function functionDefinition(stage: Stage): { name: string; body: string } | undefined {
    const words = stageWords(stage);
    const first = words.find((word) => word.value !== "!");
    if (first?.value.toLowerCase() !== "function" && first?.value.toLowerCase() !== "filter") {
        return undefined;
    }
    const firstIndex = words.indexOf(first);
    const name = words.slice(firstIndex + 1).find((word) => !word.value.startsWith("-"))?.value;
    const body = scriptBlockBodies(stage)[0];
    return name && body !== undefined ? { name, body } : undefined;
}
