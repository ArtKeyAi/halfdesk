/**
 * Copyright 2026 ArtKey AI.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 * http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

// Pairing with the Halfdesk app through its native messaging host. The host answers a hello with the pairing secret,
// which Halfdesk also gives Playwright MCP as its token, so the connect page can trust a connection without a code.
// The secret lives in chrome.storage.session (memory only, gone when the browser closes) and is never logged.

export const HOST = 'io.halfdesk.browser';
const SECRET_KEY = 'pairingSecret';
const RETRY_ALARM = 'halfdesk-hello';
const RETRY_KEY = 'helloRetryMinutes';

let pendingHello: Promise<boolean> | undefined;

// One hello at a time: the install, the startup, the alarm and a connect page can ask together.
function hello(): Promise<boolean> {
  pendingHello ??= sayHello().finally(() => pendingHello = undefined);
  return pendingHello;
}

// Which browser this is, by its brand: Brave reads Chrome's native messaging place on Windows and macOS, so the place
// alone can't tell Halfdesk. Undefined for a plain Chromium (the host then names the place's browser).
export function browserKind(brands: readonly string[], brave: boolean): string | undefined {
  if (brands.includes('Microsoft Edge'))
    return 'msedge';
  if (brave || brands.includes('Brave'))
    return 'brave';
  if (brands.includes('Google Chrome'))
    return 'chrome';
  return undefined;
}

function thisBrowser(): string | undefined {
  const agent = navigator as Navigator & { userAgentData?: { brands?: { brand: string }[] }, brave?: unknown };
  return browserKind(agent.userAgentData?.brands?.map(item => item.brand) ?? [], agent.brave !== undefined);
}

async function sayHello(): Promise<boolean> {
  // { ok: true, secret, app } or { ok: false, error }, from outside the extension.
  let answer: { ok?: unknown, secret?: unknown } | undefined;
  try {
    answer = await chrome.runtime.sendNativeMessage(HOST, { type: 'hello', version: chrome.runtime.getManifest().version, browser: thisBrowser() });
  } catch {
    // The host isn't registered (Halfdesk isn't installed), a policy blocks it, or it failed: not paired for now.
    return false;
  }
  if (answer?.ok !== true || typeof answer.secret !== 'string' || !answer.secret)
    return false;
  await chrome.storage.session.set({ [SECRET_KEY]: answer.secret });
  return true;
}

async function heldSecret(): Promise<string | undefined> {
  const { [SECRET_KEY]: secret } = await chrome.storage.session.get(SECRET_KEY);
  return typeof secret === 'string' ? secret : undefined;
}

// Says hello, and keeps trying until one works (Halfdesk can be closed when the browser starts): after 1 minute, then
// 2, 4, 8 and 16, then every 30. Each try starts Halfdesk's host, the app's own program, so a closed Halfdesk is asked
// rarely; a connect page from Halfdesk says hello at once anyway.
export async function pair(): Promise<boolean> {
  const paired = await hello();
  if (paired) {
    await chrome.alarms.clear(RETRY_ALARM);
    await chrome.storage.session.remove(RETRY_KEY);
  } else if (!await chrome.alarms.get(RETRY_ALARM)) {
    const { [RETRY_KEY]: last } = await chrome.storage.session.get(RETRY_KEY);
    const minutes = typeof last === 'number' ? last : 1;
    await chrome.alarms.create(RETRY_ALARM, { delayInMinutes: minutes });
    await chrome.storage.session.set({ [RETRY_KEY]: Math.min(minutes * 2, 30) });
  }
  return paired;
}

// The listeners must be added when the service worker starts, so that their events can start it.
export function listenForPairing(): void {
  chrome.runtime.onInstalled.addListener(details => {
    if (details.reason === 'install')
      void closeStaleConnectPages();
    void pair();
  });
  chrome.runtime.onStartup.addListener(() => void pair());
  chrome.alarms.onAlarm.addListener(alarm => {
    if (alarm.name === RETRY_ALARM)
      void pair();
  });
  // Turning the extension off and on again clears the session storage and fires neither event above.
  void heldSecret().then(secret => {
    if (!secret)
      void pair();
  });
}

// A connect page Halfdesk opened before the extension was installed is an error page whose address still holds the
// token it was given (the app makes a new secret after such a failure). At install time no connection of ours is
// waiting, so every such tab is stale: close it.
async function closeStaleConnectPages(): Promise<void> {
  const tabs = await chrome.tabs.query({ url: chrome.runtime.getURL('connect.html') + '*' }).catch(() => []);
  await Promise.all(tabs.map(tab => tab.id === undefined ? undefined : chrome.tabs.remove(tab.id).catch(() => {})));
}

// True when the token is the pairing secret. A token that doesn't match gets one more hello: Halfdesk can have
// started after the last one.
export async function isPairingSecret(token: string): Promise<boolean> {
  if (token && token === await heldSecret())
    return true;
  if (!await pair())
    return false;
  return token === await heldSecret();
}
