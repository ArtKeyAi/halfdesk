import {
  AGENT_NAMES,
  type AgentInfo,
  type CompanyBasics,
  type KeyInfo,
  type McpServer,
  type McpTestResult,
  type ModelInfo,
  type RegistryEntry,
  type ToolCheck,
} from '@halfdesk/types';

/**
 * Development-only data for the Agents and Environment pages. "Demo" is a believable first week;
 * "Worst case" is the realistic worst for every field (break-ui): schema limits, long errors, many models,
 * a limit at 100%, missing optional values, zero and one. Every value is synthetic.
 */

export type FixtureMode = 'demo' | 'worst' | 'empty';

const minute = 60_000;
const hour = 60 * minute;
const day = 24 * hour;

const claudeModels: ModelInfo[] = [
  { id: 'opus', label: 'Opus', description: 'Most capable, for long and complex work' },
  { id: 'sonnet', label: 'Sonnet', description: 'Balanced speed and capability' },
  { id: 'haiku', label: 'Haiku', description: 'Fastest and cheapest' },
];

const codexModels: ModelInfo[] = [
  { id: 'gpt-5-codex', label: 'GPT-5 Codex', description: 'Tuned for coding agents' },
  { id: 'gpt-5', label: 'GPT-5', description: null },
  { id: 'gpt-5-mini', label: 'GPT-5 mini', description: 'Cheapest' },
];

const vendors = ['anthropic', 'openai', 'google', 'meta-llama', 'mistralai', 'qwen', 'deepseek', 'nousresearch', 'z-ai', 'x-ai'];
const families = [
  'large-reasoning-preview-2026-11-04',
  'coder-instruct-480b-a35b',
  'flash-lite-001',
  'hermes-4-405b-instruct:free',
  'chat-v3.1-terminus-exacto',
  'vl-72b-instruct-thinking',
];

const variants = ['', '-preview', '-0905', '-turbo', '-exp', '-thinking', '-32k'];

/** About 380 models with long ids, as OpenRouter lists them: the picker must filter, scroll and wrap. */
const manyModels: ModelInfo[] = vendors
  .flatMap((vendor) =>
    families.flatMap((family) =>
      variants.map((variant) => ({
        id: `openrouter/${vendor}/${vendor}-${family}${variant}`,
        label: `${vendor}/${vendor}-${family}${variant}`,
        description: family.includes('free') ? 'Free on OpenRouter, rate limited to 20 requests a minute' : null,
      })),
    ),
  )
  .slice(0, 380);

function agent(partial: Partial<AgentInfo> & Pick<AgentInfo, 'id' | 'name'>, now: number): AgentInfo {
  return {
    installed: true,
    version: null,
    path: null,
    source: null,
    auth: { state: 'signedIn', method: null, plan: null },
    providers: [],
    connections: [],
    usage: null,
    models: [],
    tiers: null,
    isDefault: false,
    error: null,
    checkedAt: now - 2 * minute,
    checkingSince: null,
    ...partial,
  };
}

