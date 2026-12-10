import { cn, Notice, Skeleton } from '@halfdesk/ui';
import { ConnectCard } from './connect-card';
import { useServices } from './use-services';

/**
 * M11: the connect card the chat's agent shows (`services_connect`), live: it follows the service, so once it's
 * connected anywhere the card says so. Keys go in its secure field, never through the chat.
 */
export function ChatConnectCard({ suiteId, service, className }: { suiteId: string; service: string; className?: string }) {
  const { services, error, put } = useServices(suiteId);
  const found = services?.find((item) => item.id === service) ?? null;
  if (error && !services) return <Notice tone="failed" className={className}>Couldn’t load the service: {error}</Notice>;
  if (!services) return <Skeleton className={cn('h-28 w-full', className)} />;
  if (!found) return <Notice className={className}>This suite has no service “{service}” any more.</Notice>;
  return (
    <div className={cn('min-w-0', className)}>
      <ConnectCard suiteId={suiteId} service={found} primary={false} onSaved={put} />
    </div>
  );
}
