import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { evaluateBashCommand } from "../src/bash/guard.ts";

const tempDir = mkdtempSync(join(tmpdir(), "bash-guard-"));
const cwd = tempDir;
const logFile = join(tempDir, "log.txt");
writeFileSync(logFile, "one\ntwo\nthree\n");
const filterScript = join(tempDir, "filter.sh");
writeFileSync(filterScript, "python train.py | tail -5\n");
const quickScript = join(tempDir, "quick.sh");
writeFileSync(quickScript, "ls | head -5\n");
const setupScript = join(tempDir, "setup.sh");
writeFileSync(
    setupScript,
    "unset -f pydoc >/dev/null 2>&1\n" +
        "alias pydoc 2>/dev/null >/dev/null\n" +
        "pydoc() { python -m pydoc \"$@\"; }\n" +
        "if $(command -v cygpath &> /dev/null); then :; fi\n",
);
const functionCallScript = join(tempDir, "function-call.sh");
writeFileSync(functionCallScript, "f() { python train.py | tail -5; }; f\n");
const longScript = join(tempDir, "long.sh");
writeFileSync(longScript, "python train.py\n");
const directScript = join(tempDir, "direct.sh");
writeFileSync(directScript, "python train.py | tail -5\n");

function blocked(command: string, timeout: unknown = 60, config?: Record<string, unknown>): boolean {
    return evaluateBashCommand(command, timeout, config as never, cwd).blocked;
}

test("long producers cannot be filtered", () => {
    for (const command of [
        "python train.py | head -5",
        "python train.py | tail -5",
        "pytest | grep failed",
        "cmake --build build | tail -20",
        "llama-perplexity -m model | head",
        "test-backend-ops | tail",
        'sqlite3 db "DELETE FROM x" | head',
        "gh pr checkout 1 | head",
        "pip install foo | tail",
        "git fetch | tail",
        "python train.py | tee log.txt | head -5",
    ]) {
        assert.equal(blocked(command), true, command);
    }
});

test("quick read-only producers can be filtered", () => {
    for (const command of [
        "cat log.txt | head -5",
        "git status | head -5",
        "git diff | rg foo",
        "ls | head -5",
        "ps | grep python",
        "rg foo file | head -5",
        "sqlite3 db '.tables' | head -20",
        "gh issue view 1 --comments | head -20",
        "gh pr view 1 | head -20",
        "pip list | grep torch",
        "c++filt < symbols.txt | head",
        "ldd ./binary | head -20",
        "ldconfig -p | grep rocm",
        "cmp -l a b | wc -l",
        "unzip -l archive.zip | head -20",
        "git merge-tree --write-tree main other | head -5",
        "git range-diff a..b c..d | head -10",
        "yapf --diff file.py | head -10",
        "clang-format --dry-run --Werror file.cc | head -10",
        "nvidia-smi | head -5",
        "readlink -f ./link | head -1",
        "basename /tmp/example.txt | head -1",
        "hostname | head -1",
        "cygpath -u C:\\tmp | head -1",
        "heavy-run status 2>/dev/null",
    ]) {
        assert.equal(blocked(command), false, command);
    }
});

test("standalone file reads are allowed, live truncation is not", () => {
    assert.equal(blocked(`head -n 2 ${logFile}`), false);
    assert.equal(blocked(`tail -n 2 ${logFile}`), false);
    assert.equal(blocked(`head -n 2 ${tempDir}/*.txt`), false);
    assert.equal(blocked(`head -n 2 < ${logFile}`), false);
    assert.equal(blocked("head -n 2"), true);
    assert.equal(blocked(`tail -f ${logFile}`), true);
    assert.equal(blocked(`tail -F ${logFile}`), true);
    assert.equal(blocked(`tail --follow=name ${logFile}`), true);
});

test("help and version requests are quick", () => {
    for (const command of [
        "Dependencies.exe -h | head -10",
        "hysteria version | head -10",
        "hysteria --version | head -10",
        "foo -? | head -10",
    ]) {
        assert.equal(blocked(command), false, command);
    }
});

