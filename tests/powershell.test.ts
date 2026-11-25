import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { evaluatePowerShellCommand } from "../src/powershell/guard.ts";

const tempDir = mkdtempSync(join(tmpdir(), "pwsh-guard-"));
const cwd = tempDir;
const logFile = join(tempDir, "log.txt");
writeFileSync(logFile, "one\ntwo\nthree\n");
const filterScript = join(tempDir, "filter.ps1");
writeFileSync(filterScript, "python train.py | Select-Object -First 5\n");
const shellScript = join(tempDir, "filter.sh");
writeFileSync(shellScript, "python train.py | tail -5\n");
const quickPowerShellScript = join(tempDir, "quick.ps1");
writeFileSync(quickPowerShellScript, "Get-ChildItem | Select-Object -First 5\n");
const setupPowerShellScript = join(tempDir, "setup.ps1");
writeFileSync(setupPowerShellScript, "Set-StrictMode -Version Latest\n");
const longPowerShellScript = join(tempDir, "long.ps1");
writeFileSync(longPowerShellScript, "python train.py\n");

function blocked(command: string, timeout: unknown = 60, config?: Record<string, unknown>): boolean {
    return evaluatePowerShellCommand(command, timeout, config as never, cwd).blocked;
}

test("long producers cannot be truncated or filtered", () => {
    for (const command of [
        "python train.py | Select-Object -First 5",
        "python train.py | Select-Object -Last 5",
        "python train.py | Select-Object -Skip 1",
        "python train.py | Select-Object -Unique",
        "python train.py | Select-String failed",
        "python train.py | Where-Object { $true }",
        "python train.py | Sort-Object -Unique",
        "cmake --build . | Select-Object -Last 20",
        "pytest | Select-String failed",
        "Get-ChildItem | ForEach-Object { python train.py } | Select-Object -First 5",
        "python train.py | ForEach-Object { $_ | Select-Object -First 5 }",
        "Get-ChildItem | Where-Object { python train.py; $true } | Select-Object -First 5",
    ]) {
        assert.equal(blocked(command), true, command);
    }
});

test("quick read-only producers can be filtered", () => {
    for (const command of [
        "Get-Content log.txt | Select-Object -First 5",
        "Get-ChildItem | Select-Object -First 5",
        "Get-Process | Where-Object { $_.Name -like '*' }",
        "Get-ChildItem | Sort-Object -Unique",
        "Get-ChildItem | Measure-Object",
        "Get-ChildItem | Select-String foo",
        "Format-Hex log.txt | Select-Object -First 2",
        "Get-StartApps | Select-Object -First 20 Name,AppID",
        "gh issue view 1 --comments | Select-Object -First 20",
        "gh pr view 1 | Select-Object -First 20",
        "gh api repos/x/y --jq '.name' | Select-Object -First 5",
        "pip list | Select-String torch",
        "git merge-tree --write-tree main other | Select-Object -First 5",
        "git range-diff a..b c..d | Select-Object -First 5",
        "yapf --diff file.py | Select-Object -First 5",
        "clang-format --dry-run --Werror file.cc | Select-Object -First 5",
        "nvidia-smi | Select-Object -First 5",
        "hostname | Select-Object -First 1",
        "readlink -f ./link | Select-Object -First 1",
    ]) {
        assert.equal(blocked(command), false, command);
    }
});

test("help and version requests are quick", () => {
    for (const command of [
        "Dependencies.exe -h | Select-Object -First 10",
        "hysteria.exe version | Select-Object -First 10",
        "hysteria.exe --version | Select-Object -First 10",
        "foo -? | Select-Object -First 10",
    ]) {
        assert.equal(blocked(command), false, command);
    }
});

test("standalone file reads are allowed, live truncation is not", () => {
    assert.equal(blocked(`Get-Content ${logFile} -Tail 2`), false);
    assert.equal(blocked(`Get-Content ${logFile} -TotalCount 2`), false);
    assert.equal(blocked(`Get-Content ${tempDir}/*.txt -TotalCount 2`), false);
    assert.equal(blocked(`head -n 2 ${logFile}`), false);
    assert.equal(blocked(`tail -n 2 ${logFile}`), false);
    assert.equal(blocked(`Get-Content ${logFile} -Wait -Tail 2`), true);
    assert.equal(blocked(`tail -f ${logFile}`), true);
    assert.equal(blocked("Get-Content -Tail 2"), true);
});