export function agentsFixture(mode: FixtureMode, now: number): AgentInfo[] {
  if (mode === 'empty') {
    return [
      agent({ id: 'claude', name: AGENT_NAMES.claude, installed: false, auth: { state: 'unknown', method: null, plan: null } }, now),
      agent({ id: 'opencode', name: AGENT_NAMES.opencode, installed: false, auth: { state: 'unknown', method: null, plan: null } }, now),
      agent({ id: 'codex', name: AGENT_NAMES.codex, installed: false, auth: { state: 'unknown', method: null, plan: null } }, now),
      agent({ id: 'antigravity', name: AGENT_NAMES.antigravity, installed: false, auth: { state: 'unknown', method: null, plan: null } }, now),
    ];
  }

  if (mode === 'demo') {
    return [
      agent(
        {
          id: 'claude',
          name: AGENT_NAMES.claude,
          version: '2.1.332',
          path: 'C:\\Users\\you\\.local\\bin\\claude.exe',
          auth: { state: 'signedIn', method: 'claude.ai', plan: 'max' },
          usage: {
            windows: [
              { id: 'five_hour', label: '5-hour limit', usedPercent: 62, resetsAt: now + 2 * hour + 14 * minute },
              { id: 'seven_day', label: 'Weekly limit', usedPercent: 18, resetsAt: now + 3 * day + 5 * hour },
            ],
            checkedAt: now - 2 * minute,
          },
          models: claudeModels,
          tiers: { strong: 'opus', standard: 'sonnet', fast: 'haiku' },
          isDefault: true,
        },
        now,
      ),
      agent(
        {
          // The app's own engine behind the model providers: its models come from lib/demo/providers.ts.
          id: 'opencode',
          name: AGENT_NAMES.opencode,
          version: '2.3.2',
          path: 'C:\\Users\\you\\AppData\\Roaming\\Halfdesk\\opencode\\2.3.2\\opencode.exe',
          source: 'private',
          auth: { state: 'unknown', method: null, plan: null },
        },
        now,
      ),
      agent(
        {
          id: 'codex',
          name: AGENT_NAMES.codex,
          version: '0.160.0',
          path: 'C:\\Users\\you\\AppData\\Roaming\\npm\\codex.cmd',
          auth: { state: 'signedOut', method: null, plan: null },
          // Suites can run Codex on an API key even while the ChatGPT sign-in is out.
          connections: [{ provider: 'openai', keyName: 'OPENAI_API_KEY' }],
          models: codexModels,
          tiers: { strong: 'gpt-5-codex', standard: 'gpt-5', fast: 'gpt-5-mini' },
        },
        now,
      ),
      agent(
        { id: 'antigravity', name: AGENT_NAMES.antigravity, installed: false, auth: { state: 'unknown', method: null, plan: null } },
        now,
      ),
    ];
  }

  return [
    agent(
      {
        id: 'claude',
        name: AGENT_NAMES.claude,
        version: '2.1.332-nightly.20261124.a9f3c2e1',
        path: 'C:\\Users\\Aleksandra Wiśniewska-Kowalczyk\\AppData\\Local\\Programs\\claude-code\\versions\\2.1.332-nightly.20261124.a9f3c2e1\\claude.exe',
        auth: { state: 'signedIn', method: 'oauth_token', plan: 'team premium, annual, 1,284 seats' },
        usage: {
          windows: [
            { id: 'five_hour', label: '5-hour limit', usedPercent: 100, resetsAt: now + 47 * minute },
            { id: 'seven_day', label: 'Weekly limit', usedPercent: 99.6, resetsAt: now + 6 * day + 23 * hour },
            { id: 'seven_day_opus', label: 'Weekly limit for Opus and Sonnet combined', usedPercent: 0, resetsAt: null },
            { id: 'monthly_extra', label: 'Extra usage', usedPercent: 3.3333333, resetsAt: now + 41 * day },
            { id: 'one', label: 'Daily', usedPercent: 1, resetsAt: now + 30 * 1000 },
          ],
          checkedAt: now - 3 * day,
        },
        models: manyModels,
        // The saved tier points at a model the agent no longer lists.
        tiers: { strong: 'claude-opus-4-0-retired', standard: manyModels[7]!.id, fast: manyModels[379]!.id },
        isDefault: true,
        checkedAt: now - 3 * day,
      },
      now,
    ),
    agent(
      {
        id: 'opencode',
        name: AGENT_NAMES.opencode,
        version: '2.3.2',
        path: 'C:\\Users\\Aleksandra Wiśniewska-Kowalczyk\\AppData\\Roaming\\Halfdesk\\opencode\\2.3.2\\opencode.exe',
        source: 'private',
        auth: { state: 'unknown', method: null, plan: null },
        providers: [],
        models: [],
      },
      now,
    ),
    agent(
      {
        id: 'codex',
        name: AGENT_NAMES.codex,
        version: '0.160.0',
        path: 'C:\\Users\\Aleksandra Wiśniewska-Kowalczyk\\AppData\\Roaming\\npm\\node_modules\\@openai\\codex\\bin\\codex.js',
        auth: { state: 'unknown', method: null, plan: null },
        error:
          'Codex didn\'t answer within 60 seconds. Check again, or start it in a terminal to see why.\ncodex app-server exited with code 3221225477 (0xC0000005): thread \'main\' panicked at codex-rs/core/src/config.rs:412:17: failed to parse C:\\Users\\Aleksandra Wiśniewska-Kowalczyk\\.codex\\config.toml: TOML parse error at line 23, column 9: invalid type: string "on-request-or-maybe", expected one of `untrusted`, `on-failure`, `on-request`, `never`',
      },
      now,
    ),
    agent(
      {
        id: 'antigravity',
        name: AGENT_NAMES.antigravity,
        version: '1.5.15',
        path: 'C:\\Users\\Aleksandra Wiśniewska-Kowalczyk\\AppData\\Local\\Programs\\Antigravity\\bin\\agy.exe',
        auth: { state: 'signedOut', method: null, plan: null },
        models: [{ id: 'gemini-3-pro', label: 'Gemini 3 Pro', description: null }],
        tiers: { strong: 'gemini-3-pro', standard: 'gemini-3-pro', fast: 'gemini-3-pro' },
      },
      now,
    ),
  ];
}

