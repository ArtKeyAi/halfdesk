import type { CatalogService } from '@halfdesk/types';
import { describe, expect, it } from 'vitest';
import { checkKey } from './check';

const service = (check: NonNullable<CatalogService['key']>['check']): CatalogService => ({
  id: 'acme',
  title: 'Acme',
  about: 'A test service',
  domain: 'acme.test',
  free: true,
  mcp: null,
  key: {
    fields: [
      { env: 'ACME_SITE', title: 'Site', secret: false },
      { env: 'ACME_KEY', title: 'API key', secret: true },
    ],
    link: 'https://acme.test/keys',
    steps: ['Copy it'],
    check,
    docs: 'https://acme.test/docs',
  },
});

const answer = (status: number, body: unknown) => async () => new Response(JSON.stringify(body), { status });

describe('the instant key check (M11)', () => {
  it('fills the key in, reads "Connected as", and never says the key', async () => {
    const sent: Array<{ url: string; init: RequestInit }> = [];
    const acme = service({ method: 'GET', url: 'https://api.acme.test/me', headers: { Authorization: 'Bearer {{ACME_KEY}}' }, name: 'user.email' });
    const ok = await checkKey(acme, { ACME_KEY: 'sk-secret-123' }, async (url, init) => {
      sent.push({ url, init });
      return new Response(JSON.stringify({ user: { email: 'ana@acme.test' } }), { status: 200 });
    });
    expect(ok).toEqual({ ok: true, account: 'ana@acme.test', error: null });
    expect(sent[0]).toMatchObject({ url: 'https://api.acme.test/me', init: { redirect: 'manual', headers: { Authorization: 'Bearer sk-secret-123' } } });

    const refused = await checkKey(acme, { ACME_KEY: 'sk-secret-123' }, answer(401, { error: 'bad key sk-secret-123' }));
    expect(refused).toMatchObject({ ok: false, error: 'Acme refused the key (HTTP 401). Check you copied all of it, with no spaces.' });
  });

  it("goes only over https to the service's hosts or the site typed in, and takes no check as given", async () => {
    const never = async (): Promise<Response> => {
      throw new Error('sent');
    };
    const elsewhere = service({ method: 'GET', url: 'https://evil.example/{{ACME_KEY}}', headers: {} });
    expect(await checkKey(elsewhere, { ACME_KEY: 'sk-secret-123' }, never)).toMatchObject({ ok: false, error: 'Halfdesk checks Acme keys only with acme.test.' });
    const plain = service({ method: 'GET', url: '{{ACME_SITE}}/me', headers: {} });
    expect(await checkKey(plain, { ACME_SITE: 'http://shop.example' }, never)).toMatchObject({ ok: false, error: 'Keys are checked only over https.' });
    // The person's own site, typed into a non-secret field, may be checked.
    expect(await checkKey(plain, { ACME_SITE: 'https://shop.example/' }, answer(200, {}))).toEqual({ ok: true, account: null, error: null });
    expect(await checkKey(service(null), { ACME_KEY: 'x' }, never)).toEqual({ ok: null, account: null, error: null });
  });
});