test("variable and script-block provenance", () => {
    assert.equal(
        blocked("$p=Start-Process foo -PassThru; $p.Modules | Where-Object { $_.Name -like 'x' }"),
        false,
    );
    assert.equal(
        blocked("try { $r = Invoke-WebRequest -Uri https://example.com -UseBasicParsing } catch {}; $r.Content | Select-String attest"),
        false,
    );
    assert.equal(
        blocked("rg x file | Select-Object -First 6 | ForEach-Object { ($_ -split ':',3 | Select-Object -Skip 2) -join ':' }"),
        false,
    );
    assert.equal(
        blocked("Get-ChildItem | ForEach-Object { $_.Name } | Select-Object -First 5"),
        false,
    );
});

test("aliases and PowerShell-specific shaping", () => {
    for (const command of [
        "gc log.txt | select -First 5",
        "gci | select -First 5",
        "gps | where Name -like x",
        "gci | measure",
        "gci | group Name",
        "gci | sort -Unique",
        "gci | sls x",
        "Get-Content log.txt -Head 5",
        "Get-Content log.txt -Last 5",
        "Get-Content log.txt | tee out.log | select -First 2",
    ]) {
        assert.equal(blocked(command), false, command);
    }
});

test("$null and ErrorActionPreference discards", () => {
    assert.equal(blocked("$null = New-Item x"), false);
    assert.equal(blocked("$null = Start-Process foo"), false);
    assert.equal(blocked("$null = python train.py"), true);
    assert.equal(blocked("$ErrorActionPreference = 'Continue'; Get-ChildItem"), false);
    assert.equal(blocked("$ErrorActionPreference = 'Ignore'; Get-ChildItem"), true);
    assert.equal(blocked("$ErrorActionPreference='SilentlyContinue'; Get-ChildItem"), true);
});

test("quiet side-effect discards are allowed; long producer discards are not", () => {
    assert.equal(blocked("New-Item x | Out-Null"), false);
    assert.equal(blocked("Get-ChildItem | Out-Null"), false);
    assert.equal(blocked("New-ItemProperty HKCU:\\x -Name y -Value 1 | Out-Null"), false);
    assert.equal(blocked("Start-Process foo | Out-Null"), false);
    assert.equal(blocked("python train.py | Out-Null"), true);
    assert.equal(blocked("python train.py | Out-GridView"), true);
    assert.equal(blocked("python train.py | clip"), true);
    assert.equal(blocked("python train.py | Out-Printer"), true);
    assert.equal(blocked("python train.py | Out-Host -Paging"), true);
    assert.equal(blocked("Export-Csv -Path /dev/null -InputObject (Get-ChildItem)"), true);
});

test("here-strings and quoting", () => {
    const hereString = "python train.py | tail -5";
    assert.equal(blocked(`Write-Output @'\n${hereString}\n'@ | Select-Object -First 5`), false);
    assert.equal(blocked(`iex @'\n${hereString}\n'@`), true);
    assert.equal(blocked(`Invoke-Expression @'\n${hereString}\n'@`), true);
    assert.equal(blocked(`iex @"\n${hereString}\n"@`), true);
    assert.equal(blocked("iex @'\nls | head -5\n'@"), false);
    assert.equal(blocked(`powershell -Command @'\n${hereString}\n'@`), true);

    assert.equal(blocked('Write-Output "abc"" | tail -5 "'), false);
    assert.equal(blocked('Write-Output "abc""; python train.py | tail -5'), false);
    assert.equal(blocked('Write-Output "$(python train.py | tail -5)" | Select-Object -First 5'), true);
    assert.equal(blocked("Write-Output '$(python train.py | tail -5)' | Select-Object -First 5"), false);
    assert.equal(blocked("python train.py `| tail -5"), false);
});