export function keysFixture(mode: FixtureMode, now: number): KeyInfo[] {
  if (mode === 'empty') return [];
  if (mode === 'demo') {
    // Which suites use each key matches the setups the imports demo seeds (`lib/demo/imports.ts`). It's fixed:
    // the demo's `keys.list` lives in `backend.ts` and doesn't follow later links.
    return [
      { name: 'OPENROUTER_API_KEY', label: 'OpenRouter, personal', updatedAt: now - 2 * day, usedBy: [] },
      { name: 'NORTHWIND_GATEWAY_KEY', label: 'Studio gateway', updatedAt: now - 6 * day, usedBy: [] },
      {
        name: 'GITHUB_TOKEN',
        label: 'GitHub MCP server',
        updatedAt: now - 19 * day,
        usedBy: [
          { suiteId: 'nwslttr1', name: 'Weekly newsletter', keyNames: ['GITHUB_TOKEN'] },
          { suiteId: 'photos01', name: 'Product photos', keyNames: ['GH_RELEASE_TOKEN'] },
        ],
      },
      { name: 'OPENAI_API_KEY', label: null, updatedAt: now - 5 * hour, usedBy: [] },
      // The blog import's DataForSEO login is already here, so Connect offers to link it (`lib/demo/onboarding.ts`).
      { name: 'DATAFORSEO_LOGIN', label: 'DataForSEO MCP server', updatedAt: now - 8 * day, usedBy: [] },
      { name: 'DATAFORSEO_PASSWORD', label: 'DataForSEO MCP server', updatedAt: now - 8 * day, usedBy: [] },
    ];
  }
  const names = [
    'NORTHWIND_INDUSTRIES_HOLDINGS_ENTERPRISE_ANALYTICS_WAREHOUSE_READ',
    'A',
    'OPENROUTER_API_KEY',
    'ZAI_API_KEY',
    'GITHUB_PERSONAL_ACCESS_TOKEN_FOR_THE_RELEASE_AUTOMATION_SUITE',
  ];
  const labels = [
    'Klucz API – Wiśniewska-Kowalczyk, produkcja (rotated quarterly by the platform team, ask Jo before replacing it)',
    null,
    'OpenRouter',
    '王秀英的密钥',
    '<script>alert(1)</script> &amp; **bold**',
  ];
  // The extremes of who uses a key: a long name under four declared names, and one key shared by 23 suites.
  const longSuite = 'Wiśniewska-Kowalczyk quarterly investor update with board-approved figures, translated into German, French and Japanese (draft for legal review)';
  const usedBy = (i: number) =>
    i === 0
      ? [{ suiteId: 'wrst0001', name: longSuite, keyNames: ['NORTHWIND_INDUSTRIES_HOLDINGS_ENTERPRISE_ANALYTICS_WAREHOUSE_READ', 'WAREHOUSE', 'LEDGER_READ', 'A'] }]
      : i === 2
        ? Array.from({ length: 23 }, (_, n) => ({
            suiteId: `wrst01${String(n).padStart(2, '0')}`,
            name: n === 0 ? '四半期レポートの自動作成と配信' : n === 1 ? longSuite : `Client ${n} weekly digest`,
            keyNames: ['OPENROUTER_API_KEY'],
          }))
        : [];
  return Array.from({ length: 28 }, (_, i) => ({
    name: i < names.length ? names[i]! : `SERVICE_${String(i).padStart(2, '0')}_API_KEY`,
    label: i < labels.length ? labels[i]! : i % 3 === 0 ? null : `Service ${i} production key`,
    updatedAt: i === 1 ? 0 : i === 2 ? now + 3 * day : now - i * 37 * hour,
    usedBy: usedBy(i),
  }));
}

