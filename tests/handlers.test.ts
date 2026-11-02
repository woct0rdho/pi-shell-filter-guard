import assert from "node:assert/strict";
import test from "node:test";

import shellFilterGuard from "../src/index.ts";

type Handler = (event: { toolName: string; input: Record<string, unknown> }, ctx: Record<string, unknown>) => unknown;

function capture(register: (pi: unknown) => void): Handler[] {
    const handlers: Handler[] = [];
    register({
        on(event: string, callback: Handler) {
            if (event === "tool_call") handlers.push(callback);
        },
    });
    assert.equal(handlers.length, 2, "expected one handler per shell");
    return handlers;
}

function invoke(
    handlers: Handler[],
    event: { toolName: string; input: Record<string, unknown> },
    ctx: Record<string, unknown>,
): unknown {
    for (const handler of handlers) {
        const result = handler(event, ctx);
        if (result !== undefined) return result;
    }
    return undefined;
}

const ctx = { cwd: process.cwd(), ui: { notify() {} } };

test("single entry point blocks a bash long producer through head", () => {
    const result = invoke(
        capture(shellFilterGuard as never),
        { toolName: "bash", input: { command: "python train.py | head -5", timeout: 60 } },
        ctx,
    ) as { block?: boolean; reason?: string } | undefined;
    assert.equal(result?.block, true);
    assert.match(result?.reason ?? "", /truncating command `head`/);
});

test("single entry point blocks a PowerShell long producer through Select-Object", () => {
    const result = invoke(
        capture(shellFilterGuard as never),
        { toolName: "powershell", input: { command: "python train.py | Select-Object -First 5", timeout: 60 } },
        ctx,
    ) as { block?: boolean; reason?: string } | undefined;
    assert.equal(result?.block, true);
    assert.match(result?.reason ?? "", /truncating command `Select-Object -first`/);
});

test("single entry point ignores other tools and allowed commands", () => {
    const handlers = capture(shellFilterGuard as never);
    assert.equal(invoke(handlers, { toolName: "edit", input: {} }, ctx), undefined);
    assert.equal(
        invoke(handlers, { toolName: "bash", input: { command: "ls | head -5", timeout: 60 } }, ctx),
        undefined,
    );
    assert.equal(
        invoke(handlers, { toolName: "powershell", input: { command: "Get-ChildItem | Select-Object -First 5", timeout: 60 } }, ctx),
        undefined,
    );
});