test("expandable here-strings analyze command substitutions", () => {
    assert.equal(blocked('Write-Output @"\n$(python train.py | Select-Object -First 5)\n"@'), true);
    assert.equal(blocked('Write-Output @"\n$(Get-ChildItem | Select-Object -First 5)\n"@'), false);
    assert.equal(
        blocked('$x = @"\n$(python train.py | Select-Object -First 5)\n"@; $x | Select-Object -First 2'),
        true,
    );
    assert.equal(blocked("Write-Output @'\n$(python train.py | Select-Object -First 5)\n'@"), false);
});

test("calculated property script blocks are executed", () => {
    assert.equal(
        blocked("Get-ChildItem | Select-Object @{n='x';e={ python train.py | Select-Object -First 5 }}"),
        true,
    );
    assert.equal(blocked("Get-ChildItem | Select-Object @{n='x';e={ Get-Item $_ }}"), false);
});

test("statement bodies and functions carry producer risk", () => {
    for (const command of [
        "foreach ($x in 1..3) { python train.py | Select-Object -First 5 } | Select-Object -First 2",
        "for ($i=0; $i -lt 3; $i++) { python train.py | Select-Object -First 5 } | Select-Object -First 2",
        "switch (1) { 1 { python train.py | Select-Object -First 5 } } | Select-Object -First 2",
        "function f { python train.py | Select-Object -First 5 }; f | Select-Object -First 2",
    ]) {
        assert.equal(blocked(command), true, command);
    }
    for (const command of [
        "foreach ($x in 1..3) { Get-ChildItem | Select-Object -First 5 } | Select-Object -First 2",
        "for ($i=0; $i -lt 3; $i++) { Get-ChildItem | Select-Object -First 5 } | Select-Object -First 2",
        "switch (1) { 1 { Get-ChildItem | Select-Object -First 5 } } | Select-Object -First 2",
        "function f { Get-ChildItem | Select-Object -First 5 }; f | Select-Object -First 2",
        "Get-ChildItem | ForEach-Object { $_.FullName.Substring(1) } | Group-Object | Select-Object -First 30",
        'Get-ChildItem | ForEach-Object { "--- " + $_.Name; Get-Content $_.FullName } | Select-Object -First 5',
    ]) {
        assert.equal(blocked(command), false, command);
    }
});

test("lexical expressions and variable braces are not commands", () => {
    assert.equal(blocked("'tail'"), false);
    assert.equal(blocked("Write-Output ('head')"), false);
    assert.equal(blocked("@('tail')"), false);
    assert.equal(blocked("Write-Output @{ tail = 1 }"), false);
    assert.equal(blocked("Get-ChildItem ${head}"), false);
    assert.equal(blocked("@(python train.py | Select-Object -First 5)"), true);
});

test("independent script-block hosts do not inherit pipeline risk", () => {
    assert.equal(
        blocked("Invoke-Command -ComputerName x -ScriptBlock { Get-ChildItem | Select-Object -First 5 }"),
        false,
    );
    assert.equal(blocked("Start-Job -ScriptBlock { Get-ChildItem | Select-Object -First 5 }"), false);
    assert.equal(
        blocked("Invoke-Command -ScriptBlock { python train.py | Select-Object -First 5 }"),
        true,
    );
    assert.equal(blocked("Start-Job -ScriptBlock { python train.py | Select-Object -First 5 }"), true);
});

test("quick and quiet null redirects agree with Bash policy", () => {
    assert.equal(blocked("Get-ChildItem > $null"), true);
    assert.equal(blocked("Get-ChildItem *> $null"), true);
    assert.equal(blocked("Get-ChildItem 2> $null"), false);
    assert.equal(blocked("New-Item x > $null"), false);
});

test("bash payloads use the bash analyzer", () => {
    assert.equal(blocked('bash -c "python train.py | tail -5"'), true);
    assert.equal(blocked('wsl bash -lc "python train.py | tail -5"'), true);
    assert.equal(blocked('ssh host "python train.py | tail -5"'), true);
    assert.equal(blocked('ssh host "ls | head -5"'), false);
});

