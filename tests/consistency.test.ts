import assert from "node:assert/strict";
import test from "node:test";

import { evaluateBashCommand } from "../src/bash/guard.ts";
import { evaluatePowerShellCommand } from "../src/powershell/guard.ts";

const cwd = process.cwd();

function decisions(ps: string, bash: string): { ps: boolean; bash: boolean } {
    return {
        ps: evaluatePowerShellCommand(ps, 60, undefined as never, cwd).blocked,
        bash: evaluateBashCommand(bash, 60, undefined as never, cwd).blocked,
    };
}

test("analogous quick and long pipelines agree", () => {
    const cases: Array<[string, string, boolean]> = [
        ["python train.py | Select-Object -First 5", "python train.py | head -5", true],
        ["Get-Content log.txt | Select-Object -First 5", "cat log.txt | head -5", false],
        ["Get-ChildItem | Select-Object -First 5", "ls | head -5", false],
        ["Get-Process | Where-Object { $_.Name -like '*' }", "ps | grep python", false],
        ["Get-Content log.txt | Select-String foo", "cat log.txt | grep foo", false],
        ["python train.py | Select-String foo", "python train.py | grep foo", true],
        ["Get-ChildItem | Sort-Object -Unique", "ls | sort -u", false],
        ["Get-ChildItem | Measure-Object", "ls | wc -l", false],
        ["Get-Content log.txt | Tee-Object -FilePath out.log | Select-Object -First 2",
         "cat log.txt | tee out.log | head -2", false],
        ["python train.py | Tee-Object -FilePath out.log | Select-Object -First 2",
         "python train.py | tee out.log | head -2", true],
        ["Get-Content log.txt | Tee-Object -FilePath out.log | python train.py | Select-Object -First 2",
         "cat log.txt | tee out.log | python train.py | head -2", true],
    ];
    for (const [ps, bash, expected] of cases) {
        const d = decisions(ps, bash);
        assert.equal(d.ps, expected, `PS: ${ps}`);
        assert.equal(d.bash, expected, `bash: ${bash}`);
    }
});

test("new shared quick producers agree", () => {
    const cases: Array<[string, string]> = [
        ["Format-Hex log.txt | Select-Object -First 2", "xxd log.txt | head -2"],
        ["Get-StartApps | Select-Object -First 5", "ls | head -5"],
        ["nvidia-smi | Select-Object -First 5", "nvidia-smi | head -5"],
        ["gh issue view 1 --comments | Select-Object -First 5", "gh issue view 1 --comments | head -5"],
        ["pip list | Select-String torch", "pip list | grep torch"],
        ["git merge-tree main other | Select-Object -First 5", "git merge-tree main other | head -5"],
        ["git range-diff a..b c..d | Select-Object -First 5", "git range-diff a..b c..d | head -5"],
        ["yapf --diff file.py | Select-Object -First 5", "yapf --diff file.py | head -5"],
        ["Dependencies.exe -h | Select-Object -First 5", "Dependencies.exe -h | head -5"],
        ["hysteria.exe version | Select-Object -First 5", "hysteria version | head -5"],
    ];
    for (const [ps, bash] of cases) {
        const d = decisions(ps, bash);
        assert.equal(d.ps, false, `PS: ${ps}`);
        assert.equal(d.bash, false, `bash: ${bash}`);
    }
});

test("wrappers and remote commands agree", () => {
    const cases: Array<[string, string, boolean]> = [
        ["ssh host 'python train.py | head -5'", "ssh host 'python train.py | head -5'", true],
        ["ssh host 'ls | head -5'", "ssh host 'ls | head -5'", false],
        ['cmd /c "python train.py | Select-Object -First 5"', 'cmd /c "python train.py | head -5"', true],
        ['cmd /c "ls | Select-Object -First 5"', 'cmd /c "ls | head -5"', false],
        ['pwsh -NoProfile -Command "python train.py | Select-Object -First 5"', 'pwsh -NoProfile -Command "python train.py | head -5"', true],
        ['pwsh -NoProfile -Command "ls | Select-Object -First 5"', 'pwsh -NoProfile -Command "ls | head -5"', false],
    ];
    for (const [ps, bash, expected] of cases) {
        const d = decisions(ps, bash);
        assert.equal(d.ps, expected, `PS: ${ps}`);
        assert.equal(d.bash, expected, `bash: ${bash}`);
    }
});

test("wrapper-like externals agree", () => {
    for (const [ps, bash] of [
        ["env python train.py | Select-Object -First 5", "env python train.py | head -5"],
        ["command python train.py | Select-Object -First 5", "command python train.py | head -5"],
        [
            "find . -name '*.py' -exec python train.py {} \\; | Select-Object -First 5",
            "find . -name '*.py' -exec python train.py {} \\; | head -5",
        ],
    ]) {
        const d = decisions(ps, bash);
        assert.equal(d.ps, true, `PS: ${ps}`);
        assert.equal(d.bash, true, `bash: ${bash}`);
    }
});

