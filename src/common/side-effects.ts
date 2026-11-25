// Commands that change shell or filesystem state but normally produce no useful
// success output. A null redirect around these is plumbing, not a discarded log.
// Long-running transforms and compilers deliberately stay out.
const QUIET_SIDE_EFFECT_COMMANDS = new Set([
    ":",
    "alias",
    "chgrp",
    "chmod",
    "chown",
    "cp",
    "declare",
    "exit",
    "export",
    "hash",
    "install",
    "ln",
    "local",
    "mkdir",
    "mv",
    "readonly",
    "rm",
    "rmdir",
    "set",
    "shopt",
    "sync",
    "touch",
    "truncate",
    "typeset",
    "ulimit",
    "umask",
    "unlink",
    "unalias",
    "unset",
]);

export function isQuietSideEffectCommand(name: string): boolean {
    const base = name.trim().replace(/^["']+|["']+$/g, "").split(/[\\/]/).pop() ?? name;
    return QUIET_SIDE_EFFECT_COMMANDS.has(base.toLowerCase().replace(/\.(?:bat|cmd|com|exe)$/, ""));
}
