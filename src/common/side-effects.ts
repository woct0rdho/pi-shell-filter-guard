// Commands that change the filesystem but normally produce no useful success
// output. A null redirect around these is plumbing, not a discarded log.
// Long-running transforms and compilers deliberately stay out.
const QUIET_SIDE_EFFECT_COMMANDS = new Set([
    "chgrp",
    "chmod",
    "chown",
    "cp",
    "install",
    "ln",
    "mkdir",
    "mv",
    "rm",
    "rmdir",
    "sync",
    "touch",
    "truncate",
    "unlink",
]);

export function isQuietSideEffectCommand(name: string): boolean {
    const base = name.trim().replace(/^["']+|["']+$/g, "").split(/[\\/]/).pop() ?? name;
    return QUIET_SIDE_EFFECT_COMMANDS.has(base.toLowerCase().replace(/\.(?:bat|cmd|com|exe)$/, ""));
}
