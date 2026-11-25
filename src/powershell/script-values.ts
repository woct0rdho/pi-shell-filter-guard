import { readWord } from "./tokenizer.ts";

export function literalStringValue(value: string): string {
    const parsed = readWord(value, 0, []);
    return parsed.end === value.length ? parsed.value : value;
}
