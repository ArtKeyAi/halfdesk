import { readFileSync } from 'node:fs';

/**
 * Test helper for the scrubbed transcripts in `fixtures/`, recorded live on agy 1.5.15 (M2 spike), and
 * `turn-mcp-dispatcher` on agy 1.6.1 (issue #1) with two MCP servers, `halfdesk` and `crm_data`. Each line is `{"dir":"out"|"in","msg":…}`: `out` is what the client sent, `in` what agy sent.
 * They ran in `C:\Users\user\AppData\Local\Temp\m2\agy\work`.
 */
export const FIXTURE_CWD = 'C:\\Users\\user\\AppData\\Local\\Temp\\m2\\agy\\work';

export interface FixtureLine {
  dir: 'in' | 'out';
  msg: { id?: string | number; method?: string; params?: unknown; result?: unknown; error?: unknown };
}

export function readFixture(name: string): FixtureLine[] {
  return readFileSync(new URL(`./fixtures/${name}.jsonl`, import.meta.url), 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as FixtureLine);
}

/** What agy sent, in order: notifications, its own requests, and its replies. */
export const fromAgent = (name: string) => readFixture(name).filter((line) => line.dir === 'in').map((line) => line.msg);

/** The reply to the client request with `method`. */
export function replyTo(name: string, method: string): unknown {
  const lines = readFixture(name);
  const request = lines.find((line) => line.dir === 'out' && line.msg.method === method);
  return lines.find((line) => line.dir === 'in' && !line.msg.method && line.msg.id === request?.msg.id)?.msg.result;
}

export function readUsageFixture(): string {
  return readFileSync(new URL('./fixtures/usage.json', import.meta.url), 'utf8');
}
