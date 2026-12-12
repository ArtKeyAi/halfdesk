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
// Modified by Halfdesk (2026): the Halfdesk pairing status, and Halfdesk's words; a client shows its tab group's name (the
// suite's), and once paired the connection code stays folded away.

import React, { useState, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { Button, PageHeader, TabItem } from './tabItem';
import { AuthTokenSection } from './authToken';
import * as icons from './icons';

import type { PageMessage, SessionStatus } from '../types';

type Connection = {
  id: number;
  name: string;
  tabs: chrome.tabs.Tab[];
};

// Whether Halfdesk answers the extension's hello right now.
function usePairing(): boolean | undefined {
  const [paired, setPaired] = useState<boolean | undefined>();

  useEffect(() => {
    void chrome.runtime.sendMessage<PageMessage>({ type: 'getPairing' }).then(
        response => setPaired(response?.paired === true),
        () => setPaired(false));
  }, []);
  return paired;
}

const PairingStatus: React.FC<{ paired: boolean | undefined }> = ({ paired }) => {
  return (
    <div className='card'>
      <div className={`status-banner ${paired ? 'connected' : 'empty'}`}>
        {paired && icons.check()}
        <div>
          {paired === undefined && 'Looking for Halfdesk…'}
          {paired === true && 'Paired with Halfdesk.'}
          {paired === false && 'Halfdesk isn\'t running — it pairs by itself when Halfdesk is open.'}
        </div>
      </div>
    </div>
  );
};

const ManageApp: React.FC = () => {
  const [connections, setConnections] = useState<Connection[]>([]);
  const paired = usePairing();
  const [showCode, setShowCode] = useState(false);

  const loadStatus = async () => {
    const response = await chrome.runtime.sendMessage<PageMessage>({ type: 'getStatus' });
    const sessions = response.sessions as SessionStatus[];
    const loaded = await Promise.all(sessions.map(async ({ id, clientName, title, tabIds }) => {
      const tabs = await Promise.all(tabIds.map(tabId => chrome.tabs.get(tabId).catch(() => undefined)));
      return { id, name: title || clientName, tabs: tabs.filter(tab => !!tab) };
    }));
    setConnections(loaded);
  };

  useEffect(() => {
    void loadStatus();
    // Each change of a client or of its tabs is also a change of a tab.
    const reload = () => void loadStatus();
    const events = [chrome.tabs.onCreated, chrome.tabs.onUpdated, chrome.tabs.onRemoved];
    for (const event of events)
      event.addListener(reload);
    return () => {
      for (const event of events)
        event.removeListener(reload);
    };
  }, []);

  const openTab = async (tab: chrome.tabs.Tab) => {
    await chrome.tabs.update(tab.id!, { active: true });
    await chrome.windows.update(tab.windowId, { focused: true });
  };

  const disconnect = async (sessionId: number) => {
    await chrome.runtime.sendMessage<PageMessage>({ type: 'disconnect', sessionId });
    await loadStatus();
  };

  return (
    <div className='page'>
      <PageHeader />
      <PairingStatus paired={paired} />
      <h2 className='section-title'>Connected suites</h2>
      {connections.map(connection => (
        <div className='card connection' key={connection.id}>
          <div className='card-header'>
            <div>
              <h2 className='card-title'>{connection.name}</h2>
              <div className='muted'>{connection.tabs.length === 1 ? '1 tab' : `${connection.tabs.length} tabs`}</div>
            </div>
            <Button variant='default' onClick={() => disconnect(connection.id)}>Disconnect</Button>
          </div>
          {connection.tabs.length > 0 && (
            <div className='list'>
              {connection.tabs.map(tab => <TabItem key={tab.id} tab={tab} onClick={() => openTab(tab)} />)}
            </div>
          )}
        </div>
      ))}
      {!connections.length && (
        <div className='card'>
          <div className='status-banner empty'>
            Nothing is connected. Halfdesk connects by itself when a suite needs your browser.
          </div>
        </div>
      )}
      {paired === false || showCode ? (
        <AuthTokenSection />
      ) : (
        <button type='button' className='link-button' onClick={() => setShowCode(true)}>Use a connection code instead</button>
      )}
    </div>
  );
};

// Initialize the React app
const container = document.getElementById('root');
if (container) {
  const root = createRoot(container);
  root.render(<ManageApp />);
}
