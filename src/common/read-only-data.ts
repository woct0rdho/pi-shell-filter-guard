export const SHARED_QUICK_COMMANDS = new Set([
    "c++filt",
    "cmp",
    "csvcut",
    "csvgrep",
    "cut",
    "dpkg",
    "dpkg-query",
    "file",
    "format-hex",
    "get-startapps",
    "grep",
    "head",
    "ldd",
    "nvidia-smi",
    "readlink",
    "rocminfo",
    "rocprofv3-avail",
    "wc",
    "xxd",
]);

export const GH_READ_ONLY_SUBCOMMANDS = new Map<string, Set<string>>([
    ["issue", new Set(["list", "view"])],
    ["pr", new Set(["checks", "diff", "list", "status", "view"])],
    ["release", new Set(["list", "view"])],
    ["repo", new Set(["list", "view"])],
]);

export const MUTATING_GH_API_OPTIONS = new Set([
    "--field",
    "--input",
    "--method",
    "--raw-field",
    "-F",
    "-X",
    "-f",
]);

export const MUTATING_GH_API_METHODS = new Set(["DELETE", "PATCH", "POST", "PUT"]);

export const NPM_READ_ONLY_SUBCOMMANDS = new Set([
    "config",
    "help",
    "info",
    "init",
    "list",
    "ls",
    "outdated",
    "prefix",
    "root",
    "search",
    "view",
]);

export const ADB_VALUE_OPTIONS = new Set(["-H", "-L", "-P", "-s"]);

export const ADB_READ_ONLY_SUBCOMMANDS = new Set([
    "connect",
    "devices",
    "disconnect",
    "forward",
    "get-serialno",
    "get-state",
    "install",
    "install-multiple",
    "kill-server",
    "pull",
    "push",
    "reboot",
    "remount",
    "reverse",
    "root",
    "start-server",
    "uninstall",
    "version",
    "wait-for-device",
]);

export const ADB_QUICK_SHELL_COMMANDS = new Set([
    "am",
    "cmd",
    "force-stop",
    "getprop",
    "input",
    "keyevent",
    "monkey",
    "pm",
    "screencap",
    "settings",
    "svc",
    "wm",
]);