test("dynamic script values are analyzed", () => {
    assert.equal(blocked("$cmd = 'python train.py | tail -5'; iex $cmd"), true);
    assert.equal(blocked("$cmd = 'python train.py | tail -5'; & $cmd"), true);
    assert.equal(blocked("$cmd = 'Get-ChildItem | Select-Object -First 5'; & $cmd"), false);
    assert.equal(blocked("[scriptblock]::Create('python train.py | tail -5')"), true);
    assert.equal(blocked("& ([scriptblock]::Create('python train.py | tail -5'))"), true);
    assert.equal(blocked("$code = 'python train.py | tail -5'; [scriptblock]::Create($code)"), true);
    assert.equal(blocked("Start-Process foo -RedirectStandardOutput $null"), true);
    assert.equal(blocked("Start-Process foo -RedirectStandardOutput out.log"), false);
    assert.equal(
        blocked("Start-Process pwsh -ArgumentList '-NoProfile','-Command','python train.py | tail -5'"),
        true,
    );
    assert.equal(
        blocked("Start-Process pwsh -ArgumentList '-NoProfile','-Command','ls | head -5'"),
        false,
    );
});

test("PowerShell files are inspected when invoked", () => {
    assert.equal(blocked(`pwsh -NoProfile -File ${filterScript}`), true);
    assert.equal(blocked(`powershell -NoProfile -File ${filterScript}`), true);
    assert.equal(blocked(`pwsh -NoProfile -File ${join(tempDir, "missing.ps1")}`), false);
});

test("redirects and discard sinks", () => {
    assert.equal(blocked("python train.py > out.log"), false);
    assert.equal(blocked("python train.py 2> out.log"), false);
    assert.equal(blocked("python train.py > $null"), true);
    assert.equal(blocked("python train.py 2>$null"), true);
    assert.equal(blocked("python train.py > /dev/null"), true);
    assert.equal(blocked("python train.py > NUL"), process.platform === "win32");
    assert.equal(blocked("Out-File /dev/null"), true);
    assert.equal(blocked("Set-Content -Path $null -Value x"), true);
    assert.equal(blocked("Get-Content log.txt > $null"), true);
    assert.equal(blocked("Get-Content log.txt 2>$null"), false);
    assert.equal(blocked("Get-ChildItem missing -ErrorAction SilentlyContinue"), false);
    assert.equal(blocked("python train.py -ErrorAction SilentlyContinue"), true);
    assert.equal(blocked("$ErrorActionPreference='SilentlyContinue'; Get-ChildItem"), true);
    assert.equal(blocked("python train.py | Tee-Object -FilePath out.log | Select-Object -First 2"), true);
    assert.equal(blocked("Get-Content log.txt | Tee-Object -FilePath out.log | Select-Object -First 2"), false);
});

test("pagers and nested wrappers", () => {
    assert.equal(blocked("rg foo file | less"), true);
    assert.equal(blocked("Get-Content log.txt | more"), true);
    assert.equal(blocked("ssh host 'ls | head -5'"), false);
    assert.equal(blocked("ssh host 'python train.py | head -5'"), true);
    assert.equal(blocked('cmd /c "python train.py | Select-Object -First 5"'), true);
    assert.equal(blocked('cmd /c "ls | Select-Object -First 5"'), false);
    assert.equal(blocked('pwsh -NoProfile -Command "python train.py | Select-Object -First 5"'), true);
    assert.equal(blocked('pwsh -NoProfile -Command "ls | Select-Object -First 5"'), false);
});

test("expression grouping and assignment keep producer risk", () => {
    for (const command of [
        "@(Get-ChildItem) | Select-Object -First 5",
        "$(Get-ChildItem) | Select-Object -First 5",
        "(Get-ChildItem) | Select-Object -First 5",
        "$r = @(Get-ChildItem); $r | Select-Object -First 5",
        "$r = $(Get-ChildItem); $r | Select-Object -First 5",
    ]) {
        assert.equal(blocked(command), false, command);
    }
    for (const command of [
        "@(python train.py) | Select-Object -First 5",
        "$r = @(python train.py); $r | Select-Object -First 5",
        "$r = (python train.py); $r | Select-Object -First 5",
        "$r = $(python train.py); $r | Select-Object -First 5",
    ]) {
        assert.equal(blocked(command), true, command);
    }
});

test("$null assignment inspects command expressions", () => {
    assert.equal(blocked("$null = @(python train.py)"), true);
    assert.equal(blocked("$null = (python train.py)"), true);
    assert.equal(blocked("$null = $(python train.py)"), true);
    assert.equal(blocked("$null = @(Get-ChildItem)"), false);
    assert.equal(blocked("$null = Get-ChildItem"), false);
    assert.equal(blocked("$null = New-Item x"), false);
});

