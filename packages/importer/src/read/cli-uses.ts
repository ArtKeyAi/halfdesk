import { BUNDLED_CATALOG, type ServiceCatalog } from '@halfdesk/types';

/**
 * The catalog's command-line tools an instruction runs (`gh pr create`, `gcloud auth list`): a shell line in a fenced
 * code block, or an inline code span, that starts with the tool's command. Prose that only names a tool ("GitHub's
 * gh CLI") isn't a use. Each becomes a service that takes its CLI (`cli: official`), set up in the suite's setup.
 */

const FENCE = /```[^\n]*\n([\s\S]*?)```/g;
const SPAN = /`([^`\n]+)`/g;

/** The shell lines and code spans in a text. */
function codeLines(text: string): string[] {
  const lines: string[] = [];
  const outside = text.replace(FENCE, (_match, body: string) => {
    lines.push(...body.split('\n'));
    return '\n';
  });
  for (const match of outside.matchAll(SPAN)) lines.push(match[1]!);
  return lines;
}

/** The catalog commands the text runs, in catalog order. */
export function cliCommandsIn(text: string, catalog: ServiceCatalog = BUNDLED_CATALOG): string[] {
  const commands = catalog.services.flatMap((service) => (service.cli ? [service.cli.command] : []));
  const lines = codeLines(text);
  return commands.filter((command) => {
    const runs = new RegExp(`^\\s*(?:[$>]\\s*)?(?:sudo\\s+)?(?:npx\\s+)?${command.replace(/[.]/g, '\\.')}\\s+[a-z-]`);
    return lines.some((line) => runs.test(line));
  });
}

/** The catalog service whose CLI is this command, by id. */
export function cliServiceOf(command: string, catalog: ServiceCatalog = BUNDLED_CATALOG): string | null {
  return catalog.services.find((service) => service.cli?.command === command)?.id ?? null;
}