export function companyFixture(mode: FixtureMode): CompanyBasics {
  if (mode === 'empty') return { name: '', website: '', description: '', country: '', currency: '', language: '' };
  if (mode === 'demo') {
    return {
      name: 'Northwind Studio',
      website: 'https://northwind.example.com',
      description:
        'A five-person design studio in Leipzig. We build brand identities and websites for cultural institutions and small manufacturers.',
      country: 'Germany',
      currency: 'EUR',
      language: 'German',
    };
  }
  return {
    name: 'Wiśniewska-Kowalczyk & Fitzgerald-Montgomery Industrial Holdings, Logistics and Precision Engineering Group GmbH & Co. KGaA',
    website:
      'https://www.northwind-industries-holdings.example.com/en-gb/about-us/company-information/registered-offices-and-subsidiaries?region=emea&tab=legal',
    description: Array.from(
      { length: 9 },
      () =>
        'We manufacture precision components for rail, wind and medical equipment across fourteen plants, and run the logistics that connect them. ',
    ).join(''),
    country: 'Bosnia and Herzegovina',
    currency: 'BAM',
    language: 'Bosnian, Croatian and Serbian',
  };
}

export function serversFixture(mode: FixtureMode, now: number): McpServer[] {
  if (mode === 'empty') return [];
  const demo: McpServer[] = [
    {
      id: 'srv_github',
      name: 'github',
      title: 'GitHub',
      registryName: 'io.github.github/github-mcp-server',
      transport: {
        type: 'stdio',
        command: 'npx',
        args: ['-y', '@modelcontextprotocol/server-github'],
        env: { GITHUB_PERSONAL_ACCESS_TOKEN: { key: 'GITHUB_TOKEN' } },
      },
      addedAt: now - 12 * day,
    },
    {
      id: 'srv_files',
      name: 'filesystem',
      title: 'Filesystem',
      registryName: 'io.github.modelcontextprotocol/filesystem',
      transport: { type: 'stdio', command: 'npx', args: ['-y', '@modelcontextprotocol/server-filesystem', 'D:\\Projects'], env: {} },
      addedAt: now - 3 * day,
    },
    {
      id: 'srv_linear',
      name: 'linear',
      title: 'Linear',
      registryName: 'app.linear/linear',
      transport: {
        type: 'http',
        url: 'https://mcp.linear.example.com/mcp',
        headers: { Authorization: { key: 'LINEAR_API_KEY', template: 'Bearer {key}' } },
      },
      addedAt: now - 2 * hour,
    },
  ];
  if (mode === 'demo') return demo;
  return [
    {
      id: 'srv_long',
      name: 'northwind-enterprise-analytics-warehouse-read-replica-eu-central-1',
      title: null,
      registryName: null,
      transport: {
        type: 'stdio',
        command: 'C:\\Program Files\\Northwind Industries\\Analytics Warehouse Connector\\bin\\warehouse-mcp-server.exe',
        args: ['--region', 'eu-central-1', '--read-only', '--schema', 'reporting_v12_final', '--max-rows', '100000', '--log-level', 'debug'],
        env: Object.fromEntries(Array.from({ length: 6 }, (_, i) => [`WAREHOUSE_VAR_${i}`, { value: `value-${i}` }])),
      },
      addedAt: now - 400 * day,
    },
    {
      id: 'srv_http',
      name: 'x',
      title: 'Paramètres de confidentialité et de sécurité (serveur interne)',
      registryName: 'com.example.northwind-industries-holdings/internal-privacy-and-security-settings-server',
      transport: {
        type: 'http',
        url: 'https://example.com/workspaces/acme/projects/q3-launch/mcp/9f8e7d6c-5b4a-4c3d-8e2f-1a0b9c8d7e6f?tab=tools&filter=all',
        headers: {},
      },
      addedAt: now,
    },
    ...demo,
    ...Array.from({ length: 8 }, (_, i) => ({
      ...demo[i % 3]!,
      id: `srv_more_${i}`,
      name: `${demo[i % 3]!.name}-${i + 2}`,
    })),
  ];
}