test("here-documents and here-strings", () => {
    assert.equal(blocked("python - <<'PY'\nhead = 1\ntail = 2\nPY"), false);
    assert.equal(blocked("cat <<'EOF'\ntail -5\nEOF"), false);
    assert.equal(blocked("bash <<'EOF'\npython train.py | tail -5\nEOF"), true);
    assert.equal(blocked("bash <<'EOF'\nls | head -5\nEOF"), false);
    assert.equal(blocked("bash <<< 'python train.py | tail -5'"), true);
    assert.equal(blocked("bash -s <<< 'python train.py | tail -5'"), true);
    assert.equal(blocked("python - <<EOF\n$(python train.py | tail -5)\nEOF"), true);
    assert.equal(blocked("python - <<'EOF'\n$(python train.py | tail -5)\nEOF"), false);
    assert.equal(blocked("cat <<EOF | bash\npython train.py | tail -5\nEOF"), true);
    assert.equal(blocked("ssh host <<'EOF'\npython train.py | tail -5\nEOF"), true);
    assert.equal(blocked("bash -c 'ls' <<'EOF'\npython train.py | tail -5\nEOF"), false);
});

test("named expansions still analyze nested commands", () => {
    assert.equal(blocked("echo ${x:-$(python train.py | tail -5)}"), true);
    assert.equal(blocked("echo $(( $(python train.py | tail -5) + 1 ))"), true);
});

test("redirect operators use longest matches", () => {
    assert.equal(blocked("python train.py >| /dev/null"), true);
    assert.equal(blocked("python train.py >| out.log"), false);
    assert.equal(blocked("python train.py 2>&-"), true);
    assert.equal(blocked("python train.py 3>> /dev/null"), true);
});

test("quick stdout and quiet side-effect null redirects", () => {
    assert.equal(blocked("ls > /dev/null"), true);
    assert.equal(blocked("ls &> /dev/null"), true);
    assert.equal(blocked("ls 1> /dev/null"), true);
    assert.equal(blocked("ls 2> /dev/null"), false);
    assert.equal(blocked("mkdir x > /dev/null"), false);
});

test("cross-shell payloads use the target analyzer", () => {
    assert.equal(blocked('pwsh -NoProfile -Command "python train.py | Select-Object -First 5"'), true);
    assert.equal(blocked('pwsh -NoProfile -Command "python train.py | Out-Null"'), true);
    assert.equal(blocked('pwsh -NoProfile -Command "Get-ChildItem | Select-Object -First 5"'), false);
    assert.equal(blocked('cmd /c "python train.py | findstr failed"'), true);
    assert.equal(blocked('cmd /c "ls | head -5"'), false);
});

test("extglob and ANSI-C words are kept as words", () => {
    assert.equal(blocked("ls @(foo|bar) | head -5"), false);
    assert.equal(blocked("bash -c $'python train.py | tail -5'"), true);
    assert.equal(blocked("env -S 'python train.py | tail -5'"), true);
    assert.equal(blocked("env -S 'ls | head -5'"), false);
    assert.equal(blocked("bash -O extglob -c 'python train.py | tail -5'"), true);
});

test("case patterns do not become pipelines", () => {
    assert.equal(blocked("case x in a|b) ls | head -5;; esac"), false);
    assert.equal(blocked("case x in a|b) python train.py | tail -5;; esac"), true);
    assert.equal(blocked("if true; then case x in a) ls | head -5;; esac; fi"), false);
    assert.equal(blocked("echo case"), false);
});

test("redirects: regular files allowed, discard sinks rejected", () => {
    assert.equal(blocked("python train.py > out.log"), false);
    assert.equal(blocked("python train.py 2> out.log"), false);
    assert.equal(blocked("python train.py > /dev/null"), true);
    assert.equal(blocked("python train.py 2> /dev/null"), true);
    assert.equal(blocked("python train.py > /dev/zero"), true);
    assert.equal(blocked("pre-commit run > /dev/null"), true);
    assert.equal(blocked("mkdir x > /dev/null"), false);
    assert.equal(blocked("rm -rf x 2>/dev/null"), false);
    assert.equal(blocked("ls missing 2>/dev/null"), false);
    assert.equal(blocked("python train.py > /dev/stdout"), false);
    assert.equal(blocked("python train.py 2> /dev/stderr"), false);
});

test("nested bash wrappers are inspected", () => {
    assert.equal(blocked("bash -c 'python train.py | head -5'"), true);
    assert.equal(blocked("bash -c 'ls | head -5'"), false);
    assert.equal(blocked("eval 'python train.py | tail -5'"), true);
    assert.equal(blocked("wsl bash -lc 'python train.py | head -5'"), true);
    assert.equal(blocked("xargs -n 1 python train.py | head"), true);
    assert.equal(blocked("find . -name '*.py' -exec python train.py {} \\; | head"), true);
});

