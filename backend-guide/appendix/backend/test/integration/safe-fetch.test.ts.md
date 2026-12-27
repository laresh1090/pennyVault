# backend/test/integration/safe-fetch.test.ts

Copy this file to `project/backend/test/integration/safe-fetch.test.ts`. 102 lines. Generated from the real code: do not edit here.

```ts
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FetchBlocked, fetchMerchantPage } from '../../src/lib/safe-fetch';

// A small local server that misbehaves on purpose.
let server: http.Server;
let origin: string;

beforeAll(async () => {
  server = http.createServer((req, res) => {
    const u = new URL(req.url!, 'http://x');
    if (u.pathname === '/ok') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end('<h1>hello ₦</h1>');
    } else if (u.pathname === '/xml') {
      res.writeHead(200, { 'Content-Type': 'application/xml' }).end('<urlset/>');
    } else if (u.pathname === '/to-ok') {
      res.writeHead(302, { Location: '/ok' }).end();
    } else if (u.pathname === '/to-evil') {
      res.writeHead(301, { Location: 'https://evil.example.com/' }).end();
    } else if (u.pathname === '/loop') {
      res.writeHead(302, { Location: '/loop' }).end();
    } else if (u.pathname === '/big') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end('x'.repeat(300_000));
    } else if (u.pathname === '/big-declared') {
      res.writeHead(200, { 'Content-Type': 'text/html', 'Content-Length': '5000000' });
      res.end('x');
    } else if (u.pathname === '/slow') {
      setTimeout(() => res.writeHead(200, { 'Content-Type': 'text/html' }).end('late'), 2000);
    } else {
      res.writeHead(404, { 'Content-Type': 'text/html' }).end('missing');
    }
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
});

const opts = () => ({ allowedOrigins: [origin], allowPrivate: true });

async function reason(p: Promise<unknown>): Promise<string> {
  try {
    await p;
    return 'no error';
  } catch (e) {
    return e instanceof FetchBlocked ? e.reason : `other: ${String(e)}`;
  }
}

describe('fetchMerchantPage', () => {
  it('reads an allowed page and follows a same-site redirect', async () => {
    expect((await fetchMerchantPage(`${origin}/ok`, opts())).html).toBe('<h1>hello ₦</h1>');
    const r = await fetchMerchantPage(`${origin}/to-ok`, opts());
    expect(r.url).toBe(`${origin}/ok`);
  });

  it('only fetches from the allowed websites, also after a redirect', async () => {
    expect(await reason(fetchMerchantPage(`${origin}/ok`, { allowedOrigins: ['https://shop.com'], allowPrivate: true }))).toBe('not_allowed_domain');
    expect(await reason(fetchMerchantPage(`${origin}/to-evil`, opts()))).toBe('not_allowed_domain');
  });

  it('refuses private addresses and plain http in production settings', async () => {
    expect(await reason(fetchMerchantPage(`${origin}/ok`, { allowedOrigins: [origin] }))).toBe('insecure');
    // a public-looking name that points inside the network
    const resolve = async () => ['10.0.0.5'];
    expect(await reason(fetchMerchantPage('https://shop.example.com/p', { allowedOrigins: ['https://shop.example.com'], resolve }))).toBe('private_address');
    const metadata = async () => ['8.8.8.8', '169.254.169.254'];
    expect(await reason(fetchMerchantPage('https://shop.example.com/p', { allowedOrigins: ['https://shop.example.com'], resolve: metadata }))).toBe('private_address');
    const none = async () => [];
    expect(await reason(fetchMerchantPage('https://shop.example.com/p', { allowedOrigins: ['https://shop.example.com'], resolve: none }))).toBe('dns_failed');
    const fails = async () => {
      throw new Error('ENOTFOUND');
    };
    expect(await reason(fetchMerchantPage('https://shop.example.com/p', { allowedOrigins: ['https://shop.example.com'], resolve: fails }))).toBe('dns_failed');
  });

  it('refuses odd URLs', async () => {
    expect(await reason(fetchMerchantPage('not a url', opts()))).toBe('bad_url');
    expect(await reason(fetchMerchantPage('ftp://127.0.0.1/x', opts()))).toBe('bad_url');
    expect(await reason(fetchMerchantPage(`http://u:p@127.0.0.1/x`, opts()))).toBe('bad_url');
  });

  it('stops redirect loops, big pages, slow pages, errors and non-HTML', async () => {
    expect(await reason(fetchMerchantPage(`${origin}/loop`, opts()))).toBe('too_many_redirects');
    expect(await reason(fetchMerchantPage(`${origin}/big`, { ...opts(), maxBytes: 100_000 }))).toBe('too_large');
    expect(await reason(fetchMerchantPage(`${origin}/big-declared`, opts()))).toBe('too_large');
    expect(await reason(fetchMerchantPage(`${origin}/slow`, { ...opts(), timeoutMs: 300 }))).toBe('timeout');
    expect(await reason(fetchMerchantPage(`${origin}/missing`, opts()))).toBe('http_error');
    expect(await reason(fetchMerchantPage(`${origin}/xml`, opts()))).toBe('not_html');
    expect((await fetchMerchantPage(`${origin}/xml`, { ...opts(), kind: 'xml' })).html).toBe('<urlset/>');
  });

  it('reports a refused connection', async () => {
    expect(await reason(fetchMerchantPage('http://127.0.0.1:1/x', { allowedOrigins: ['http://127.0.0.1:1'], allowPrivate: true }))).toBe('network');
  });
});
```