export function testFixture(mode: FixtureMode, server: McpServer): McpTestResult {
  const toolNames = ['create_issue', 'list_pull_requests', 'search_code', 'get_file_contents', 'create_branch', 'merge_pull_request'];
  if (server.name === 'linear' || server.id === 'srv_http') {
    return {
      ok: false,
      tools: [],
      error:
        server.id === 'srv_http'
          ? 'Connecting to https://example.com/workspaces/acme/projects/q3-launch/mcp/9f8e7d6c-5b4a-4c3d-8e2f-1a0b9c8d7e6f?tab=tools&filter=all failed: 401 Unauthorized. {"error":"invalid_token","error_description":"The access token expired at 2026-11-24T23:30:00-08:00 or was revoked by an administrator of the northwind-industries-holdings.example.com workspace."}'
          : "The key LINEAR_API_KEY isn't stored. Add it under Keys, then try again.",
      durationMs: 812,
    };
  }
  const count = mode === 'worst' ? (server.id === 'srv_long' ? 140 : 1) : server.name === 'github' ? 26 : 11;
  return {
    ok: true,
    tools: Array.from({ length: count }, (_, i) => ({
      name: mode === 'worst' && i === 0 ? 'query_reporting_warehouse_with_row_level_security_and_audit_logging' : `${toolNames[i % toolNames.length]}${i >= toolNames.length ? `_${i}` : ''}`,
      description: i % 4 === 3 ? null : 'Runs the action against the connected service and returns the result as JSON.',
    })),
    error: null,
    durationMs: mode === 'worst' ? 28_412 : 1_240,
  };
}

const githubEntry: RegistryEntry = {
  name: 'io.github.github/github-mcp-server',
  title: 'GitHub',
  description: "GitHub's official MCP server: issues, pull requests, code search and repository files.",
  version: '0.24.1',
  websiteUrl: 'https://github.example.com/github/github-mcp-server',
  repositoryUrl: 'https://github.example.com/github/github-mcp-server',
  options: [
    {
      kind: 'docker',
      label: 'Docker image',
      transport: {
        type: 'stdio',
        command: 'docker',
        args: ['run', '-i', '--rm', '-e', 'GITHUB_PERSONAL_ACCESS_TOKEN', '-e', 'GITHUB_TOOLSETS', 'ghcr.io/github/github-mcp-server'],
        env: {
          GITHUB_PERSONAL_ACCESS_TOKEN: { value: '{GITHUB_PERSONAL_ACCESS_TOKEN}' },
          GITHUB_TOOLSETS: { value: '{GITHUB_TOOLSETS}' },
          GITHUB_ENTERPRISE_TOKEN: { value: '{GITHUB_ENTERPRISE_TOKEN}' },
        },
      },
      variables: [
        { name: 'GITHUB_PERSONAL_ACCESS_TOKEN', description: 'A personal access token with repo scope.', required: true, secret: true, default: null },
        { name: 'GITHUB_ENTERPRISE_TOKEN', description: 'Only for GitHub Enterprise Server. Leave empty otherwise.', required: false, secret: true, default: null },
        { name: 'GITHUB_TOOLSETS', description: 'Comma-separated toolsets to enable.', required: false, secret: false, default: 'repos,issues,pull_requests' },
      ],
    },
    {
      kind: 'remote',
      label: 'Hosted by GitHub',
      transport: { type: 'http', url: 'https://api.githubcopilot.example.com/mcp/', headers: { Authorization: { value: 'Bearer {github_token}' } } },
      variables: [{ name: 'github_token', description: 'A GitHub personal access token.', required: true, secret: true, default: null }],
    },
  ],
};

