import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { damagedCopies, readPaused, readSchedules, updateSchedules, type StoredSchedule } from './store';

const SUITE = 'abcd1234';
const schedule = (id: string): StoredSchedule => ({
  id,
  suiteId: SUITE,
  title: `Schedule ${id}`,
  target: { workflow: 'default', inputs: {}, record: null },
  cron: '0 9 * * *',
  timezone: 'UTC',
  on: true,
  preApproved: false,
  preApprovalPaused: false,
  createdBy: 'you',
  proposal: null,
  createdAt: 1,
  lastFireAt: null,
  lastRunId: null,
  problem: null,
  events: [],
  approvedHash: null,
  armedAt: 1,
});

let data: string;
let dir: string;
beforeEach(() => {
  data = mkdtempSync(join(tmpdir(), 'dash-schedules-'));
  dir = join(data, 'suites', SUITE);
  mkdirSync(dir, { recursive: true });
});
afterEach(() => rmSync(data, { recursive: true, force: true }));

it.each([
  ['a file cut short', '{"version":1,"schedules":[{"id":"aaaa', null],
  ['another shape', '[]', null],
  ['entries that say nothing', JSON.stringify({ version: 1, schedules: [null, schedule('aaaa1111'), { title: 'Named' }] }), [null, 'Named']],
])('never writes over %s without a copy beside it', (_what, text, lost) => {
  writeFileSync(join(dir, 'schedules.json'), text);
  const good = lost ? ['aaaa1111'] : [];
  // Changed without being read first: the copy is kept all the same.
  updateSchedules(data, SUITE, (list) => [...list, schedule('bbbb2222')]);
  expect(readSchedules(data, SUITE).map((item) => item.id)).toEqual([...good, 'bbbb2222']);
  const copies = damagedCopies(data, [SUITE]);
  expect(copies).toMatchObject([{ suiteId: SUITE, lost }]);
  expect(readFileSync(copies[0]!.path, 'utf8')).toBe(text);
});

it('reads a file an editor saved with a BOM, and leaves a sound one alone', () => {
  writeFileSync(join(dir, 'schedules.json'), `\uFEFF${JSON.stringify({ version: 1, schedules: [schedule('aaaa1111')] })}`);
  expect(readSchedules(data, SUITE)).toHaveLength(1);
  expect(readPaused(data)).toBe(false);
  expect(readdirSync(dir)).toEqual(['schedules.json']);
});
