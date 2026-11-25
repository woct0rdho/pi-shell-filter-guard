import type { WordLike } from "./help.ts";

const PYTHON_NAMES = new Set(["py", "python", "python3"]);
const PYTHON_MODULE_COMMANDS = new Set(["pip", "pytest", "ruff"]);

function basename(value: string): string {
    const trimmed = value.trim().replace(/^["']+|["']+$/g, "");
    const slash = Math.max(trimmed.lastIndexOf("\\"), trimmed.lastIndexOf("/"));
    return (slash >= 0 ? trimmed.slice(slash + 1) : trimmed).toLowerCase().replace(/\.exe$/, "");
}

export type CommandShape = {
    name: string;
    args: readonly WordLike[];
};

// Normalize a small set of general launcher forms into the command whose
// quick/long behavior we already know. This deliberately does not attempt to
// understand arbitrary interpreters: `python -m pip list` is a pip query,
// while an arbitrary `python -m custom_job` remains an unknown Python run.
export function canonicalCommandShape(name: string, args: readonly WordLike[]): CommandShape {
    const executable = basename(name);
    if (!PYTHON_NAMES.has(executable)) return { name, args };

    for (let index = 0; index < args.length; index += 1) {
        const value = args[index].value;
        if (value === "-m" || value === "--module") {
            const moduleName = args[index + 1]?.value;
            if (!moduleName || !PYTHON_MODULE_COMMANDS.has(moduleName)) return { name, args };
            return { name: moduleName, args: args.slice(index + 2) };
        }
        // Options before -m may be clustered or value-taking. Stop once the
        // command to execute has started.
        if (!value.startsWith("-")) return { name, args };
    }
    return { name, args };
}
