// Value-taking options for generic command launchers.

export const TIME_VALUE_OPTIONS = new Set(["--format", "--output", "-f", "-o"]);

export const ENV_VALUE_OPTIONS = new Set(["--chdir", "--split-string", "--unset", "-C", "-S", "-u"]);

export const IONICE_VALUE_OPTIONS = new Set(["--class", "--classdata", "--pid", "-c", "-n", "-p"]);

export const STDBUF_VALUE_OPTIONS = new Set(["--error", "--input", "--output", "-e", "-i", "-o"]);

export const TIMEOUT_VALUE_OPTIONS = new Set(["--foreground", "--kill-after", "--preserve-status", "--signal", "-k", "-s"]);

export const TASKSET_VALUE_OPTIONS = new Set(["--cpu-list", "--pid", "-c", "-p"]);

export const NUMACTL_VALUE_OPTIONS = new Set([
                "--bind",
                "--interleave",
                "--membind",
                "--offset",
                "--physcpubind",
                "--preferred",
                "--show",
            ]);

export const SETPRIV_VALUE_OPTIONS = new Set([
                "--bounding-set",
                "--inh-caps",
                "--init-groups",
                "--keep-groups",
                "--landlock-access",
                "--no-new-privs",
                "--reuid",
                "--regid",
                "--ruid",
                "--rgid",
                "--securebits",
                "--selinux-label",
            ]);

export const PERF_VALUE_OPTIONS = new Set([
                "--cgroup",
                "--cpu",
                "--event",
                "--filter",
                "--output",
                "--pid",
                "--tid",
                "--uid",
                "-C",
                "-E",
                "-e",
                "-F",
                "-G",
                "-M",
                "-o",
                "-p",
                "-t",
            ]);

export const PERF_SUBCOMMAND_VALUE_OPTIONS = new Set([
                    "--call-graph",
                    "--count",
                    "--delay",
                    "--event",
                    "--filter",
                    "--freq",
                    "--interval",
                    "--output",
                    "--pid",
                    "--tid",
                    "--timeout",
                    "-C",
                    "-E",
                    "-e",
                    "-F",
                    "-g",
                    "-o",
                    "-p",
                    "-t",
                ]);

export const SUDO_VALUE_OPTIONS = new Set([
                "--close-from",
                "--command-timeout",
                "--group",
                "--host",
                "--other-user",
                "--prompt",
                "--role",
                "--type",
                "--user",
                "-C",
                "-T",
                "-U",
                "-g",
                "-h",
                "-p",
                "-r",
                "-t",
                "-u",
            ]);

export const XVFB_VALUE_OPTIONS = new Set(["--auth-file", "--error-file", "--server-args", "--server-num", "--wait", "--xauth-protocol", "-e", "-f", "-n", "-p", "-s", "-w"]);

export const FLOCK_VALUE_OPTIONS = new Set(["--close", "--conflict-exit-code", "--no-fork", "--timeout", "-E", "-F", "-o", "-w"]);

export const CHROOT_VALUE_OPTIONS = new Set(["--groups", "--userspec"]);

export const STRACE_VALUE_OPTIONS = new Set([
                "--attach",
                "--decode-fds",
                "--delay-enter",
                "--delay-exit",
                "--env",
                "--fault",
                "--inject",
                "--interruptible",
                "--kill-on-exit",
                "--output",
                "--read",
                "--signal",
                "--status",
                "--string-limit",
                "--summary-sort-by",
                "--syscall",
                "--trace",
                "--trace-path",
                "--user",
                "--write",
                "-E",
                "-I",
                "-O",
                "-P",
                "-X",
                "-a",
                "-b",
                "-e",
                "-o",
                "-p",
                "-s",
                "-u",
            ]);

export const VALGRIND_VALUE_OPTIONS = new Set(["--demangle", "--error-limit", "--gen-suppressions", "--log-fd", "--log-file", "--num-callers", "--suppressions", "--tool", "--trace-children-skip", "--vgdb"]);
