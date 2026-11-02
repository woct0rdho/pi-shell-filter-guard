// Small lexical helpers shared by both shell analyzers.

export function isWhitespace(ch: string): boolean {
    return ch === " " || ch === "\t" || ch === "\r";
}

export function isDigit(ch: string): boolean {
    return ch >= "0" && ch <= "9";
}

export function baseName(value: string): string {
    const trimmed = value.trim().replace(/^["']+|["']+$/g, "");
    const slash = Math.max(trimmed.lastIndexOf("\\"), trimmed.lastIndexOf("/"));
    return (slash >= 0 ? trimmed.slice(slash + 1) : trimmed).trim();
}
