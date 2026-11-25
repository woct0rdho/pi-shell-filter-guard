# pi-shell-filter-guard

A Pi extension that rejects bash and PowerShell commands which would hide the output of a potentially long-running command from Pi.

## Configuration

One config for the single extension: `~/.pi/agent/shell-filter-guard.json`

```json
{
  "enabled": true,
  "timeoutThresholdSeconds": 10,
  "blockRedirects": true,
  "blockDiscards": true,
  "allowReadOnlyProducers": true,
  "allowQuickStderrNull": true,
  "notify": false,
  "extraFilters": ["my-filter"],
  "ignoredCommands": ["sort"]
}
```

Environment overrides:

| Variable | Meaning |
| --- | --- |
| `PI_SHELL_FILTER_GUARD=0` | disable the extension |
| `PI_SHELL_FILTER_GUARD_TIMEOUT=10` | timeout threshold in seconds |
| `PI_SHELL_FILTER_GUARD_REDIRECTS=0` | allow null/device redirects |
| `PI_SHELL_FILTER_GUARD_DISCARDS=0` | allow PowerShell discard cmdlets |
| `PI_SHELL_FILTER_GUARD_READ_ONLY=0` | strict: filter read-only producers too |
| `PI_SHELL_FILTER_GUARD_QUICK_STDERR=0` | reject quick-command stderr null redirects |
| `PI_SHELL_FILTER_GUARD_NOTIFY=1` | show a TUI notification |
| `PI_SHELL_FILTER_GUARD_EXTRA_FILTERS=a,b` | additional lossy command names |
| `PI_SHELL_FILTER_GUARD_IGNORED_COMMANDS=a,b` | commands to ignore |

- `blockRedirects` controls null/device sinks. Regular-file redirects are allowed.
- `blockDiscards` applies to PowerShell `Out-Null`, `$null = <command>`, `[void](<command>)`, `Out-GridView`, `Out-Printer`, `clip`, `Set-Clipboard`, and `-ErrorAction SilentlyContinue/Ignore`.
- `allowReadOnlyProducers` controls whether filters after quick producers are allowed. Set it to `false` for strict filtering.
- `allowQuickStderrNull` controls stderr-only null redirects for quick commands. Stdout discards stay rejected.

## Behavior

