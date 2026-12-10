// The connection helper: reach a service the person connected in Halfdesk, by MCP sign-in or by key, whichever they
// chose. "npx halfdesk docs services" describes the contract. No dependencies: copy it into any suite.
const base = process.env.HALFDESK_SERVICES_URL;
const token = process.env.HALFDESK_SERVICES_TOKEN;

async function ask(path, init = {}) {
  for (;;) {
    const response = await fetch(`${base}${path}`, { ...init, headers: { authorization: `Bearer ${token}`, ...init.headers } });
    // 202: Halfdesk is still waiting for the person to connect it (the run is paused). Ask again.
    if (response.status === 202) continue;
    return { status: response.status, body: await response.json().catch(() => ({})) };
  }
}

/**
 * The service's connection: `{ service, via: 'mcp', call }` or `{ service, via: 'key', keys, call }`. With `wait` (the
 * default), Halfdesk pauses the run and asks the person to connect it first. Null when it isn't connected and `wait`
 * is false, when the person chose Later, or outside Halfdesk.
 */
export async function connect(service, { wait = true } = {}) {
  if (!base) return null;
  const { status, body } = await ask(`/${encodeURIComponent(service)}${wait ? '' : '?wait=0'}`);
  if (status === 409) return null;
  if (status !== 200) throw new Error(body.message ?? `Halfdesk couldn't reach ${service} (HTTP ${status}).`);
  return {
    ...body,
    /** Calls one of the service's MCP tools through Halfdesk, when it's connected by MCP sign-in. */
    async call(tool, args = {}) {
      const path = `/${encodeURIComponent(service)}/tools/${encodeURIComponent(tool)}`;
      const result = await ask(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(args) });
      if (result.status !== 200) throw new Error(result.body.message ?? `${service}'s ${tool} failed (HTTP ${result.status}).`);
      if (result.body.isError) throw new Error((result.body.content ?? []).map((part) => part.text).filter(Boolean).join(' ') || `${service}'s ${tool} failed.`);
      return result.body;
    },
  };
}