test("ssh and cross-shell wrappers are inspected", () => {
    assert.equal(blocked("ssh host 'python train.py | tail -5'"), true);
    assert.equal(blocked("ssh -o BatchMode=yes -p 22 host 'python train.py | tail -5'"), true);
    assert.equal(blocked("ssh host 'ls | head -5'"), false);
    assert.equal(blocked("cmd /c \"python train.py | tail -5\""), true);
    assert.equal(blocked("cmd /c \"ls | head -5\""), false);
    assert.equal(blocked("pwsh -NoProfile -Command \"python train.py | head -5\""), true);
    assert.equal(blocked("pwsh -NoProfile -Command \"ls | head -5\""), false);
});

test("general Python module and setup commands", () => {
    assert.equal(blocked("python -m pip list | head -5"), false);
    assert.equal(blocked("python -m pip install foo | tail -5"), true);
    assert.equal(blocked("python -m ruff check | head -5"), false);
    assert.equal(blocked("python -m pytest --collect-only | head -5"), false);
    assert.equal(blocked("python -m pytest | tail -5"), true);
    assert.equal(blocked(`source ${setupScript} | head -5`), false);
});

test("script files keep their quickness under an outer filter", () => {
    assert.equal(blocked(`bash ${quickScript} | head -5`), false);
    assert.equal(blocked(`bash ${filterScript} | head -5`), true);
    assert.equal(blocked(`bash ${longScript} | head -5`), true);
    assert.equal(blocked(`python train.py > ${join(tempDir, "out.log")}; grep torch ${join(tempDir, "out.log")}`), false);
});

test("timeout and config behavior", () => {
    assert.equal(blocked("python train.py | head -5", 10), false);
    assert.equal(blocked("python train.py | head -5", 11), true);
    assert.equal(blocked("python train.py | head -5", undefined), true);
    assert.equal(blocked("rg foo file | head -5", 60, { allowReadOnlyProducers: false }), true);
    assert.equal(blocked("ls missing 2>/dev/null", 60, { allowQuickStderrNull: false }), true);
    assert.equal(blocked("python train.py > /dev/null", 60, { blockRedirects: false }), false);
    assert.equal(blocked("python train.py | head -5", 60, { extraFilters: ["head"] }), true);
    assert.equal(blocked("python train.py | head -5", 60, { ignoredCommands: ["head"] }), false);
    assert.equal(blocked("python train.py | head -5", 60, { enabled: false }), false);
});

test("regular-file input and static here-strings are not pipelines", () => {
    assert.equal(blocked(`grep pattern < ${logFile}`), false);
    assert.equal(blocked(`wc -l < ${logFile}`), false);
    assert.equal(blocked(`sort -u < ${logFile}`), false);
    assert.equal(blocked('head -5 <<< "hello"'), false);
    assert.equal(blocked('grep x <<< "hello"'), false);
    assert.equal(blocked('head -5 <<< "$x"'), true);
    assert.equal(blocked("grep x < <(python train.py | tail -5)"), true);
});

test("dual input/output redirects and condition syntax", () => {
    assert.equal(blocked("python train.py <> /dev/null"), true);
    assert.equal(blocked("python train.py <> /dev/zero"), true);
    assert.equal(blocked(`python train.py <> ${logFile}`), false);
    assert.equal(blocked("[[ $x =~ ^(head|tail)$ ]]"), false);
    assert.equal(blocked("[[ $x > /dev/null ]]"), false);
    assert.equal(blocked("(( head | tail ))"), false);
    assert.equal(blocked("ls !(foo|bar) | head -5"), false);
});

test("command substitutions with here-documents stay opaque", () => {
    assert.equal(blocked("bench=$(python3 - <<'PY'\n# (\nprint('x')\nPY\n); echo done | head -5"), false);
    assert.equal(blocked("bench=$(python3 - <<'PY'\n# )\nprint('x')\nPY\n); python train.py | head -5"), true);
    assert.equal(blocked("x=$(echo $(python train.py | tail -5))"), true);
});

test("compound bodies determine pipeline risk", () => {
    assert.equal(blocked("for f in *; do echo \"$f\"; done | head -5"), false);
    assert.equal(blocked("for f in *; do python train.py; done | head -5"), true);
    assert.equal(blocked("while read x; do echo \"$x\"; done < log.txt | head -5"), false);
    assert.equal(blocked("if true; then ls; fi | head -5"), false);
    assert.equal(blocked("if true; then python train.py; fi | head -5"), true);
    assert.equal(blocked("{ ls; } | head -5"), false);
    assert.equal(blocked("{ python train.py; } | head -5"), true);
    assert.equal(blocked("(ls) | head -5"), false);
    assert.equal(blocked("(python train.py) | head -5"), true);
    assert.equal(blocked("f() { ls; }; f | head -5"), false);
    assert.equal(blocked("f() { python train.py; }; f | head -5"), true);
});

