function scriptBlockEnd(value: string, openIndex: number): number {
    let depth = 0;
    let quote: "'" | '"' | undefined;
    for (let index = openIndex; index < value.length; index += 1) {
        const char = value[index];
        if (quote === "'") {
            if (char === "'" && value[index + 1] === "'") index += 1;
            else if (char === "'") quote = undefined;
            continue;
        }
        if (quote === '"') {
            if (char === "`") index += 1;
            else if (char === '"') quote = undefined;
            continue;
        }
        if (char === "'" || char === '"') {
            quote = char;
        } else if (char === "{") {
            depth += 1;
        } else if (char === "}") {
            depth -= 1;
            if (depth === 0) return index + 1;
        }
    }
    return value.length;
}

// Calculated properties are hashtables such as `@{ n = 'MB'; e = { ... } }`.
// The script block is data in the hashtable literal but is executed by cmdlets
// such as Select-Object, Sort-Object, and Format-Table.
export function hashtableExpressionScripts(value: string): string[] {
    const text = value.trim();
    if (!text.startsWith("@{") || !text.endsWith("}")) return [];
    const content = text.slice(2, -1);
    const scripts: string[] = [];
    const pattern = /(?:^|[;\n])\s*['"]?(?:e|expression)['"]?\s*=\s*\{/gi;

    let match: RegExpExecArray | null;
    while ((match = pattern.exec(content)) !== null) {
        const open = match.index + match[0].lastIndexOf("{");
        const end = scriptBlockEnd(content, open);
        if (end > open) scripts.push(content.slice(open + 1, end - 1));
        pattern.lastIndex = end;
    }
    return scripts;
}
