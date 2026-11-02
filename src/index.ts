import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { registerBashGuard } from "./bash/guard.ts";
import { loadShellFilterGuardConfig } from "./common/config.ts";
import { registerPowerShellGuard } from "./powershell/guard.ts";

// Single Pi entry point for both built-in shell tools. Each language module
// registers its own `tool_call` handler and ignores the other tool.
export default function shellFilterGuard(pi: ExtensionAPI): void {
    const config = loadShellFilterGuardConfig();
    if (config.enabled === false) return;
    registerBashGuard(pi, config);
    registerPowerShellGuard(pi, config);
}