const demoEntries: RegistryEntry[] = [
  githubEntry,
  {
    name: 'io.github.modelcontextprotocol/filesystem',
    title: 'Filesystem',
    description: 'Read, write and search files inside the folders you allow.',
    version: '2026.11.1',
    websiteUrl: null,
    repositoryUrl: 'https://github.example.com/modelcontextprotocol/servers',
    options: [
      {
        kind: 'npm',
        label: 'npm package',
        transport: { type: 'stdio', command: 'npx', args: ['-y', '@modelcontextprotocol/server-filesystem'], env: {} },
        variables: [],
      },
    ],
  },
  {
    name: 'com.notion/mcp',
    title: 'Notion',
    description: 'Search, read and update pages and databases in your Notion workspace.',
    version: '1.9.0',
    websiteUrl: 'https://notion.example.com',
    repositoryUrl: null,
    options: [
      {
        kind: 'npm',
        label: 'npm package',
        transport: { type: 'stdio', command: 'npx', args: ['-y', '@notionhq/notion-mcp-server'], env: { NOTION_TOKEN: { value: '{NOTION_TOKEN}' } } },
        variables: [{ name: 'NOTION_TOKEN', description: 'An internal integration secret.', required: true, secret: true, default: null }],
      },
    ],
  },
  {
    name: 'com.stripe/mcp',
    title: 'Stripe',
    description: 'Look up customers, invoices and payments. Read-only keys are recommended.',
    version: '0.3.2',
    websiteUrl: 'https://stripe.example.com/docs/mcp',
    repositoryUrl: null,
    options: [
      {
        kind: 'remote',
        label: 'Hosted by Stripe',
        transport: { type: 'http', url: 'https://mcp.stripe.example.com', headers: { Authorization: { value: 'Bearer {stripe_secret_key}' } } },
        variables: [{ name: 'stripe_secret_key', description: 'A restricted API key.', required: true, secret: true, default: null }],
      },
    ],
  },
  {
    name: 'io.github.microsoft/playwright-mcp',
    title: 'Playwright',
    description: 'Drive a browser: open pages, click, type and take screenshots.',
    version: '0.0.48',
    websiteUrl: null,
    repositoryUrl: 'https://github.example.com/microsoft/playwright-mcp',
    options: [
      {
        kind: 'npm',
        label: 'npm package',
        transport: { type: 'stdio', command: 'npx', args: ['-y', '@playwright/mcp@latest', '--browser', '{browser}'], env: {} },
        variables: [{ name: 'browser', description: 'chromium, firefox or webkit.', required: true, secret: false, default: 'chromium' }],
      },
    ],
  },
  {
    name: 'app.linear/linear',
    title: 'Linear',
    description: 'Create and update issues, projects and cycles.',
    version: '1.2.0',
    websiteUrl: 'https://linear.example.com',
    repositoryUrl: null,
    options: [
      {
        kind: 'remote',
        label: 'Hosted by Linear',
        transport: { type: 'http', url: 'https://{region}.mcp.linear.example.com/mcp', headers: { Authorization: { value: 'Bearer {linear_api_key}' } } },
        variables: [
          { name: 'region', description: 'us or eu.', required: true, secret: false, default: 'us' },
          { name: 'linear_api_key', description: 'A Linear API key.', required: true, secret: true, default: null },
        ],
      },
    ],
  },
  {
    name: 'io.github.supabase-community/supabase-mcp',
    title: 'Supabase',
    description: 'Manage tables, run SQL and fetch logs in a Supabase project.',
    version: '0.5.9',
    websiteUrl: null,
    repositoryUrl: 'https://github.example.com/supabase-community/supabase-mcp',
    options: [
      {
        kind: 'npm',
        label: 'npm package',
        transport: {
          type: 'stdio',
          command: 'npx',
          args: ['-y', '@supabase/mcp-server-supabase@latest', '--read-only'],
          env: { SUPABASE_ACCESS_TOKEN: { value: '{SUPABASE_ACCESS_TOKEN}' } },
        },
        variables: [{ name: 'SUPABASE_ACCESS_TOKEN', description: 'A personal access token.', required: true, secret: true, default: null }],
      },
    ],
  },
];

