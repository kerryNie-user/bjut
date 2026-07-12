const COMMANDS = new Set([
  "setup",
  "login",
  "status",
  "logout",
  "test",
  "install-agent",
  "uninstall-agent",
  "web",
]);

export const HELP = `BJUT Network

用法:
  bjut-network setup
  bjut-network login [--non-interactive]
  bjut-network status
  bjut-network logout
  bjut-network test
  bjut-network install-agent
  bjut-network uninstall-agent
  bjut-network web
`;

export function parseArgs(argv) {
  if (argv.length === 0 || argv[0] === "help" || argv.includes("--help")) {
    return { command: "help", nonInteractive: false };
  }
  const command = argv[0];
  if (!COMMANDS.has(command)) throw new Error(`未知命令: ${command}`);
  const options = argv.slice(1);
  const nonInteractive = options.includes("--non-interactive");
  if (options.some((option) => option !== "--non-interactive") || (nonInteractive && command !== "login")) {
    throw new Error("命令参数无效");
  }
  return { command, nonInteractive };
}
