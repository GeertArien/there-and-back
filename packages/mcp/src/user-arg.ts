/**
 * The user the stdio program acts for: `--user <name>`, `--user=<name>`, or
 * MCP_USER. The argument wins over the variable. Undefined when neither is
 * given.
 */
export function userArgument(argv: readonly string[], env: NodeJS.ProcessEnv): string | undefined {
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--user") return argv[i + 1]?.trim() || undefined;
    if (arg.startsWith("--user=")) return arg.slice("--user=".length).trim() || undefined;
  }
  return env.MCP_USER?.trim() || undefined;
}
