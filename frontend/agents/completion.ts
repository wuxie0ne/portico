export interface AgentCommand {
  name: string;
  description: string;
  input?: { hint: string };
}

export function isCommandQuery(text: string) {
  return /^[/$][^\s/$]*$/u.test(text);
}

// ACP advertises ordinary commands without the slash. Codex also publishes
// literal $skill names. Keep the two namespaces separate and never insert a
// provider's argument hint, description or markup into a person's draft.
export function commandMatches(commands: readonly AgentCommand[], text: string) {
  const matches: AgentCommand[] = [];
  if (!isCommandQuery(text)) return matches;
  const query = text.toLowerCase();
  const fragment = query.slice(1);
  const seen = new Set<string>();
  const exact: AgentCommand[] = [];
  const secondary: AgentCommand[] = [];
  for (const command of commands) {
    const name = /^[/$]/.test(command.name) ? command.name : "/" + command.name;
    if (name[0] !== query[0] || !/^[/$][^\s/$\p{Cc}\p{Cf}]+$/u.test(name) || seen.has(name)) continue;
    const lower = name.toLowerCase();
    if (!lower.includes(fragment)) continue;
    seen.add(name);
    const match = { ...command, name };
    if (name === text) exact.unshift(match);
    else if (lower === query) exact.push(match);
    else if (lower.startsWith(query)) matches.push(match);
    else secondary.push(match);
  }
  return exact.concat(matches, secondary);
}

export function commandText(command: AgentCommand) {
  return command.name + (command.input || command.name.startsWith("$") ? " " : "");
}
