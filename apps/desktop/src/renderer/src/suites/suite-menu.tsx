import { AppWindow, Ellipsis, FileArchive, MonitorUp, Settings2, Trash2 } from 'lucide-react';
import { useRef, type Ref } from 'react';
import type { SuiteId } from '@halfdesk/types';
import { Button, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger, type useInstant } from '@halfdesk/ui';
import { useMarketMenu } from '@/market/actions';

export type SuiteAction = 'window' | 'shortcut' | 'export' | 'settings' | 'remove';

/**
 * A row's menu in the AI Suites list: its … button, shown while the row is hovered or focused, or a right-click on the
 * row. The list keeps one open at a time. The same actions are in the suite's settings and a dashboard's More menu.
 */
export function SuiteMenu({
  suiteId,
  name,
  open,
  instant,
  windowLabel,
  triggerRef,
  onOpenChange,
  onAction,
}: {
  suiteId: SuiteId;
  name: string;
  open: boolean;
  instant: ReturnType<typeof useInstant>;
  windowLabel: string;
  triggerRef: Ref<HTMLButtonElement>;
  onOpenChange: (open: boolean) => void;
  onAction: (action: SuiteAction) => void;
}) {
  // Remove opens its confirm at once: focus goes to the dialog, not back to the … button behind it.
  const toDialog = useRef(false);
  const item = (action: SuiteAction) => () => {
    toDialog.current = action === 'remove';
    onAction(action);
  };
  // M8: "Update available" and "Send for review…", when they apply.
  const market = useMarketMenu({ id: suiteId, name });
  return (
    <>
    <DropdownMenu open={open} onOpenChange={onOpenChange}>
      <DropdownMenuTrigger asChild>
        <Button
          ref={triggerRef}
          variant="ghost"
          size="sm"
          aria-label={`More for ${name}`}
          className="absolute top-1/2 right-3 w-7 -translate-y-1/2 px-0 opacity-0 transition-opacity duration-120 ease-out group-hover:opacity-100 group-has-[:focus-visible]:opacity-100 data-[state=open]:bg-bg-emphasis data-[state=open]:text-fg data-[state=open]:opacity-100 motion-reduce:transition-none"
          {...instant.trigger}
        >
          <Ellipsis strokeWidth={1.75} aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        instant={instant.instant}
        align="end"
        {...instant.content}
        onCloseAutoFocus={(event) => {
          if (toDialog.current) event.preventDefault();
          toDialog.current = false;
        }}
      >
        <DropdownMenuItem onSelect={item('window')}>
          <AppWindow strokeWidth={1.75} aria-hidden />
          {windowLabel}
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={item('shortcut')}>
          <MonitorUp strokeWidth={1.75} aria-hidden />
          Create desktop shortcut
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={item('export')}>
          <FileArchive strokeWidth={1.75} aria-hidden />
          Export suite
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={item('settings')}>
          <Settings2 strokeWidth={1.75} aria-hidden />
          Settings
        </DropdownMenuItem>
        {market.items}
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={item('remove')}>
          <Trash2 strokeWidth={1.75} aria-hidden />
          Remove from Halfdesk
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
    {market.layers}
    </>
  );
}
