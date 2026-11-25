import { decodePowerShellEncodedCommand } from "../common/wrappers.ts";
import { commandArgument, parameterName, parameterValue, switchArgument } from "./policy.ts";
import type { CommandRef } from "./types.ts";

export type PowerShellWrapperScript = {
    script?: string;
    file?: string;
    label: string;
    readFileExpression?: boolean;
};

function positionalScript(ref: CommandRef): string | undefined {
    return ref.args
        .filter((arg) => parameterName(arg.value) === undefined)
        .map((arg) => arg.value)
        .join(" ");
}

// Return the script/file launched by a PowerShell wrapper. The caller decides
// how to resolve variables and how to analyze the result. This keeps the
// parser shared between risk assessment and diagnostics.
export function powershellWrapperScript(
    ref: CommandRef,
    canonical: string,
): PowerShellWrapperScript | undefined {
    if (canonical === "invoke-expression") {
        const script = commandArgument(ref.args, ["command"]) ?? positionalScript(ref);
        return script ? { script, label: "Invoke-Expression", readFileExpression: true } : undefined;
    }

    if (canonical === "pwsh" || canonical === "powershell") {
        const encoded = parameterValue(ref.args, ["encodedcommand", "e", "ec"]);
        const decoded = decodePowerShellEncodedCommand(encoded);
        if (decoded) return { script: decoded, label: "pwsh -EncodedCommand" };

        const command = commandArgument(ref.args, ["command", "c"]);
        if (command) return { script: command, label: "pwsh -Command" };

        const file = parameterValue(ref.args, ["file"]) ??
            ref.args.find((arg) => parameterName(arg.value) === undefined && /\.ps1$/i.test(arg.value))?.value;
        return file ? { file, label: "pwsh -File" } : undefined;
    }

    if (canonical === "cmd") {
        const script = switchArgument(ref.args, ["/c", "/k"]);
        return script ? { script, label: "cmd /c" } : undefined;
    }

    return undefined;
}