test("command-substitution variables carry risk to later filters", () => {
    assert.equal(blocked("x=$(python train.py); echo \"$x\" | head -5"), true);
    assert.equal(blocked("x=$(ls); echo \"$x\" | head -5"), false);
    assert.equal(blocked("x=$(python train.py); echo done | head -5"), false);
    assert.equal(blocked("x=$(python train.py); y=$x; echo \"$y\" | head -5"), true);
    assert.equal(blocked("x=$(python train.py); echo '$x' | head -5"), false);
});

test("arrays, positional parameters, and mapfile carry producer risk", () => {
    assert.equal(blocked("arr=($(python train.py)); printf '%s\\n' \"${arr[0]}\" | head -5"), true);
    assert.equal(blocked("arr=($(ls)); printf '%s\\n' \"${arr[0]}\" | head -5"), false);
    assert.equal(blocked("set -- $(python train.py); printf '%s\\n' \"$1\" | head -5"), true);
    assert.equal(blocked("mapfile -t arr < <(python train.py); printf '%s\\n' \"${arr[@]}\" | head -5"), true);
    assert.equal(blocked(`mapfile -t arr < ${logFile}; printf '%s\\n' "${'${arr[@]}'}" | head -5`), false);
    assert.equal(blocked("python train.py | mapfile -t arr; printf '%s\\n' \"${arr[@]}\" | head -5"), true);
    assert.equal(blocked("read -a arr < <(python train.py); printf '%s\\n' \"${arr[0]}\" | head -5"), true);
});

test("shell option values and script files are inspected", () => {
    assert.equal(blocked("bash -o pipefail -c 'python train.py | tail -5'"), true);
    assert.equal(blocked("bash -euo pipefail -c 'python train.py | tail -5'"), true);
    assert.equal(blocked(`bash ${filterScript}`), true);
    assert.equal(blocked(`source ${filterScript}`), true);
    assert.equal(blocked(`. ${filterScript}`), true);
    assert.equal(blocked(`bash -n ${filterScript}`), false);
    assert.equal(blocked(directScript), true);
});

test("pagers and stdout discards remain rejected", () => {
    assert.equal(blocked("rg foo file | less"), true);
    assert.equal(blocked("pnpm test | more"), true);
});

test("compound openers, functions, and variable scripts", () => {
    for (const command of [
        "f() { python train.py | tail -5; }; f",
        "function f { python train.py | tail -5; }; f",
        "{ python train.py | tail -5; }",
        "( python train.py | tail -5 )",
        "if python train.py | tail -5; then :; fi",
        "while python train.py | tail -5; do :; done",
        'cmd="python train.py | tail -5"; eval "$cmd"',
        'cmd="python train.py | tail -5"; bash -c "$cmd"',
    ]) {
        assert.equal(blocked(command), true, command);
    }
    assert.equal(blocked("f() { ls | head -5; }; f"), false);
    assert.equal(blocked("{ ls | head -5; }"), false);
    assert.equal(blocked("if ls | head -5; then :; fi"), false);
});

test("quoted here-doc delimiters and random truncators", () => {
    assert.equal(blocked("cat <<\\EOF\n$(python train.py | tail -5)\nEOF"), false);
    assert.equal(blocked("cat <<'EOF'\n$(python train.py | tail -5)\nEOF"), false);
    assert.equal(blocked("cat <<EOF\n$(python train.py | tail -5)\nEOF"), true);
    assert.equal(blocked("python train.py | shuf -n 5"), true);
    assert.equal(blocked("python train.py | shuf"), false);
});

test("fd exec and shell positional arguments", () => {
    assert.equal(blocked("fd . -x jq . {} | tail -n 20"), true);
    assert.equal(blocked("fd . -x sh -c 'python train.py | tail -5'"), true);
    assert.equal(blocked("fd . -x sh -c 'ls | head -5'"), false);
    assert.equal(blocked("fd . -t f | head -5"), false);

    assert.equal(blocked("bash -c 'python train.py' '| tail -5'"), false);
    assert.equal(blocked("bash -c 'ls' arg0"), false);
});

test("literal variable sink targets", () => {
    assert.equal(blocked("NULL=/dev/null; python train.py > $NULL"), true);
    assert.equal(blocked("NULL=/dev/null; ls > $NULL"), true);
    assert.equal(blocked("OUT=out.log; python train.py > $OUT"), false);
});

