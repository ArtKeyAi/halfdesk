import type { ImportId, ImportInfo, ImportStatus } from '@halfdesk/types';
import { useEffect, useState } from 'react';
import { call, errorMessage, listen } from '@/lib/data';

/** `needsAgent` sits before `reading`, which goes on from it. */
const order: ImportStatus[] = ['fetching', 'needsAgent', 'reading', 'choosing', 'importing', 'building', 'ready', 'upToDate', 'failed', 'accepted', 'discarded'];

/** True when `a` is at least as far along as `b`: a late answer to `imports.get` must not undo a newer event. */
function notOlder(a: ImportInfo, b: ImportInfo): boolean {
  if (a.progress.length !== b.progress.length) return a.progress.length > b.progress.length;
  return order.indexOf(a.status) >= order.indexOf(b.status);
}

/** Every import the orchestrator still knows, kept current by `imports.changed`. Null until the first answer. */
export function useImports(): ImportInfo[] | null {
  const [imports, setImports] = useState<ImportInfo[] | null>(null);

  useEffect(() => {
    let live = true;
    const stop = listen((event) => {
      if (event.name !== 'imports.changed') return;
      const next = event.payload;
      setImports((current) => {
        const list = current ?? [];
        return list.some((item) => item.id === next.id) ? list.map((item) => (item.id === next.id ? next : item)) : [next, ...list];
      });
    });
    call('imports.list', {}).then(
      (list) => {
        if (!live) return;
        setImports((current) =>
          list.map((item) => {
            const seen = current?.find((c) => c.id === item.id);
            return seen && notOlder(seen, item) ? seen : item;
          }),
        );
      },
      () => live && setImports((current) => current ?? []),
    );
    return () => {
      live = false;
      stop();
    };
  }, []);

  return imports;
}

/** One import, followed live. `initial` shows at once (an import just started), then events keep it current. */
export function useImport(importId: ImportId, initial: ImportInfo | null = null) {
  const [info, setInfo] = useState<ImportInfo | null>(initial?.id === importId ? initial : null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let live = true;
    setError(null);
    const stop = listen((event) => {
      if (event.name === 'imports.changed' && event.payload.id === importId) setInfo(event.payload);
    });
    call('imports.get', { importId }).then(
      (next) => live && setInfo((current) => (current?.id === next.id && notOlder(current, next) ? current : next)),
      (cause: unknown) => live && setError(errorMessage(cause)),
    );
    return () => {
      live = false;
      stop();
    };
  }, [importId, attempt]);

  return { info, error, retry: () => setAttempt((n) => n + 1) };
}
