import { readWord } from "./lex.ts";
import { stageWords } from "./stages.ts";
import type { Stage } from "./token-types.ts";

export type BashVariable = {
    risky: boolean;
    value?: string;
    name?: string;
};

export type ScriptRisk = (script: string) => boolean;

export function expandedVariableNames(raw: string): string[] {
    const text = raw.replace(/\\\$/g, "").replace(/'[^']*'/g, "");
    const names: string[] = [];
    const pattern = /\$(?:\{)?([A-Za-z_][A-Za-z0-9_:]*|[0-9@*#?$!-])/g;
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(text)) !== null) names.push(match[1]);
    return names;
}

function wholeVariableName(value: string): string | undefined {
    return /^\$(?:\{)?([A-Za-z_][A-Za-z0-9_:]*)(?:\})?$/.exec(value.trim())?.[1];
}

export function resolveBashVariable(
    value: string,
    variables: ReadonlyMap<string, BashVariable>,
    seen: Set<string> = new Set(),
): string | undefined {
    const name = wholeVariableName(value);
    if (!name || seen.has(name)) return undefined;
    const variable = variables.get(name);
    if (variable?.value === undefined) return undefined;
    return resolveBashVariable(variable.value, variables, new Set([...seen, name])) ?? variable.value;
}

export function resolveBashWord(value: string, variables: ReadonlyMap<string, BashVariable>): string {
    return resolveBashVariable(value, variables) ?? value;
}

export function stageVariableRisk(
    stage: Stage,
    variables: ReadonlyMap<string, BashVariable>,
): boolean {
    return stageWords(stage).some((word) =>
        expandedVariableNames(word.raw).some((name) => variables.get(name)?.risky === true),
    );
}

function wordRisk(
    raw: string,
    variables: ReadonlyMap<string, BashVariable>,
    scriptRisk: ScriptRisk,
): boolean {
    const substitutions: string[] = [];
    readWord(raw, 0, substitutions);
    return (
        substitutions.some((substitution) => scriptRisk(substitution)) ||
        expandedVariableNames(raw).some((name) => variables.get(name)?.risky === true)
    );
}

function arrayAssignment(
    stage: Stage,
    variables: Map<string, BashVariable>,
    scriptRisk: ScriptRisk,
): void {
    for (let index = 0; index < stage.tokens.length - 1; index += 1) {
        const token = stage.tokens[index];
        const open = stage.tokens[index + 1];
        if (token.kind !== "word" || open.kind !== "op" || open.value !== "(") continue;

        const match = /^([A-Za-z_][A-Za-z0-9_]*)=$/.exec(token.value);
        if (!match) continue;

        let depth = 0;
        let end = index + 1;
        for (; end < stage.tokens.length; end += 1) {
            const current = stage.tokens[end];
            if (current.kind !== "op") continue;
            if (current.value === "(") depth += 1;
            if (current.value === ")") {
                depth -= 1;
                if (depth === 0) break;
            }
        }

        const body = stage.tokens.slice(index + 2, Math.max(index + 2, end));
        const risky = body.some(
            (item) =>
                item.kind === "word" &&
                wordRisk(item.raw, variables, scriptRisk),
        );
        variables.set(match[1], {
            risky,
            ...(risky ? { name: "array command substitution" } : {}),
        });
    }
}

function redirectedInputRisk(
    stage: Stage,
    variables: ReadonlyMap<string, BashVariable>,
    scriptRisk: ScriptRisk,
): boolean {
    return stage.tokens.some((token) => {
        if (token.kind !== "redirect") return false;
        if (token.op === "<" || token.op === "<>" || token.op === "<<<") {
            return wordRisk(token.targetRaw ?? token.target ?? "", variables, scriptRisk);
        }
        return false;
    });
}

function markPositional(risky: boolean, variables: Map<string, BashVariable>): void {
    if (!risky) return;
    for (const name of ["@", "*", "1", "2", "3", "4", "5", "6", "7", "8", "9"]) {
        variables.set(name, { risky: true, name: "command substitution" });
    }
}

function updateSetPositionals(
    stage: Stage,
    variables: Map<string, BashVariable>,
    scriptRisk: ScriptRisk,
): void {
    const words = stageWords(stage);
    if (words[0]?.value !== "set") return;
    const separator = words.findIndex((word) => word.value === "--");
    if (separator < 0) return;
    const risky = words
        .slice(separator + 1)
        .some((word) => wordRisk(word.raw, variables, scriptRisk));
    markPositional(risky, variables);
}

function updateBufferVariables(
    stage: Stage,
    variables: Map<string, BashVariable>,
    scriptRisk: ScriptRisk,
    inputRisky: boolean,
): void {
    const words = stageWords(stage);
    const name = words[0]?.value;
    if (name !== "mapfile" && name !== "readarray" && name !== "read") return;

    const risky =
        inputRisky ||
        redirectedInputRisk(stage, variables, scriptRisk) ||
        words.some((word) => wordRisk(word.raw, variables, scriptRisk));

    if (name === "read") {
        const arrayIndex = words.findIndex((word) => word.value === "-a" || word.value.startsWith("-a"));
        if (arrayIndex < 0) return;
        const arrayName = words[arrayIndex]?.value.length > 2
            ? words[arrayIndex].value.slice(2)
            : words[arrayIndex + 1]?.value;
        if (arrayName) variables.set(arrayName, { risky, ...(risky ? { name: "command substitution" } : {}) });
        return;
    }

    const options = new Set(["-C", "-O", "-c", "-d", "-n", "-s", "-u"]);
    let index = 1;
    while (index < words.length) {
        const value = words[index].value;
        if (value === "--") {
            index += 1;
            break;
        }
        if (value.startsWith("-") && value !== "-") {
            index += 1;
            if (options.has(value) && index < words.length) index += 1;
            continue;
        }
        break;
    }
    const arrayName = words[index]?.value ?? "MAPFILE";
    variables.set(arrayName, { risky, ...(risky ? { name: "command substitution" } : {}) });
}

export function updateAssignmentVariables(
    stage: Stage,
    variables: Map<string, BashVariable>,
    scriptRisk: ScriptRisk,
    inputRisky = false,
): void {
    for (const word of stageWords(stage)) {
        const assignment = /^([A-Za-z_][A-Za-z0-9_]*)=([\s\S]*)$/.exec(word.value);
        if (!assignment) continue;
        const substitutions: string[] = [];
        readWord(word.raw, 0, substitutions);
        const risky =
            substitutions.some((substitution) => scriptRisk(substitution)) ||
            expandedVariableNames(assignment[2]).some((name) => variables.get(name)?.risky === true);
        const literal =
            substitutions.length === 0 && !/[$`]/.test(assignment[2])
                ? assignment[2]
                : undefined;
        variables.set(assignment[1], {
            risky,
            ...(literal !== undefined ? { value: literal } : {}),
            ...(risky ? { name: "command substitution" } : {}),
        });
    }
    arrayAssignment(stage, variables, scriptRisk);
    updateSetPositionals(stage, variables, scriptRisk);
    updateBufferVariables(stage, variables, scriptRisk, inputRisky);
}