- Read-only producers such as `rg`, `grep`, `cat`, `ls`, `git status`, `npm list`, `adb devices`, `adb shell input ...`, `npx --yes @electron/asar list`, `7z l`, `curl -I`, `Get-Content`, `Get-ChildItem`, `Get-Process`, `Format-Hex`, `Get-StartApps`, `gh pr view`, `pip list`, `sqlite3 ... SELECT`, and `git merge-tree` may be filtered.
- General module forms are normalized before classification: `python -m pip list/show/freeze/check` follows the `pip` policy, `python -m ruff ...` follows the `ruff` policy, and `pytest --collect-only` / `python -m pytest --collect-only` are listing queries. Other Python modules and arbitrary `python -c` code remain unknown producers.
- Tests, builds, model runs, downloads, package installations, and other unknown producers may not.
- A long stage anywhere in a pipeline keeps a downstream filter rejected even if the pipeline starts with a quick producer.
- Standalone `head`/`tail`/`Get-Content` file reads are allowed, including glob operands. Live truncation (`tail -f`, `Get-Content -Wait`) is rejected.
- Regular-file redirects are allowed. `/dev/null`, `$null`, `NUL`, devices, FIFOs, and sockets are rejected, including when the target is a simple assigned variable (`> $NULL`, `> $sink`).
- Quick stderr-only null redirects are allowed. Stdout null redirects are not. Quiet side-effecting commands such as `mkdir`, `rm`, `New-Item`, and `Remove-Item` may still discard routine null output.
- Bash here-doc bodies are data by default. An unquoted here-doc still gets its command substitutions analyzed, and a shell reading stdin from a here-doc, here-string, or input redirection (`bash <<EOF`, `sh -s < script.sh`, `ssh host 'bash -s' < script.sh`, `bash <<< '...'`) has that payload analyzed as a script. Command substitutions containing here-documents are matched without treating their bodies as shell structure.
- Nested `bash -c`, `eval`, `wsl`, `ssh`, `adb shell`, `su -c`, `runuser -c`, `script -c`, `tmux new-session`, `systemd-run`, `docker exec`, `podman exec`, `kubectl exec`, `cmd /c`, `pwsh -Command`, and `pwsh -EncodedCommand` scripts are inspected by the target-language guard. Cluster and inline option forms such as `script -qec`, `su -lc`, and `pwsh -Command:...` are handled. Shell option values such as `bash -o pipefail -c` and `bash -euo pipefail -c` are handled. `ssh`, `adb shell`, and the `su` family assume a POSIX shell by default. `cmd /c` is treated as a command-line payload.
- Wrapper-like externals `env`, `command`, `find -exec`, `fd -x`, and `xargs` derive producer risk from the command they execute, so a quick nested command stays quick and a long one does not. Wrapper stages (`bash -c`, `eval`, `ssh`, `wsl`, `adb shell`, container exec, source/dot-source, `pwsh -Command`, `iex`, `cmd /c`) also preserve the nested producer's quickness for an outer filter. Remote payloads are assessed as remote commands and do not read local files from the caller's filesystem.
- General quiet setup commands (`alias`, `hash`, `unset`, `export`, `set`, `shopt`, `unalias`, `exit`, and similar) may discard their null redirects. `Start-Process` and `Measure-Command` are quick/quiet PowerShell producers. Their child output is not the pipeline output.
- Bash `case` patterns, extglob groups (including `!(...)`), `[[ ... ]]`, and `(( ... ))` conditions are lexical contexts, not pipelines. ANSI-C quoting, `env -S`, and shell options before `-c` are parsed correctly.
- Bash regular-file input redirection is data unless the receiving shell executes its stdin as a script. Literal here-strings are data, not upstream commands. Process substitution still propagates producer risk. `<>` is treated as both input and output, so `<> /dev/null` is rejected.
- Bash compound command bodies and headers (`for`, `while`, `if`, `{ ... }`, `( ... )`, function definitions) determine whether a filter is safe, including a filter in the opener stage itself. Literal scalar variables, arrays, positional parameters, and `mapfile`/`readarray` buffers carry producer risk to later filters. Literal string variables are resolved for `eval`, `bash -c`, source paths, and command names. Launcher wrappers such as `timeout`, `taskset`, `numactl`, `setpriv`, and `perf` are unwrapped.
- Direct Bash script execution and `source`/`.` are inspected when the script path is literal or a simple assigned variable. Function definitions do not make a sourced setup script risky by themselves. Calling a function inherits the risk of its body. Command substitutions are evaluated as producers separately from the surrounding stage. Syntax-only `bash -n` is not treated as execution. Quick script files keep their quickness when used as an outer pipeline producer.
- PowerShell `-File`, positional `.ps1` execution, `&`/`.` script invocation, `Invoke-Command -FilePath`, `Start-Job -FilePath`, `Get-Content ... | Invoke-Expression`, and `Get-Content ... | pwsh -Command -` sources are inspected when local or when the path is a simple assigned variable. Quick script files retain their quickness when used as an outer pipeline producer. Shell script files passed to `bash`/`sh`, including through `wsl`, are also inspected. `Start-Process` argument lists and standard-stream redirections are checked for nested shell commands and discard sinks.
- PowerShell variable provenance survives simple assignments, member access, `try` blocks, and value expressions. Script-block hosts (`ForEach-Object`, `Where-Object`, `Group-Object`, `Sort-Object`, `Measure-Object`, `Select-Object`, and `Format-*`) that invoke an unknown or long producer propagate risk to the outer pipeline. Statement bodies (`foreach`, `for`, `while`, `if`, `switch`), function calls, and calculated-property script blocks (`@{ e = { ... } }`) also contribute producer risk. Function definitions alone do not. A called function inherits the risk of its body. `Start-Job` is a job-object producer and stays quick. `Invoke-Command -ScriptBlock` follows the block's producer risk. A `&` after a command is treated as PowerShell's background operator without breaking call-operator forms such as `$value = & command`.
- PowerShell expression grouping is evaluated consistently: `(...)`, `@(...)`, and `$(...)` derive quick/risky status from their inner content, including member/index access such as `(Invoke-WebRequest ...).Content`, both in a pipeline and when assigned to a variable. `$null = @(...)`, `$null = (...)`, and `$null = $(...)` are inspected as command expressions. PowerShell variable values are resolved at the point of use, not by a global last-write map. Dynamic script values assigned to variables and passed to `iex`/`&`, `[scriptblock]::Create(...)`, `-EncodedCommand`, and `Start-Process` argument lists are inspected.
- `-ErrorAction SilentlyContinue/Ignore` and `$ErrorActionPreference = 'SilentlyContinue'/'Ignore'` are treated as stderr discards.
- PowerShell single-quoted here-string bodies are data. Double-quoted here-strings analyze their `$()` substitutions, and when a here-string is passed directly or through a simple variable to a script evaluator (`iex`/`Invoke-Expression`, `pwsh -Command`, or `powershell -Command`), the body is analyzed as PowerShell code. Scripts stored in variables and passed to `iex`/`&`, and `[scriptblock]::Create(...)` string literals, are also inspected, including parenthesized and `@splat` forms.
- PowerShell hashtable values are scanned for executing `(...)`, `@(...)`, and `$(...)` expressions. Calculated-property script blocks passed to `Select-Object`, `Sort-Object`, `Group-Object`, and `Format-*` are executed and inspected. `[void](<command>)` is treated as an explicit output discard.
- `Sort-Object -Top/-Bottom` and `Get-Random` are recognized as truncating selectors. `Get-Random -Shuffle` is not. Bash `shuf -n` is the analogous random truncator.

## Deliberate limits and policy differences

- This is not a universal command classifier. Arbitrary interpreters, project-specific helper scripts, and uncommon programs and flags remain unknown producers. Use a short timeout when they are genuinely fast.
- Regular-file output is accepted by design. A later filter of that file is allowed even though Pi does not receive the full file contents.
- PowerShell `Get-ChildItem | Out-Null` is allowed, while Bash `ls > /dev/null` is rejected. `Out-Null` is a routine PowerShell plumbing cmdlet for quick query output. Bash stdout null redirects are kept conservative because they are also a common way to hide long output.
- Native `Invoke-WebRequest`/`Invoke-RestMethod` calls are treated as quick read-only queries. External `curl` without `-I` or an explicit null output remains an unknown-duration producer.

## Tests

```bash
pnpm install
pnpm test
```
