/**
 * Copyright (c) Microsoft Corporation.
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
// Modified by Halfdesk (2026): a tab that a page opens joins its client by the opener or by the tab group, and a
// background client's new tab gives the focus back.


import { OwnedTab, detachDebuggersOfPreviousServiceWorker } from './ownedTab';

import type { ChromeListeners } from './chromeListeners';
import type { ClientSession } from './clientSession';

// How soon after a page opens a tab Chrome makes it active, for giving the focus back.
const OPENED_MS = 3000;

export class TabRegistry {
  readonly ready = detachDebuggersOfPreviousServiceWorker();
  private _tabs = new Map<number, OwnedTab>();
  private _reservedTabIds = new Set<number>();
  // The active tab of each window and the one before it, to give the focus back (see _onTabCreated).
  private _activeTabs = new Map<number, { current: number, previous?: number }>();
  // Tabs a page just opened for a background client: Chrome can make one active after onCreated.
  private _openedByPage = new Map<number, { session: ClientSession, at: number }>();

  onTabClaimed?: (tab: chrome.tabs.Tab, session: ClientSession) => void;
  // The client whose tab group this is. Set by the TabGroupManager.
  sessionOfGroup?: (groupId: number) => ClientSession | undefined;

  constructor(listeners: ChromeListeners) {
    listeners.add(chrome.tabs.onCreated, tab => this._onTabCreated(tab));
    listeners.add(chrome.tabs.onRemoved, tabId => this._onTabRemoved(tabId));
    listeners.add(chrome.tabs.onActivated, ({ tabId, windowId }) => {
      const previous = this._activeTabs.get(windowId)?.current;
      this._activeTabs.set(windowId, { current: tabId, previous });
      const opened = this._openedByPage.get(tabId);
      this._openedByPage.delete(tabId);
      if (opened && Date.now() - opened.at < OPENED_MS)
        this._giveFocusBack(previous, opened.session);
    });
    listeners.onEnabled(() => void this._readActiveTabs());
    listeners.add(chrome.tabs.onUpdated, (tabId, changeInfo, tab) => {
      if (changeInfo.url !== undefined)
        this._tabs.get(tabId)?.didNavigate(tab);
    });
    listeners.add(chrome.debugger.onEvent, (source, method, params) => {
      this._tabs.get(source.tabId!)?.didReceiveDebuggerEvent(source, method, params);
    });
    listeners.add(chrome.debugger.onDetach, (source, reason) => {
      this._tabs.get(source.tabId!)?.didDetachDebugger(reason);
    });
  }

  // A reserved tab has no owner, and no client can claim it.
  async reserve(tabId: number): Promise<void> {
    this._reservedTabIds.add(tabId);
    await this.release(tabId);
  }

  unreserve(tabId: number): void {
    this._reservedTabIds.delete(tabId);
  }

  isReserved(tabId: number): boolean {
    return this._reservedTabIds.has(tabId);
  }

  isFree(tabId: number): boolean {
    return !this._tabs.has(tabId) && !this._reservedTabIds.has(tabId);
  }

  ownedTab(tabId: number): OwnedTab | undefined {
    return this._tabs.get(tabId);
  }

  ownerOf(tabId: number): ClientSession | undefined {
    return this._tabs.get(tabId)?.session;
  }

  tabIdsOf(session: ClientSession): number[] {
    return [...this._tabs.values()].filter(tab => tab.session === session).map(tab => tab.tabId);
  }

  claim(tab: chrome.tabs.Tab, session: ClientSession, options: { announce: boolean } = { announce: true }): void {
    const tabId = tab.id!;
    const owner = this.ownerOf(tabId);
    if (owner === session)
      return;
    if (owner)
      throw new Error('This tab is already connected to another client');
    if (this._reservedTabIds.has(tabId))
      throw new Error('This tab is a connect page');
    const ownedTab = new OwnedTab(tab, session, options.announce);
    this._tabs.set(tabId, ownedTab);
    ownedTab.announce(tab);
    this.onTabClaimed?.(tab, session);
  }

  async release(tabId: number): Promise<void> {
    const tab = this._tabs.get(tabId);
    if (!tab)
      return;
    this._tabs.delete(tabId);
    tab.session.tabDetached(tabId);
    await tab.dispose();
  }

  async transfer(tab: chrome.tabs.Tab, to: ClientSession): Promise<void> {
    await this.release(tab.id!);
    this.claim(tab, to);
  }

  async releaseAll(session: ClientSession): Promise<void> {
    await Promise.all(this.tabIdsOf(session).map(tabId => this.release(tabId)));
  }

  // A tab that a page opens (a target=_blank link, window.open) belongs to the client of that page. Chrome gives
  // the opener, or puts the new tab into the opener's tab group, or both. claim() then keeps it in the client's group.
  private _onTabCreated(tab: chrome.tabs.Tab): void {
    // Never the connect page, which Chrome can open inside a client's group, with the token in its address.
    if ((tab.pendingUrl ?? tab.url ?? '').startsWith(chrome.runtime.getURL('')))
      return;
    const session = (tab.openerTabId === undefined ? undefined : this.ownerOf(tab.openerTabId))
      ?? this.sessionOfGroup?.(tab.groupId);
    if (!session)
      return;
    this.claim(tab, session);
    // A background client works out of sight, but Chrome makes a page's new tab active, in front of the user. Give
    // the focus back to the tab that had it, unless that was one of the client's own tabs: then the user was looking
    // at its page (and may have clicked the link). Not by openerTabId: checked live, Chrome can name the user's tab
    // that the connect page was opened from. Chrome sends onActivated for the new tab before or after this event.
    if (!session.options.background)
      return;
    if (tab.active) {
      const active = this._activeTabs.get(tab.windowId);
      this._giveFocusBack(active?.current === tab.id ? active?.previous : active?.current, session);
    } else {
      this._openedByPage.set(tab.id!, { session, at: Date.now() });
    }
  }

  private _giveFocusBack(before: number | undefined, session: ClientSession): void {
    if (before !== undefined && this.ownerOf(before) !== session)
      void chrome.tabs.update(before, { active: true }).catch(() => {});
  }

  // The listeners were off, so the active tabs that they knew can be old.
  private async _readActiveTabs(): Promise<void> {
    this._activeTabs.clear();
    const tabs = await chrome.tabs.query({ active: true });
    for (const tab of tabs) {
      // An onActivated that came during the query is newer.
      if (!this._activeTabs.has(tab.windowId))
        this._activeTabs.set(tab.windowId, { current: tab.id! });
    }
  }

  private _onTabRemoved(tabId: number): void {
    this._openedByPage.delete(tabId);
    this._reservedTabIds.delete(tabId);
    const tab = this._tabs.get(tabId);
    if (!tab)
      return;
    this._tabs.delete(tabId);
    tab.session.tabDetached(tabId);
    void tab.dispose();
  }
}
