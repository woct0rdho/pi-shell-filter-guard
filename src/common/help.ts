// Help/version detection shared by the bash and PowerShell guards.
// A command that only prints help or a version is cheap regardless of the
// command name. Keep this list deliberately small and explicit: `-v` is often
// verbose, not version, and a bare `version` word is only safe when it is the
// whole argument list (for example `hysteria version`, not `npm version 1.2.3`).
const HELP_OR_VERSION_FLAGS = new Set([
    "--help",
    "-help",
    "-h",
    "--version",
    "-version",
    "-V",
    "-?",
    "/?",
]);

export type WordLike = {
    value: string;
    raw?: string;
};

export function isHelpOrVersionRequest(args: readonly WordLike[]): boolean {
    if (args.length === 1 && args[0]?.value.toLowerCase() === "version") return true;
    return args.some((arg) => HELP_OR_VERSION_FLAGS.has(arg.value.toLowerCase()));
}