test("variable values are resolved at their use site", () => {
    assert.equal(
        blocked("$cmd='python train.py | Select-Object -First 5'; iex $cmd; $cmd='ls'"),
        true,
    );
    assert.equal(
        blocked("$cmd='ls'; iex $cmd; $cmd='python train.py | Select-Object -First 5'"),
        false,
    );
    assert.equal(blocked("iex $cmd; $cmd='python train.py | Select-Object -First 5'"), false);
});

test("function definitions do not make a PowerShell source risky", () => {
    assert.equal(
        blocked(
            "function f { python train.py | Select-Object -First 5 }; Get-ChildItem | Select-Object -First 5",
        ),
        false,
    );
    assert.equal(
        blocked("function f { python train.py | Select-Object -First 5 }; f | Select-Object -First 5"),
        true,
    );
});

test("direct, dot-sourced, and piped script files are inspected", () => {
    assert.equal(blocked(`pwsh -NoProfile -File ${filterScript}`), true);
    assert.equal(blocked(`pwsh ${filterScript}`), true);
    assert.equal(blocked(`& ${filterScript}`), true);
    assert.equal(blocked(`. ${filterScript}`), true);
    assert.equal(blocked(`Invoke-Command -FilePath ${filterScript}`), true);
    assert.equal(blocked(`Start-Job -FilePath ${filterScript}`), true);
    assert.equal(blocked(`Get-Content ${filterScript} | Invoke-Expression`), true);
    assert.equal(blocked(`Invoke-Expression (Get-Content ${filterScript} -Raw)`), true);
    assert.equal(blocked(`& ([scriptblock]::Create((Get-Content -Raw ${filterScript})))`), true);
});

test("encoded and Start-Process command payloads are inspected", () => {
    const encoded = Buffer.from("python train.py | Select-Object -First 5", "utf16le").toString("base64");
    assert.equal(blocked(`pwsh -EncodedCommand ${encoded}`), true);
    assert.equal(blocked(`powershell -EncodedCommand ${encoded}`), true);
    assert.equal(
        blocked('Start-Process cmd -ArgumentList "/c","python train.py | Select-Object -First 5"'),
        true,
    );
    assert.equal(
        blocked('Start-Process cmd -ArgumentList "/c","Get-ChildItem | Select-Object -First 5"'),
        false,
    );
});

test("PowerShell background and call operators are distinct", () => {
    assert.equal(blocked("Write-Output ready & python train.py | Select-Object -First 5"), true);
    assert.equal(blocked("python train.py & Get-ChildItem | Select-Object -First 5"), false);
    assert.equal(blocked("Write-Output ready & Get-ChildItem | Select-Object -First 5"), false);
    assert.equal(blocked("$dirty=& git status --porcelain; $dirty | Select-Object -First 5"), false);
});

test("literal variable sink targets", () => {
    assert.equal(blocked("$sink=$null; python train.py > $sink"), true);
    assert.equal(blocked("$sink=$null; Get-ChildItem > $sink"), true);
    assert.equal(blocked("$sink='out.log'; python train.py > $sink"), false);
});

test("scripts read from PowerShell stdin", () => {
    assert.equal(blocked(`Get-Content ${filterScript} | pwsh -NoProfile -Command -`), true);
    assert.equal(blocked(`Get-Content ${quickPowerShellScript} | pwsh -NoProfile -Command -`), false);
    assert.equal(blocked("'python train.py | Select-Object -First 5' | pwsh -NoProfile -Command -"), true);
    assert.equal(blocked("'Get-ChildItem | Select-Object -First 5' | pwsh -NoProfile -Command -"), false);
});

test("wrapper producers inherit nested quickness", () => {
    assert.equal(blocked("iex 'Get-ChildItem' | Select-Object -First 5"), false);
    assert.equal(blocked("iex 'python train.py' | Select-Object -First 5"), true);
    assert.equal(blocked("pwsh -Command 'Get-ChildItem' | Select-Object -First 5"), false);
    assert.equal(blocked("pwsh -Command 'python train.py' | Select-Object -First 5"), true);
});

