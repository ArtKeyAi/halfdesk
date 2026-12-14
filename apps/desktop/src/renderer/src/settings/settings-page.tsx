import type { AppSettings, AppTheme } from '@halfdesk/types';
import { Power } from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
  AlertDialogTrigger,
  Button,
  Notice,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Skeleton,
  Switch,
  useInstant,
} from '@halfdesk/ui';
import { platform, trayName } from '@/lib/api';
import { call, errorMessage } from '@/lib/data';
import { DataScope } from '@/lib/data-scope';
import { AboutSection } from './about-section';
import { AskSection } from './ask-section';
import { HelpSection } from './help-section';
import { UpdatesSection } from './updates-section';
import { OtherAgentsSection } from './agents-section';
import { BrowserSection } from './browser-section';
import { ModelsSettings } from './models-section';

const quitKeys = platform === 'darwin' ? '⌘Q' : 'Ctrl+Q';
const signIn = platform === 'win32' ? 'sign in to Windows' : platform === 'darwin' ? 'log in to your Mac' : 'log in';

const themes: Array<{ value: AppTheme; label: string }> = [
  { value: 'system', label: 'System' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
];

/**
 * The app's settings: how much Halfdesk asks (M9) and which models do which work (M6b), from the orchestrator, then the
 * app's own settings (M6), kept by main rather than the orchestrator, so they answer while it's down: the theme, Start
 * at login (on until the user turns it off, 2026-12-04), how Halfdesk keeps running in the tray (in the background on a
 * desktop with no tray, plain GNOME), Help (the Welcome page and the shortcuts) and About. The chat changes the theme and Start at login with
 * `settings_set`, which the orchestrator asks main for (`app.settingsRequest`).
 */
export function SettingsPage() {
  return (
    <DataScope>
      <Settings />
    </DataScope>
  );
}

function Settings() {
  const loginId = useId();
  const themeId = useId();
  const themeMenu = useInstant();
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState<keyof AppSettings | null>(null);
  const [error, setError] = useState<{ setting: keyof AppSettings; message: string } | null>(null);
  const [quitError, setQuitError] = useState<string | null>(null);

  const load = () => {
    setLoadError(null);
    call('app.settings', {}).then(setSettings, (cause: unknown) => setLoadError(errorMessage(cause)));
  };
  useEffect(load, []);

  const change = async <K extends keyof AppSettings>(setting: K, value: AppSettings[K]) => {
    setSaving(setting);
    setError(null);
    // The control moves at once; a refusal puts it back. Main applies a theme to every window as it saves it.
    const before = settings;
    setSettings((current) => (current ? { ...current, [setting]: value } : current));
    try {
      setSettings(await call('app.setSettings', { [setting]: value } as Partial<AppSettings>));
    } catch (cause) {
      setSettings(before);
      setError({ setting, message: errorMessage(cause) });
    } finally {
      setSaving(null);
    }
  };

  // Until the settings answer, the usual case: a tray.
  const tray = settings?.tray ?? true;

  const quit = () => {
    setQuitError(null);
    call('app.quit', {}).catch((cause: unknown) => setQuitError(errorMessage(cause)));
  };

  return (
    <div className="px-6 pt-5 pb-16">
      <div className="flex max-w-[640px] flex-col gap-10">
        <AskSection />
        <ModelsSettings />
        <section aria-labelledby={`${themeId}-appearance`}>
          <h2 id={`${themeId}-appearance`} className="text-title-sm text-fg">
            Appearance
          </h2>
          <p className="mt-0.5 text-body text-fg-secondary">How Halfdesk looks, in every window and dashboard.</p>

          <div className="mt-5 flex items-start justify-between gap-6 border-t border-border pt-4">
            <div className="min-w-0">
              <label htmlFor={themeId} className="text-body font-medium text-fg">
                Theme
              </label>
              <p id={`${themeId}-hint`} className="mt-0.5 text-caption text-fg-secondary">
                System follows your computer’s light or dark setting.
              </p>
            </div>
            {settings ? (
              <Select value={settings.theme} onValueChange={(next) => next !== settings.theme && void change('theme', next as AppTheme)}>
                <SelectTrigger id={themeId} aria-describedby={`${themeId}-hint`} className="w-36 shrink-0" {...themeMenu.trigger}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent instant={themeMenu.instant} {...themeMenu.content}>
                  {themes.map((theme) => (
                    <SelectItem key={theme.value} value={theme.value}>
                      {theme.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : (
              <Skeleton className="h-8 w-36 shrink-0" />
            )}
          </div>
          {loadError && (
            <Notice tone="failed" className="mt-3" action={<Button size="sm" onClick={load}>Try again</Button>}>
              Couldn’t read the settings: {loadError}
            </Notice>
          )}
          {error?.setting === 'theme' && (
            <Notice tone="failed" className="mt-3">
              Couldn’t change the theme: {error.message}
            </Notice>
          )}
        </section>

        <section aria-labelledby={`${loginId}-background`}>
          <h2 id={`${loginId}-background`} className="text-title-sm text-fg">
            In the background
          </h2>
          <p className="mt-0.5 text-body text-fg-secondary">
            {tray
              ? `Halfdesk keeps running in the ${trayName} when you close the window. Quit from the ${trayName} menu or with ${quitKeys}.`
              : `Halfdesk keeps running in the background when you close the window, so your schedules still fire. Your desktop shows no tray icons: open it again from the app menu, and quit here or with ${quitKeys}.`}
          </p>

          <div className="mt-5 flex items-start justify-between gap-6 border-t border-border pt-4">
            <div className="min-w-0">
              <label htmlFor={loginId} className="text-body font-medium text-fg">
                Start at login
              </label>
              <p id={`${loginId}-hint`} className="mt-0.5 text-caption text-fg-secondary">
                {tray ? `Opens Halfdesk in the ${trayName}, without a window,` : 'Opens Halfdesk'} when you {signIn}, so your schedules fire without opening it first.
              </p>
            </div>
            {settings ? (
              <Switch
                id={loginId}
                aria-describedby={`${loginId}-hint`}
                className="mt-1"
                checked={settings.startAtLogin}
                disabled={saving === 'startAtLogin'}
                onCheckedChange={(next) => void change('startAtLogin', next)}
              />
            ) : (
              <Skeleton className="mt-1 h-4 w-7" />
            )}
          </div>
          {error?.setting === 'startAtLogin' && (
            <Notice tone="failed" className="mt-3">
              Couldn’t change Start at login: {error.message}
            </Notice>
          )}

          <div className="mt-4 flex items-start justify-between gap-6 border-t border-border pt-4">
            <div className="min-w-0">
              <p className="text-body font-medium text-fg">Quit Halfdesk</p>
              <p className="mt-0.5 text-caption text-fg-secondary">Stops the background service. Schedules don’t fire until you open Halfdesk again.</p>
            </div>
            <AlertDialog>
              <AlertDialogTrigger asChild>
                <Button className="shrink-0">
                  <Power strokeWidth={1.75} aria-hidden />
                  Quit
                </Button>
              </AlertDialogTrigger>
              <AlertDialogContent>
                <AlertDialogTitle>Quit Halfdesk?</AlertDialogTitle>
                <AlertDialogDescription>
                  Runs that are going stop, and schedules don’t fire until you open Halfdesk again.{tray ? ` Closing the window instead keeps it running in the ${trayName}.` : ' Closing the window instead keeps it running in the background.'}
                </AlertDialogDescription>
                <div className="mt-6 flex justify-end gap-2">
                  <AlertDialogCancel asChild>
                    <Button variant="ghost">Keep running</Button>
                  </AlertDialogCancel>
                  <AlertDialogAction asChild>
                    <Button onClick={quit}>Quit</Button>
                  </AlertDialogAction>
                </div>
              </AlertDialogContent>
            </AlertDialog>
          </div>
          {quitError && (
            <Notice tone="failed" className="mt-3">
              Couldn’t quit: {quitError}
            </Notice>
          )}
        </section>

        <OtherAgentsSection />
        <BrowserSection />
        <UpdatesSection />
        <HelpSection />

        <AboutSection />
      </div>
    </div>
  );
}