test("wrapper and general command shapes agree", () => {
    const cases: Array<[string, string, boolean]> = [
        ["bash -c 'ls' | Select-Object -First 5", "bash -c 'ls' | head -5", false],
        ["bash -c 'python train.py' | Select-Object -First 5", "bash -c 'python train.py' | head -5", true],
        ["pwsh -Command 'Get-ChildItem' | Select-Object -First 5", "pwsh -Command 'Get-ChildItem' | head -5", false],
        ["pwsh -Command 'python train.py' | Select-Object -First 5", "pwsh -Command 'python train.py' | head -5", true],
        ["python -m pip list | Select-Object -First 5", "python -m pip list | head -5", false],
        ["python -m pip install foo | Select-Object -First 5", "python -m pip install foo | head -5", true],
        ["python -m pytest --collect-only | Select-Object -First 5", "python -m pytest --collect-only | head -5", false],
        ["python -m pytest | Select-Object -First 5", "python -m pytest | head -5", true],
    ];
    for (const [ps, bash, expected] of cases) {
        const d = decisions(ps, bash);
        assert.equal(d.ps, expected, `PS: ${ps}`);
        assert.equal(d.bash, expected, `bash: ${bash}`);
    }
});

test("file redirects remain allowed in both shells", () => {
    const d = decisions(
        "python train.py > run.log; Select-String -Path run.log -Pattern error",
        "python train.py > run.log; grep error run.log",
    );
    assert.equal(d.ps, false);
    assert.equal(d.bash, false);
});

test("quick null redirects agree", () => {
    const stdoutBlock = decisions("Get-ChildItem > $null", "ls > /dev/null");
    assert.equal(stdoutBlock.ps, true);
    assert.equal(stdoutBlock.bash, true);

    const stderrAllow = decisions("Get-ChildItem 2> $null", "ls 2> /dev/null");
    assert.equal(stderrAllow.ps, false);
    assert.equal(stderrAllow.bash, false);
});

test("quiet side-effect discards agree", () => {
    const allow = decisions(
        "New-Item x | Out-Null",
        "mkdir x > /dev/null",
    );
    assert.equal(allow.ps, false);
    assert.equal(allow.bash, false);

    const block = decisions(
        "python train.py | Out-Null",
        "python train.py > /dev/null",
    );
    assert.equal(block.ps, true);
    assert.equal(block.bash, true);
});

test("cross-platform external read-only policy agrees", () => {
    const cases: Array<[string, string, boolean]> = [
        ["npm version | Select-Object -First 5", "npm version | head -5", false],
        ["npm version patch | Select-Object -First 5", "npm version patch | head -5", true],
        ["npm install | Select-Object -First 5", "npm install | head -5", true],
        ["adb devices | Select-Object -First 5", "adb devices | head -5", false],
        ["adb logcat -c | Select-Object -First 5", "adb logcat -c | head -5", false],
        ["adb logcat | Select-Object -First 5", "adb logcat | head -5", true],
        ["adb shell input tap 1 2 | Select-Object -First 5", "adb shell input tap 1 2 | head -5", false],
        ["adb shell dumpsys window | Select-Object -First 5", "adb shell dumpsys window | head -5", true],
        ["curl -I https://example.com | Select-Object -First 5", "curl -I https://example.com | head -5", false],
        ["curl https://example.com | Select-Object -First 5", "curl https://example.com | head -5", true],
        ["npx --yes @electron/asar list app.asar | Select-Object -First 5", "npx --yes @electron/asar list app.asar | head -5", false],
        ["npx cowsay hi | Select-Object -First 5", "npx cowsay hi | head -5", true],
        ["7z l a.zip | Select-Object -First 5", "7z l a.zip | head -5", false],
        ["7z x a.zip | Select-Object -First 5", "7z x a.zip | head -5", true],
    ];
    for (const [ps, bash, expected] of cases) {
        const d = decisions(ps, bash);
        assert.equal(d.ps, expected, `PS: ${ps}`);
        assert.equal(d.bash, expected, `bash: ${bash}`);
    }
});

test("nested shell payloads and random selectors agree", () => {
    const cases: Array<[string, string, boolean]> = [
        ['adb shell "logcat -d | grep x | tail -5"', 'adb shell "logcat -d | grep x | tail -5"', true],
        ['adb shell "lsmod | grep x | head -5"', 'adb shell "lsmod | grep x | head -5"', false],
        ['adb shell "ls" | Select-Object -First 5', 'adb shell "ls" | head -5', false],
        ['adb shell "dumpsys window" | Select-Object -First 5', 'adb shell "dumpsys window" | head -5', true],
        ["python train.py | Sort-Object -Top 5", "python train.py | shuf -n 5", true],
        ["python train.py | Get-Random -Count 5", "python train.py | shuf -n 5", true],
        ["Get-ChildItem | Sort-Object -Top 5", "ls | shuf -n 5", false],
        ["function f { python train.py | Select-Object -First 5 }; f", "f() { python train.py | tail -5; }; f", true],
        [
            "function f { python train.py | Select-Object -First 5 }; Get-ChildItem | Select-Object -First 5",
            "f() { python train.py | tail -5; }; ls | head -5",
            false,
        ],
    ];
    for (const [ps, bash, expected] of cases) {
        const d = decisions(ps, bash);
        assert.equal(d.ps, expected, `PS: ${ps}`);
        assert.equal(d.bash, expected, `bash: ${bash}`);
    }
});
