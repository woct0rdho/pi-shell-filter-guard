import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
    configPath,
    loadShellFilterGuardConfig,
    resolveShellFilterGuardConfig,
} from "../src/common/config.ts";

test("one config file and one environment namespace", () => {
    const dir = mkdtempSync(join(tmpdir(), "shell-guard-config-"));
    const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
    const previousTimeout = process.env.PI_SHELL_FILTER_GUARD_TIMEOUT;
    const previousFilters = process.env.PI_SHELL_FILTER_GUARD_EXTRA_FILTERS;
    try {
        process.env.PI_CODING_AGENT_DIR = dir;
        writeFileSync(
            join(dir, "shell-filter-guard.json"),
            JSON.stringify({
                enabled: false,
                timeoutThresholdSeconds: 7,
                blockRedirects: false,
                blockDiscards: false,
                allowReadOnlyProducers: false,
                allowQuickStderrNull: false,
                notify: true,
                extraFilters: ["Foo"],
                ignoredCommands: ["Bar"],
            }),
        );
        assert.equal(configPath(), join(dir, "shell-filter-guard.json"));
        const config = loadShellFilterGuardConfig();
        assert.equal(config.enabled, false);
        assert.equal(config.timeoutThresholdSeconds, 7);
        assert.equal(config.blockRedirects, false);
        assert.equal(config.blockDiscards, false);
        assert.equal(config.allowReadOnlyProducers, false);
        assert.equal(config.allowQuickStderrNull, false);
        assert.equal(config.notify, true);
        assert.deepEqual(config.extraFilters, ["Foo"]);
        assert.deepEqual(config.ignoredCommands, ["Bar"]);

        process.env.PI_SHELL_FILTER_GUARD_TIMEOUT = "3";
        process.env.PI_SHELL_FILTER_GUARD_EXTRA_FILTERS = "Baz,Qux";
        const overridden = loadShellFilterGuardConfig();
        assert.equal(overridden.timeoutThresholdSeconds, 3);
        assert.deepEqual(overridden.extraFilters, ["Foo", "Baz", "Qux"]);

        const resolved = resolveShellFilterGuardConfig(overridden, (name) => name.toLowerCase());
        assert.equal(resolved.timeoutThresholdSeconds, 3);
        assert.deepEqual([...resolved.extraFilters], ["foo", "baz", "qux"]);
        assert.deepEqual([...resolved.ignoredCommands], ["bar"]);
    } finally {
        if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
        else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
        if (previousTimeout === undefined) delete process.env.PI_SHELL_FILTER_GUARD_TIMEOUT;
        else process.env.PI_SHELL_FILTER_GUARD_TIMEOUT = previousTimeout;
        if (previousFilters === undefined) delete process.env.PI_SHELL_FILTER_GUARD_EXTRA_FILTERS;
        else process.env.PI_SHELL_FILTER_GUARD_EXTRA_FILTERS = previousFilters;
        rmSync(dir, { recursive: true, force: true });
    }
});
