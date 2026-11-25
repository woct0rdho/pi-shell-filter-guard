import { compoundCloser, compoundOpener, functionNameFromStage, stageAfterBrace } from "./compounds.ts";
import { SHELL_KEYWORDS } from "./constants.ts";
import { stageWords } from "./stages.ts";
import { isAssignment } from "./tokenizer.ts";
import type { Stage } from "./token-types.ts";

export type FunctionBlock = {
    name: string;
    body: string;
    start: number;
    end: number;
};

// Find top-level function definitions and their stage ranges. Nested function
// definitions stay part of the outer body, just as they do at runtime.
export function functionBlocks(stages: Stage[]): FunctionBlock[] {
    const blocks: FunctionBlock[] = [];
    let active: { name: string; nesting: string[]; body: string[]; start: number } | undefined;

    for (let index = 0; index < stages.length; index += 1) {
        const stage = stages[index];
        if (active) {
            const snippet = stage.snippet?.trim();
            if (snippet) active.body.push(snippet);
            const opener = compoundOpener(stage);
            if (opener) active.nesting.push(opener);
            if (compoundCloser(stage)) {
                active.nesting.pop();
                if (active.nesting.length === 0) {
                    blocks.push({
                        name: active.name,
                        body: active.body.join("\n"),
                        start: active.start,
                        end: index,
                    });
                    active = undefined;
                }
            }
            continue;
        }

        const opener = compoundOpener(stage);
        const name = opener === "}" ? functionNameFromStage(stage) : undefined;
        if (!name) continue;
        active = { name, nesting: [opener ?? "}"], body: [], start: index };
        const body = stageAfterBrace(stage);
        if (body) {
            const words = stageWords(body);
            if (words.length > 0) active.body.push(words.map((word) => word.raw ?? word.value).join(" "));
        }
    }
    return blocks;
}

export function isFunctionCalled(
    name: string,
    stages: Stage[],
    blocks: FunctionBlock[],
): boolean {
    return stages.some((stage, index) => {
        if (blocks.some((block) => index >= block.start && index <= block.end)) return false;
        const first = stageWords(stage).find(
            (word) =>
                word.value !== "!" &&
                !isAssignment(word.value) &&
                !SHELL_KEYWORDS.has(word.value),
        );
        return first?.value === name;
    });
}