test("PowerShell script-block hosts and stdin commands share risk", () => {
    assert.equal(blocked("Get-ChildItem | Group-Object -Property { python train.py } | Select-Object -First 5"), true);
    assert.equal(blocked("Get-ChildItem | Group-Object -Property { Get-ChildItem } | Select-Object -First 5"), false);
    assert.equal(blocked("Invoke-Command -ScriptBlock { Get-ChildItem } | Select-Object -First 5"), false);
    assert.equal(blocked("Invoke-Command -ScriptBlock { hostname } -ErrorAction SilentlyContinue"), false);
    assert.equal(blocked("Invoke-Command -ScriptBlock { python train.py } | Select-Object -First 5"), true);
    assert.equal(blocked("Start-Job -ScriptBlock { python train.py } | Select-Object -First 5"), false);
});

test("find, fd, and xargs execute nested commands", () => {
    assert.equal(blocked("find . -exec sh -c 'python train.py | tail -5' \\;"), true);
    assert.equal(blocked("find . -exec sh -c 'ls | head -5' \\;"), false);
    assert.equal(blocked("xargs -n 1 sh -c 'python train.py | tail -5'"), true);
    assert.equal(blocked("xargs -n 1 sh -c 'ls | head -5'"), false);
    assert.equal(blocked("fd . -x sh -c 'python train.py | tail -5'"), true);
    assert.equal(blocked("fd . -x sh -c 'ls | head -5'"), false);
});

test("general PowerShell shapes and expression access", () => {
    assert.equal(blocked("python -m pip list 2>$null | Select-String torch"), false);
    assert.equal(blocked("python -m pip install foo | Select-Object -First 5"), true);
    assert.equal(blocked("python -m pytest --collect-only | Select-Object -First 5"), false);
    assert.equal(blocked("python -m pytest | Select-Object -First 5"), true);
    assert.equal(blocked("Start-Process -FilePath python -ArgumentList x.py -PassThru | Select-Object Id"), false);
    assert.equal(
        blocked("$c = (Invoke-WebRequest -Uri https://example.com).Content; $c | Select-String foo"),
        false,
    );
    assert.equal(blocked("$c = (python train.py).output; $c | Select-Object -First 5"), true);
});

test("PowerShell script files keep their quickness under an outer filter", () => {
    assert.equal(blocked(`pwsh -File ${quickPowerShellScript} | Select-Object -First 5`), false);
    assert.equal(blocked(`pwsh -File ${filterScript} | Select-Object -First 5`), true);
    assert.equal(blocked(`& ${quickPowerShellScript} | Select-Object -First 5`), false);
    assert.equal(blocked(`& ${filterScript} | Select-Object -First 5`), true);
    assert.equal(blocked(`${setupPowerShellScript} | Select-Object -First 5`), false);
    assert.equal(blocked(`& ${longPowerShellScript} | Select-Object -First 5`), true);
    assert.equal(blocked(`pwsh -File ${longPowerShellScript} | Select-Object -First 5`), true);
});

test("timeout and config behavior", () => {
    assert.equal(blocked("python train.py | Select-Object -First 5", 10), false);
    assert.equal(blocked("python train.py | Select-Object -First 5", 11), true);
    assert.equal(blocked("python train.py | Select-Object -First 5", undefined), true);
    assert.equal(blocked("Get-ChildItem | Select-Object -First 5", 60, { allowReadOnlyProducers: false }), true);
    assert.equal(blocked("Get-Content log.txt 2>$null", 60, { allowQuickStderrNull: false }), true);
    assert.equal(blocked("python train.py > /dev/null", 60, { blockRedirects: false }), false);
    assert.equal(blocked("python train.py | Out-Null", 60, { blockDiscards: false }), false);
    assert.equal(blocked("python train.py | Select-Object -First 5", 60, { ignoredCommands: ["Select-Object"] }), false);
    assert.equal(blocked("python train.py | Select-Object -First 5", 60, { enabled: false }), false);
});

