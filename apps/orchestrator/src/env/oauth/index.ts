import { randomBytes } from 'node:crypto';
import type { McpServer } from '@halfdesk/types';
import {
  auth,
  discoverAuthorizationServerMetadata,
  discoverOAuthServerInfo,
  extractWWWAuthenticateParams,
  refreshAuthorization,
  type OAuthClientProvider,
  type OAuthDiscoveryState,
} from '@modelcontextprotocol/sdk/client/auth.js';
import { OAuthError, ServerError, TemporarilyUnavailableError, TooManyRequestsError } from '@modelcontextprotocol/sdk/server/auth/errors.js';
import type { OAuthClientInformationMixed, OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js';
import type { FetchLike } from '@modelcontextprotocol/sdk/shared/transport.js';
import { LATEST_PROTOCOL_VERSION } from '@modelcontextprotocol/sdk/types.js';
import { version } from '../../../package.json';
import type { HandlerGroup } from '../../handlers';
import { KeychainError, type Keychain } from '../../keychain';
import type { SettingsStore } from '../../settings';
import { openLoopback, type Loopback } from './loopback';
import { deleteSignIn, readSignIn, writeSignIn, type SignIn } from './store';

/**
 * Halfdesk's own sign-in to remote MCP servers, following the MCP authorization spec on the SDK's client auth:
 * protected-resource metadata, authorization-server metadata, dynamic client registration, PKCE (S256), the system
 * browser and a loopback redirect on 127.0.0.1. Tokens live only in the keychain (`./store`).
 */

export const NO_SIGN_IN = "This server doesn't support sign-in from Halfdesk. Add its token as a key instead.";
const SIGN_IN_TIMEOUT_MS = 5 * 60_000;
/** A token that expires within this window is refreshed before it's handed to an agent. */
const REFRESH_WITHIN_MS = 2 * 60_000;
const REQUEST_TIMEOUT_MS = 15_000;

export interface McpAuthDeps {
  keychain: Keychain;
  /** Where the stored servers are read from. Nothing here writes settings. */
  settings: Pick<SettingsStore, 'get'>;
  /** A sign-in state changed (signed in, signed out, or a sign-in ended without one): send `mcp.changed`. */
  changed: () => void | Promise<void>;
  /** Open this sign-in page in the system browser: send `mcp.openUrl`. */
  openUrl: (url: string) => void;
  now?: () => number;
  fetch?: FetchLike;
  /** How long a sign-in waits for the browser (default 5 minutes). */
  timeoutMs?: number;
}

export interface McpAuth {
  handlers: HandlerGroup<'mcp.signIn' | 'mcp.signInCancel' | 'mcp.signOut'>;
  /**
   * `Bearer <access token>` for an `oauth` server that's signed in, refreshed first when it expires within 2 minutes.
   * Null when the server isn't `oauth`, isn't signed in, or the refresh failed (a rejected refresh signs it out).
   */
  authHeader(serverId: string): Promise<string | null>;
  signedIn(serverId: string): Promise<boolean>;
  /**
   * M11: the server refused its token (HTTP 401). It's refreshed once when it can be; otherwise it's signed out, so the
   * requirement reads "Not signed in" and a run waits for the user to sign in again. True when a fresh token is ready.
   */
  rejected(serverId: string): Promise<boolean>;
  /** True when an unauthenticated MCP `initialize` gets a 401 that points at OAuth metadata (`resource_metadata`). */
  detectSignIn(url: string): Promise<boolean>;
}

/** One sign-in's working state, in memory until the code exchange succeeds. */
interface Session {
  discovery?: OAuthDiscoveryState;
  client?: OAuthClientInformationMixed;
  tokens?: OAuthTokens;
  verifier?: string;
  code?: string;
  url?: string;
}

function errorMessage(error: unknown): string {
  if (error instanceof OAuthError) return error.message ? `${error.errorCode}: ${error.message}` : error.errorCode;
  return error instanceof Error ? error.message : String(error);
}

/** How a value appears in a form-encoded body (`~` becomes `%7E` there, unlike `encodeURIComponent`). */
const formEncoded = (value: string) => new URLSearchParams({ v: value }).toString().slice(2);

/** Replaces every secret (raw or URL-encoded) in a message, so tokens never reach an error, a page or a log. */
export function scrub(message: string, secrets: (string | undefined)[]): string {
  let text = message;
  for (const secret of secrets) {
    if (!secret || secret.length < 6) continue;
    for (const form of [secret, encodeURIComponent(secret), formEncoded(secret)]) text = text.replaceAll(form, '***');
  }
  return text;
}

export function createMcpAuth(deps: McpAuthDeps): McpAuth {
  const { keychain } = deps;
  const now = deps.now ?? Date.now;
  const baseFetch: FetchLike = deps.fetch ?? fetch;
  // No request to an MCP or authorization server may hang a sign-in or a session start.
  const fetchFn: FetchLike = (url, init) => baseFetch(url, { ...init, signal: init?.signal ?? AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  const timeoutMs = deps.timeoutMs ?? SIGN_IN_TIMEOUT_MS;
  const flows = new Map<string, { cancel(): void }>();
  const queues = new Map<string, Promise<unknown>>();

  const notify = () => void Promise.resolve().then(deps.changed).catch(() => {});
  const expiry = (tokens: OAuthTokens) => (tokens.expires_in === undefined ? null : now() + tokens.expires_in * 1000);

  /** Runs keychain work for one server in order, so a refresh never races another refresh, a sign-in or a sign-out. */
  function serial<T>(serverId: string, task: () => Promise<T>): Promise<T> {
    const run = (queues.get(serverId) ?? Promise.resolve()).then(task);
    const tail = run.catch(() => {});
    queues.set(serverId, tail);
    void tail.then(() => queues.get(serverId) === tail && queues.delete(serverId));
    return run;
  }

  function oauthServer(serverId: string): { server: McpServer; url: string } | undefined {
    const server = deps.settings.get().mcpServers.find((candidate) => candidate.id === serverId);
    if (!server || server.auth !== 'oauth' || server.transport.type !== 'http') return undefined;
    return { server, url: server.transport.url };
  }

  /** The `resource_metadata` URL from an unauthenticated `initialize`'s 401, if it answers that way. */
  async function probe(url: string): Promise<URL | undefined> {
    const response = await fetchFn(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: LATEST_PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: 'halfdesk', version } },
      }),
    });
    await response.body?.cancel().catch(() => {});
    return response.status === 401 ? extractWWWAuthenticateParams(response).resourceMetadataUrl : undefined;
  }

  /** Discovery, refused (the cut line) unless the server has both kinds of metadata and dynamic registration. */
  async function discover(url: string): Promise<OAuthDiscoveryState> {
    const resourceMetadataUrl = await probe(url);
    const info = await discoverOAuthServerInfo(url, { resourceMetadataUrl, fetchFn });
    if (!info.resourceMetadata || !info.authorizationServerMetadata?.registration_endpoint) throw new Error(NO_SIGN_IN);
    return { ...info, resourceMetadataUrl: resourceMetadataUrl?.href };
  }

  function startError(error: unknown, url: string, name: string, secrets: (string | undefined)[]): Error {
    const message = errorMessage(error);
    if (error instanceof KeychainError) return error;
    if (message === NO_SIGN_IN || message.startsWith('Incompatible auth server')) return new Error(NO_SIGN_IN);
    // A registration the server refuses (a known OAuth error) is the same cut line.
    if (error instanceof OAuthError && !(error instanceof ServerError)) return new Error(NO_SIGN_IN);
    if (error instanceof TypeError) return new Error(`Couldn't reach ${new URL(url).host}. Check the address and your connection, then try again.`);
    return new Error(`Sign-in to ${name} couldn't start: ${scrub(message, secrets)}`);
  }

  async function signIn(id: string): Promise<{ url: string }> {
    const target = oauthServer(id);
    if (!target) throw new Error(`No MCP server with the id ${id} uses sign-in.`);
    const { server, url } = target;
    const name = server.title ?? server.name;
    flows.get(id)?.cancel();

    const session: Session = {};
    const secrets = () => [session.client?.client_secret, session.verifier, session.code, session.tokens?.access_token, session.tokens?.refresh_token];
    const state = randomBytes(16).toString('base64url');
    let loopback: Loopback | undefined;
    let redirectUrl = '';

    // The flow is cancellable, and timed, from the start: discovery or registration can hang too.
    let done = false;
    const flow = { cancel: () => finish(true) };
    const timer = setTimeout(flow.cancel, timeoutMs);
    timer.unref();
    flows.set(id, flow);
    function finish(closeListener: boolean, quiet = false) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      // After a callback the listener closes itself once the browser has its page.
      if (closeListener) loopback?.close();
      if (flows.get(id) === flow) flows.delete(id);
      if (!quiet) notify();
    }

    const provider: OAuthClientProvider = {
      get redirectUrl() {
        return redirectUrl;
      },
      get clientMetadata() {
        const methods = session.discovery?.authorizationServerMetadata?.token_endpoint_auth_methods_supported;
        return {
          client_name: 'Halfdesk',
          redirect_uris: [redirectUrl],
          grant_types: ['authorization_code', 'refresh_token'],
          response_types: ['code'],
          // A public client when the server allows it; otherwise the server's default, and its secret stays in the keychain.
          ...(methods?.includes('none') ? { token_endpoint_auth_method: 'none' } : {}),
        };
      },
      state: () => state,
      // Every sign-in registers afresh (the loopback port changes) and starts with no tokens, so `auth()` can't refresh.
      clientInformation: () => session.client,
      saveClientInformation: (client) => void (session.client = client),
      tokens: () => session.tokens,
      saveTokens: (tokens) => void (session.tokens = tokens),
      redirectToAuthorization: (authorizationUrl) => void (session.url = authorizationUrl.href),
      saveCodeVerifier: (verifier) => void (session.verifier = verifier),
      codeVerifier: () => session.verifier ?? '',
      discoveryState: () => session.discovery,
      saveDiscoveryState: (discovered) => void (session.discovery = discovered),
    };

    async function onCallback(query: URLSearchParams): Promise<string> {
      try {
        const code = query.get('code');
        if (!code) {
          const error = query.get('error');
          if (error === 'access_denied') return `Sign-in to ${name} was cancelled. You can close this tab.`;
          return `Sign-in to ${name} didn't finish (${query.get('error_description') ?? error ?? 'no code came back'}). Try again from Halfdesk.`;
        }
        session.code = code;
        await auth(provider, { serverUrl: url, authorizationCode: code, fetchFn });
        const { client, tokens } = session;
        if (!client || !tokens) throw new Error('The server sent no tokens.');
        if (done) return `The sign-in to ${name} was stopped. Start it again from Halfdesk.`;
        const stored: SignIn = { client, tokens, expiresAt: expiry(tokens), resource: session.discovery?.resourceMetadata?.resource };
        await serial(id, () => writeSignIn(keychain, id, stored));
        return `Signed in to ${name}. You can close this tab.`;
      } catch (error) {
        const message = scrub(errorMessage(error), secrets());
        console.error(`[orchestrator] Sign-in to ${name} didn't finish: ${message}`);
        return `Sign-in to ${name} didn't finish: ${message}`;
      } finally {
        finish(false);
      }
    }

    const stopped = () => new Error(`The sign-in to ${name} was stopped.`);
    try {
      // With no keyring to keep the sign-in in (Linux), say so before the browser opens, not after they signed in.
      await keychain.tryAgain?.();
      await readSignIn(keychain, id);
      session.discovery = await discover(url);
      if (done) throw stopped();
      loopback = await openLoopback(state, onCallback);
      redirectUrl = loopback.redirectUrl;
      if (done) throw stopped();
      const result = await auth(provider, { serverUrl: url, fetchFn });
      if (done) throw stopped();
      if (result !== 'REDIRECT' || !session.url) throw new Error('The server gave no sign-in page.');
    } catch (error) {
      // A cancel or timeout already told the app; a sign-in that fails to start says so through this error.
      const wasStopped = done;
      finish(true, true);
      loopback?.close();
      throw wasStopped ? stopped() : startError(error, url, name, secrets());
    }
    deps.openUrl(session.url);
    return { url: session.url };
  }


  async function forget(serverId: string): Promise<void> {
    await deleteSignIn(keychain, serverId);
    notify();
  }

  /** A fresh access token, or the current one while it's still valid when the authorization server can't be reached. */
  async function refresh(server: McpServer, signIn: SignIn): Promise<string | null> {
    const current = signIn.expiresAt !== null && signIn.expiresAt > now() ? signIn.tokens.access_token : null;
    const refreshToken = signIn.tokens.refresh_token;
    const issuer = signIn.tokens.issuer ?? signIn.client.issuer;
    if (!refreshToken || !issuer) {
      if (!current) await forget(server.id);
      return current;
    }
    try {
      const metadata = await discoverAuthorizationServerMetadata(issuer, { fetchFn });
      const tokens = await refreshAuthorization(issuer, { metadata, clientInformation: signIn.client, refreshToken, resource: signIn.resource, fetchFn });
      await writeSignIn(keychain, server.id, { ...signIn, tokens: { ...tokens, issuer }, expiresAt: expiry(tokens) });
      return tokens.access_token;
    } catch (error) {
      const transient = !(error instanceof OAuthError) || error instanceof ServerError || error instanceof TemporarilyUnavailableError || error instanceof TooManyRequestsError;
      const message = scrub(errorMessage(error), [refreshToken, signIn.tokens.access_token, signIn.client.client_secret]);
      console.error(`[orchestrator] Couldn't refresh the sign-in to ${server.title ?? server.name}${transient ? '' : ', so it was signed out'}: ${message}`);
      if (transient) return current;
      await forget(server.id);
      return null;
    }
  }

  async function authHeader(serverId: string): Promise<string | null> {
    const target = oauthServer(serverId);
    if (!target) return null;
    const signIn = await readSignIn(keychain, serverId);
    if (!signIn) return null;
    const stale = signIn.expiresAt !== null && signIn.expiresAt - now() <= REFRESH_WITHIN_MS;
    const token = stale ? await refresh(target.server, signIn) : signIn.tokens.access_token;
    return token ? `Bearer ${token}` : null;
  }

  return {
    handlers: {
      'mcp.signIn': ({ id }) => signIn(id),
      'mcp.signInCancel': ({ id }) => {
        flows.get(id)?.cancel();
        return {};
      },
      'mcp.signOut': async ({ id }) => {
        await serial(id, () => deleteSignIn(keychain, id));
        notify();
        return {};
      },
    },
    authHeader: (serverId) => serial(serverId, () => authHeader(serverId)),
    signedIn: async (serverId) => oauthServer(serverId) !== undefined && (await readSignIn(keychain, serverId)) !== null,
    rejected: (serverId) =>
      serial(serverId, async () => {
        const target = oauthServer(serverId);
        const signIn = target ? await readSignIn(keychain, serverId) : null;
        if (!target || !signIn) return false;
        const fresh = signIn.tokens.refresh_token ? await refresh(target.server, { ...signIn, expiresAt: 0 }) : null;
        if (fresh && fresh !== signIn.tokens.access_token) return true;
        await forget(serverId);
        return false;
      }),
    async detectSignIn(url) {
      try {
        return (await probe(url)) !== undefined;
      } catch {
        return false;
      }
    },
  };
}