test("scripts read from redirected stdin", () => {
    assert.equal(blocked(`bash < ${filterScript}`), true);
    assert.equal(blocked(`bash -s < ${filterScript}`), true);
    assert.equal(blocked(`bash < ${quickScript}`), false);
    assert.equal(blocked(`bash -s < ${quickScript} | head -5`), false);
    assert.equal(blocked(`ssh host 'bash -s' < ${filterScript}`), true);
    assert.equal(blocked(`ssh host 'bash -s' < ${quickScript}`), false);
});

test("function definitions do not make a sourced setup script risky", () => {
    assert.equal(blocked("f() { python train.py | tail -5; }; ls | head -5"), false);
    assert.equal(blocked(`source ${setupScript} | head -5`), false);
    assert.equal(blocked(`source ${functionCallScript} | head -5`), true);
    assert.equal(blocked("bash -c 'f() { ls | head -5; }; f' | head -5"), false);
    assert.equal(blocked("bash -c 'f() { python train.py | tail -5; }; f' | head -5"), true);
    assert.equal(blocked("bash -c 'echo $(ls)' | head -5"), false);
    assert.equal(blocked("bash -c 'echo $(python train.py | tail -5)' | head -5"), true);
});

test("wrapper producers inherit nested quickness", () => {
    assert.equal(blocked("bash -c 'ls' | head -5"), false);
    assert.equal(blocked("bash -c 'python train.py' | head -5"), true);
    assert.equal(blocked("eval 'ls' | head -5"), false);
    assert.equal(blocked("eval 'python train.py' | head -5"), true);
    assert.equal(blocked(`source ${quickScript} | head -5`), false);
    assert.equal(blocked(`source ${filterScript} | head -5`), true);
    assert.equal(blocked("ssh host 'ls' | head -5"), false);
    assert.equal(blocked("ssh host 'python train.py' | head -5"), true);
});

test("remote shell and command wrappers", () => {
    for (const command of [
        'adb shell "logcat -d | grep x | tail -5"',
        'A=./platform-tools/adb; $A shell "logcat -d | grep x | tail -5"',
        'adb shell "su -c \\"logcat -d | grep x | tail -5\\""',
        'su -c "logcat -d | grep x | tail -5"',
        'runuser -c "logcat -d | grep x | tail -5"',
        'script -c "logcat -d | grep x | tail -5" /dev/null',
        'trap "python train.py | tail -5" EXIT',
        'tmux new-session -d -s x "python train.py | tail -5"',
        'systemd-run -- python train.py | tail -5',
    ]) {
        assert.equal(blocked(command), true, command);
    }
    assert.equal(blocked("tmux new-session -d -s x htop"), false);
});

test("container, launcher, and clustered wrapper options", () => {
    for (const command of [
        "docker exec c sh -c 'python train.py | tail -5'",
        "podman exec c sh -c 'python train.py | tail -5'",
        "kubectl exec c -- sh -c 'python train.py | tail -5'",
        "script -qec 'python train.py | tail -5' /dev/null",
        "su -lc 'python train.py | tail -5'",
        "runuser -lc 'python train.py | tail -5'",
    ]) {
        assert.equal(blocked(command), true, command);
    }
    for (const command of [
        "docker exec c sh -c 'ls | head -5'",
        "taskset -c 0 ls | head -5",
        "numactl --interleave=all ls | head -5",
        "setpriv --reuid=1000 --regid=1000 --clear-groups ls | head -5",
        "perf stat ls | head -5",
        "time -p ls | head -5",
        "timeout 5 ls | head -5",
        "strace -f ls | head -5",
        "flock /tmp/guard-test.lock ls | head -5",
        "wsl -d Ubuntu bash -lc 'ls | head -5'",
    ]) {
        assert.equal(blocked(command), false, command);
    }
});

test("avoid re-running follow-mode quick producers", () => {
    assert.equal(blocked("journalctl -f | tail -5"), true);
    assert.equal(blocked("dmesg -w | tail -5"), true);
});

test("dynamic source/script paths and encoded pwsh payloads", () => {
    assert.equal(blocked(`f=${filterScript}; source "$f"`), true);
    assert.equal(blocked(`f=${filterScript}; bash "$f"`), true);
    assert.equal(blocked(`p=${filterScript}; pwsh -File "$p"`), true);
    const encoded = Buffer.from("python train.py | Select-Object -First 5", "utf16le").toString("base64");
    assert.equal(blocked(`pwsh -NoProfile -EncodedCommand ${encoded}`), true);
});

test.after(() => rmSync(tempDir, { recursive: true, force: true }));
