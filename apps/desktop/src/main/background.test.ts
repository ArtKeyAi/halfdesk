import type { AttentionItem } from '@halfdesk/types';
import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({}));

const { countsTowardRestartLimit, createRestartLimit, startTimeoutMs } = await import('./background');
const { trayMenu } = await import('./tray');

describe('background', () => {
  it('restarts the orchestrator at most 3 times in any hour', () => {
    const allow = createRestartLimit(3, 3_600_000);
    expect([0, 1_000, 2_000, 3_000].map(allow)).toEqual([true, true, true, false]);
    // The first restart is an hour old, so one more is allowed, and then none until the next ages out.
    expect(allow(3_600_000)).toBe(true);
    expect(allow(3_600_500)).toBe(false);
  });

  it('gives the first start of a new version a minute, and other starts 15 seconds', () => {
    expect(startTimeoutMs('0.1.3', '0.1.2')).toBe(60_000);
    expect(startTimeoutMs('0.1.3', null)).toBe(60_000);
    expect(startTimeoutMs('0.1.3', '0.1.3')).toBe(15_000);
  });

  it('counts a crash toward the restart limit, but not a start that timed out', () => {
    expect(countsTowardRestartLimit('exit')).toBe(true);
    expect(countsTowardRestartLimit('timeout')).toBe(false);
  });

  it('the tray menu shows what waits, opens the oldest, and offers pause only once it is known', () => {
    const waiting = [{ id: 'a', suiteId: 'blog0001' }, { id: 'b' }] as AttentionItem[];
    const actions = { open: vi.fn(), openItem: vi.fn(), setSchedulesPaused: vi.fn(), quit: vi.fn() };
    const labels = (menu: ReturnType<typeof trayMenu>) =>
      menu.map((entry) => (entry.type === 'separator' ? '-' : `${entry.label}${entry.enabled === false ? ' (off)' : ''}`));

    expect(labels(trayMenu({ waiting: [], schedulesPaused: null }, actions))).toEqual([
      'Open Halfdesk',
      '-',
      'Pause all schedules (off)',
      '-',
      'Quit Halfdesk',
    ]);

    const menu = trayMenu({ waiting, schedulesPaused: true }, actions);
    expect(labels(menu)).toEqual(['Open Halfdesk', '2 waiting for you', '-', 'Resume schedules', '-', 'Quit Halfdesk']);
    (menu[1]!.click as () => void)();
    (menu[3]!.click as () => void)();
    expect(actions.openItem).toHaveBeenCalledWith(waiting[0]);
    expect(actions.setSchedulesPaused).toHaveBeenCalledWith(false);
  });
});