const worstEntries: RegistryEntry[] = [
  {
    name: 'com.example.northwind-industries-holdings/enterprise-analytics-warehouse-read-replica-connector',
    title: null,
    description:
      'Connects agents to the Northwind enterprise analytics warehouse through a read replica, with row-level security, column masking for personal data, query cost limits, audit logging to the compliance archive, automatic retries with exponential backoff and a 2,000-character description that nobody will read in full but that the registry happily accepts.',
    version: '12.0.0-rc.4+build.20261124.a9f3c2e1',
    websiteUrl: null,
    repositoryUrl: null,
    options: [
      ...githubEntry.options,
      {
        kind: 'pypi',
        label: 'PyPI package (uvx)',
        transport: {
          type: 'stdio',
          command: 'uvx',
          args: ['northwind-warehouse-mcp', '--region', '{WAREHOUSE_SETTING_3}'],
          env: Object.fromEntries(
            ['NORTHWIND_WAREHOUSE_SERVICE_ACCOUNT_PRIVATE_KEY_PEM', ...Array.from({ length: 7 }, (_, i) => `WAREHOUSE_SETTING_${i + 1}`)]
              .filter((name) => name !== 'WAREHOUSE_SETTING_3')
              .map((name) => [name, { value: `{${name}}` }]),
          ),
        },
        variables: Array.from({ length: 8 }, (_, i) => ({
          name: i === 0 ? 'NORTHWIND_WAREHOUSE_SERVICE_ACCOUNT_PRIVATE_KEY_PEM' : `WAREHOUSE_SETTING_${i}`,
          description:
            i === 0
              ? 'The PEM-encoded private key of the service account, including the BEGIN and END lines. Ask the data platform team for a key scoped to the reporting schema only.'
              : i % 2
                ? null
                : 'Optional tuning value.',
          required: i < 2,
          secret: i === 0,
          default: i === 3 ? 'eu-central-1' : null,
        })),
      },
    ],
  },
  ...demoEntries.map((entry) => ({ ...entry, title: entry.title ? `${entry.title} (community fork)` : null })),
  ...Array.from({ length: 30 }, (_, i) => ({
    ...demoEntries[i % demoEntries.length]!,
    name: `io.github.someone-${i}/${demoEntries[i % demoEntries.length]!.name.split('/')[1]}`,
    version: `0.${i}.0`,
  })),
];

export function registryFixture(mode: FixtureMode): RegistryEntry[] {
  if (mode === 'empty') return [];
  return mode === 'demo' ? demoEntries : worstEntries;
}

export function toolsFixture(mode: FixtureMode): ToolCheck[] {
  if (mode === 'empty') return [];
  if (mode === 'demo') {
    return [
      {
        id: 'ffmpeg',
        name: 'FFmpeg',
        found: false,
        version: null,
        path: null,
        install: { manager: 'winget', command: 'winget install --id Gyan.FFmpeg -e', url: 'https://ffmpeg.example.org/download.html' },
      },
      {
        id: 'chrome',
        name: 'Google Chrome',
        found: true,
        version: '142.0.7444.60',
        path: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
        install: { manager: 'winget', command: 'winget install --id Google.Chrome -e', url: 'https://www.google.example.com/chrome/' },
      },
      {
        id: 'python',
        name: 'Python',
        found: true,
        version: '3.12.7',
        path: 'C:\\Users\\you\\AppData\\Local\\Programs\\Python\\Python312\\python.exe',
        install: { manager: 'winget', command: 'winget install --id Python.Python.3.12 -e', url: 'https://www.python.example.org/downloads/' },
      },
      {
        id: 'node',
        name: 'Node.js',
        found: true,
        version: '24.22.3',
        path: 'C:\\Program Files\\nodejs\\node.exe',
        install: { manager: 'winget', command: 'winget install --id OpenJS.NodeJS.LTS -e', url: 'https://nodejs.example.org/' },
      },
    ];
  }
  return [
    {
      id: 'ffmpeg',
      name: 'FFmpeg',
      found: true,
      version: 'N-117845-g6c5a1e3b2f-20261124 Copyright (c) 2000-2026 the FFmpeg developers',
      path: 'C:\\Users\\Aleksandra Wiśniewska-Kowalczyk\\AppData\\Local\\Microsoft\\WinGet\\Packages\\Gyan.FFmpeg_Microsoft.Winget.Source_8wekyb3d8bbwe\\ffmpeg-8.0-full_build\\bin\\ffmpeg.exe',
      install: { manager: 'winget', command: 'winget install --id Gyan.FFmpeg -e', url: 'https://ffmpeg.example.org/download.html' },
    },
    {
      id: 'chrome',
      name: 'Google Chrome',
      found: false,
      version: null,
      path: null,
      install: { manager: null, command: null, url: 'https://www.google.example.com/chrome/' },
    },
    {
      id: 'python',
      name: 'Python',
      found: false,
      version: null,
      path: null,
      install: { manager: 'winget', command: 'winget install --id Python.Python.3.12 -e --accept-package-agreements', url: 'https://www.python.example.org/downloads/' },
    },
    {
      id: 'node',
      name: 'Node.js',
      found: true,
      version: null,
      path: 'C:\\Program Files\\nodejs\\node.exe',
      install: { manager: 'winget', command: 'winget install --id OpenJS.NodeJS.LTS -e', url: 'https://nodejs.example.org/' },
    },
  ];
}