test("PowerShell 7 truncators and random selectors", () => {
    for (const command of [
        "python train.py | Sort-Object -Top 5",
        "python train.py | Sort-Object -Bottom 5",
        "python train.py | Get-Random",
        "python train.py | Get-Random -Count 5",
    ]) {
        assert.equal(blocked(command), true, command);
    }
    assert.equal(blocked("Get-ChildItem | Sort-Object -Top 5"), false);
    assert.equal(blocked("Get-ChildItem | Get-Random -Count 5"), false);
    assert.equal(blocked("python train.py | Get-Random -Shuffle"), false);
});

test("hashtable expressions execute but keys and script blocks stay data", () => {
    for (const command of [
        "$h=@{x=(python train.py | Select-Object -First 5)}",
        "$h=@{x=$(python train.py | Select-Object -First 5)}",
        "$h=@{x=@(python train.py | Select-Object -First 5)}",
    ]) {
        assert.equal(blocked(command), true, command);
    }
    assert.equal(blocked("$h=@{x={python train.py | Select-Object -First 5}}"), false);
    assert.equal(blocked("$h=@{ tail = 1 }"), false);
});

test("[void] discards, variable here-strings, and parenthesized expressions", () => {
    assert.equal(blocked("[void](python train.py)"), true);
    assert.equal(blocked("$null = [void](python train.py)"), true);
    assert.equal(blocked("[void](Get-ChildItem)"), false);
    assert.equal(blocked("[void]$set.Add(1)"), false);
    for (const command of [
        "$code=@'\npython train.py | Select-Object -First 5\n'@; iex $code",
        "$code=@'\npython train.py | Select-Object -First 5\n'@; [scriptblock]::Create($code)",
        "$code='python train.py | Select-Object -First 5'; iex ($code)",
        "$code='python train.py | Select-Object -First 5'; iex @code",
    ]) {
        assert.equal(blocked(command), true, command);
    }
});

test("adb and shell wrappers use the target analyzer", () => {
    for (const command of [
        'adb shell "logcat -d | grep x | tail -5"',
        '$adb="C:\\android\\adb.exe"; & $adb shell "logcat -d | grep x | tail -5"',
        'su -c "logcat -d | grep x | tail -5"',
        'runuser -c "logcat -d | grep x | tail -5"',
        'script -c "logcat -d | grep x | tail -5" /dev/null',
        'tmux new-session -d -s x "python train.py | tail -5"',
        'systemd-run -- python train.py | tail -5',
    ]) {
        assert.equal(blocked(command), true, command);
    }
});

test("shell files, container commands, and combined Start-Process arguments", () => {
    assert.equal(blocked(`bash ${shellScript}`), true);
    assert.equal(blocked(`wsl bash ${shellScript}`), true);
    assert.equal(blocked(`bash -n ${shellScript}`), false);
    for (const command of [
        "docker exec c sh -c 'python train.py | tail -5'",
        "podman exec c sh -c 'python train.py | tail -5'",
        "kubectl exec c -- sh -c 'python train.py | tail -5'",
        "docker exec c pwsh -Command 'python train.py | Select-Object -First 5'",
        `Start-Process pwsh -ArgumentList "-NoProfile -Command 'python train.py | Select-Object -First 5'"`,
    ]) {
        assert.equal(blocked(command), true, command);
    }
    assert.equal(blocked("docker exec c sh -c 'ls | head -5'"), false);
    assert.equal(blocked("wsl -d Ubuntu bash -lc 'ls | head -5'"), false);
});

test("env, command, and find execute their nested command", () => {
    for (const command of [
        "env python train.py | Select-Object -First 5",
        "command python train.py | Select-Object -First 5",
        "find . -name '*.py' -exec python train.py {} \\; | Select-Object -First 5",
    ]) {
        assert.equal(blocked(command), true, command);
    }
    assert.equal(blocked("env ls | Select-Object -First 5"), false);
    assert.equal(blocked("command ls | Select-Object -First 5"), false);
    assert.equal(blocked("find . -name '*.py' | Select-Object -First 5"), false);
});

test("dynamic PowerShell script paths are resolved", () => {
    assert.equal(blocked(`$p='${filterScript}'; . $p`), true);
    assert.equal(blocked(`$p='${filterScript}'; & $p`), true);
});

test.after(() => rmSync(tempDir, { recursive: true, force: true }));
