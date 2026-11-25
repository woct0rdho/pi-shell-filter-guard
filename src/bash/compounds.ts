import { stageWords } from "./stages.ts";
import type { Stage } from "./token-types.ts";

export type CompoundFrame = {
    close: "done" | "fi" | "}" | ")";
    risky: boolean;
    functionName?: string;
};

export function functionNameFromStage(stage: Stage): string | undefined {
    const words = stageWords(stage);
    if (words[0]?.value === "function" && words[1]) return words[1].value;
    if (
        words[0] &&
        stage.tokens[1]?.kind === "op" &&
        stage.tokens[1].value === "(" &&
        stage.tokens[2]?.kind === "op" &&
        stage.tokens[2].value === ")"
    ) {
        return words[0].value;
    }
    return undefined;
}

export function stageAfterBrace(stage: Stage): Stage | undefined {
    const index = stage.tokens.findIndex((token) => token.kind === "op" && token.value === "{");
    if (index < 0 || index + 1 >= stage.tokens.length) return undefined;
    return { ...stage, tokens: stage.tokens.slice(index + 1) };
}

function firstStageWord(stage: Stage): string | undefined {
    return stageWords(stage).find((word) => word.value !== "!")?.value;
}

export function compoundOpener(stage: Stage): CompoundFrame["close"] | undefined {
    if (stage.tokens.some((token) => token.kind === "op" && token.value === "{")) return "}";
    const firstToken = stage.tokens[0];
    if (firstToken?.kind === "op" && firstToken.value === "(") return ")";
    const words = stageWords(stage);
    let i = 0;
    while (i < words.length && ["do", "then", "else", "elif", "!"].includes(words[i].value)) i += 1;
    const first = words[i]?.value;
    if (first === "if") return "fi";
    if (["for", "select", "until", "while"].includes(first ?? "")) return "done";
    return undefined;
}

export function compoundCloser(stage: Stage): CompoundFrame["close"] | undefined {
    const first = firstStageWord(stage);
    if (first === "done" || first === "fi") return first;
    const last = stage.tokens[stage.tokens.length - 1];
    if (last?.kind === "op" && (last.value === "}" || last.value === ")")) return last.value;
    return undefined;
}
