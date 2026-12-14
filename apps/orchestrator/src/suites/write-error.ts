/**
 * A system error from writing a suite's folder, in plain words (`EACCES: permission denied, open '…/preferences.md'` is
 * "Halfdesk couldn’t write to this suite’s folder…"), or null for an error already in words. The edit jobs keep the
 * system's own text beside it (`EditJob.errorDetail`), for Details.
 */
export function plainWriteError(error: string): string | null {
  const code = /\b(EACCES|EPERM|EROFS|EBUSY|ENOSPC)\b/.exec(error)?.[1];
  if (!code) return null;
  const words = 'Halfdesk couldn’t write to this suite’s folder';
  if (code === 'ENOSPC') return `${words}: the disk is full. Free some space.`;
  if (code === 'EBUSY') return `${words}: another program has one of its files open. Close it.`;
  // On Windows a file another program holds open (an antivirus scan, a synced folder) is refused as EPERM too.
  return `${words}. Check its permissions${code === 'EPERM' ? ', or close any program that has its files open' : ''}.`;
}
