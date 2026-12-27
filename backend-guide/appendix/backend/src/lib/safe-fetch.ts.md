# backend/src/lib/safe-fetch.ts

Copy this file to `project/backend/src/lib/safe-fetch.ts`. 343 lines. Generated from the real code: do not edit here.

```ts
/*
 * Fetch a merchant's web page from our server, safely.
 *
 * We read product pages to confirm prices (a shopper can edit a page in their own browser, but
 * not what our server downloads). Fetching URLs that arrive from the internet is dangerous: a
 * URL could point at our own network (databases, cloud metadata) instead of a shop. So:
 *
 *   - the host must be one of the merchant's allowed websites (www. or not)
 *   - https only; http only for localhost while developing (allowPrivate)
 *   - every address the name resolves to must be public, and we connect to that exact address
 *     (so the name can't be switched to a private address between the check and the connection)
 *   - at most 3 redirects, each checked again
 *   - time limit, size limit, HTML only
 */

import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import dns from 'node:dns/promises';
import type { LookupFunction } from 'node:net';

export class FetchBlocked extends Error {
  constructor(
    public reason:
      | 'bad_url'
      | 'not_allowed_domain'
      | 'insecure'
      | 'private_address'
      | 'dns_failed'
      | 'too_many_redirects'
      | 'timeout'
      | 'too_large'
      | 'not_html'
      | 'http_error'
      | 'network',
    message?: string,
  ) {
    super(message ?? reason);
  }
}

// ---------------------------------------------------------------- private addresses

const blocked = new net.BlockList();
for (const [net4, bits] of [
  ['0.0.0.0', 8], // "this network"
  ['10.0.0.0', 8], // private
  ['100.64.0.0', 10], // carrier-grade NAT
  ['127.0.0.0', 8], // loopback
  ['169.254.0.0', 16], // link-local, cloud metadata (169.254.169.254)
  ['172.16.0.0', 12], // private
  ['192.0.0.0', 24], // IETF
  ['192.0.2.0', 24], // documentation
  ['192.168.0.0', 16], // private
  ['198.18.0.0', 15], // benchmarking
  ['198.51.100.0', 24], // documentation
  ['203.0.113.0', 24], // documentation
  ['224.0.0.0', 4], // multicast
  ['240.0.0.0', 4], // reserved + broadcast
] as const) {
  blocked.addSubnet(net4, bits, 'ipv4');
}
for (const [net6, bits] of [
  ['::', 128], // unspecified
  ['::1', 128], // loopback
  ['fc00::', 7], // unique local
  ['fe80::', 10], // link-local
  ['ff00::', 8], // multicast
  ['2001:db8::', 32], // documentation
  ['100::', 64], // discard
] as const) {
  blocked.addSubnet(net6, bits, 'ipv6');
}

/** IPv4 hidden inside an IPv6 address (::ffff:10.0.0.1, 64:ff9b::a00:1), else null. */
function embeddedV4(ip: string): string | null {
  const lower = ip.toLowerCase();
  const dotted = lower.match(/^(?:::ffff:|64:ff9b::)(\d+\.\d+\.\d+\.\d+)$/);
  if (dotted) return dotted[1];
  const hex = lower.match(/^(?:::ffff:|64:ff9b::)([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (hex) {
    const hi = parseInt(hex[1], 16);
    const lo = parseInt(hex[2], 16);
    return `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
  }
  return null;
}

/** True for any address that isn't on the public internet. Unparseable counts as private. */
export function isPrivateAddress(ip: string): boolean {
  const kind = net.isIP(ip);
  if (kind === 4) return blocked.check(ip, 'ipv4');
  if (kind === 6) {
    const v4 = embeddedV4(ip);
    if (v4) return blocked.check(v4, 'ipv4');
    return blocked.check(ip, 'ipv6');
  }
  return true;
}

// ---------------------------------------------------------------- allowed websites

const bareHost = (host: string) => host.toLowerCase().replace(/^www\./, '');
const LOCAL = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

/**
 * Is `url` on one of the merchant's allowed websites? Allowed entries are origins
 * ("https://shop.com"). "www." is ignored either way, and the port must match.
 * Plain http only counts for localhost entries.
 */
export function onAllowedSite(url: string | URL, allowedOrigins: string[]): boolean {
  let u: URL;
  try {
    u = typeof url === 'string' ? new URL(url) : url;
  } catch {
    return false;
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return false;
  return allowedOrigins.some((origin) => {
    let a: URL;
    try {
      a = new URL(origin);
    } catch {
      return false;
    }
    if (a.protocol !== u.protocol) return false;
    if (a.port !== u.port) return false;
    return bareHost(a.hostname) === bareHost(u.hostname);
  });
}

// ---------------------------------------------------------------- fetching

export interface SafeFetchOptions {
  allowedOrigins: string[];
  /** development only: allow localhost / private addresses (a demo shop on localhost:5500) */
  allowPrivate?: boolean;
  timeoutMs?: number;
  maxBytes?: number;
  maxRedirects?: number;
  /** what we expect back: a web page (default) or a sitemap */
  kind?: 'html' | 'xml';
  /** for tests: replace DNS */
  resolve?: (host: string) => Promise<string[]>;
}

export interface FetchedPage {
  /** final URL after redirects */
  url: string;
  html: string;
}

const UA = 'Mozilla/5.0 (compatible; PennyVaultBot/1.0; +https://pennyvault.com/bot)';

async function defaultResolve(host: string): Promise<string[]> {
  const found = await dns.lookup(host, { all: true, verbatim: true });
  return found.map((a) => a.address);
}

async function checkedAddresses(host: string, opts: SafeFetchOptions): Promise<string[]> {
  const plain = host.replace(/^\[|\]$/g, '');
  let addresses: string[];
  if (net.isIP(plain)) addresses = [plain];
  else {
    try {
      addresses = await (opts.resolve ?? defaultResolve)(plain);
    } catch {
      throw new FetchBlocked('dns_failed', `Could not find ${host}`);
    }
  }
  if (!addresses.length) throw new FetchBlocked('dns_failed', `Could not find ${host}`);
  // Every address must be public: a name that also points inside our network is refused.
  if (!opts.allowPrivate && addresses.some(isPrivateAddress)) {
    throw new FetchBlocked('private_address', `${host} points to a private network address`);
  }
  return addresses.slice(0, 4);
}

interface OneResponse {
  status: number;
  location?: string;
  contentType: string;
  body: string;
}

interface Send {
  method: 'POST';
  headers: Record<string, string>;
  body: string;
}

function requestOnce(url: URL, address: string, opts: Required<Pick<SafeFetchOptions, 'timeoutMs' | 'maxBytes'>>, send?: Send): Promise<OneResponse> {
  return new Promise((resolve, reject) => {
    const lib = url.protocol === 'https:' ? https : http;
    // Connect to the address we already checked, whatever DNS says now.
    const lookup: LookupFunction = (_host, options, cb) => {
      const family = net.isIP(address);
      if (options && (options as { all?: boolean }).all) {
        (cb as unknown as (err: null, addrs: { address: string; family: number }[]) => void)(null, [{ address, family }]);
      } else cb(null, address, family);
    };
    const req = lib.request(
      url,
      {
        method: send?.method ?? 'GET',
        lookup,
        headers: send
          ? { ...send.headers, 'Content-Length': String(Buffer.byteLength(send.body)), 'Accept-Encoding': 'identity' }
          : { 'User-Agent': UA, Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.5', 'Accept-Encoding': 'identity' },
        timeout: opts.timeoutMs,
      },
      (res) => {
        const status = res.statusCode ?? 0;
        const contentType = String(res.headers['content-type'] ?? '');
        if (status >= 300 && status < 400 && res.headers.location) {
          res.resume();
          resolve({ status, location: res.headers.location, contentType, body: '' });
          return;
        }
        const declared = Number(res.headers['content-length'] ?? 0);
        if (declared > opts.maxBytes) {
          res.destroy();
          reject(new FetchBlocked('too_large'));
          return;
        }
        const chunks: Buffer[] = [];
        let size = 0;
        res.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > opts.maxBytes) {
            res.destroy();
            reject(new FetchBlocked('too_large'));
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => resolve({ status, contentType, body: Buffer.concat(chunks).toString('utf8') }));
        res.on('error', () => reject(new FetchBlocked('network')));
      },
    );
    const timer = setTimeout(() => req.destroy(new FetchBlocked('timeout')), opts.timeoutMs);
    req.on('timeout', () => req.destroy(new FetchBlocked('timeout')));
    req.on('error', (e) => reject(e instanceof FetchBlocked ? e : new FetchBlocked('network', e.message)));
    req.on('close', () => clearTimeout(timer));
    req.end(send?.body);
  });
}

/** Fetch an HTML page (or a sitemap) from one of the merchant's websites. Throws FetchBlocked. */
export async function fetchMerchantPage(rawUrl: string, opts: SafeFetchOptions): Promise<FetchedPage> {
  const limits = { timeoutMs: opts.timeoutMs ?? 6000, maxBytes: opts.maxBytes ?? 2 * 1024 * 1024 };
  const maxRedirects = opts.maxRedirects ?? 3;
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new FetchBlocked('bad_url');
  }

  for (let hop = 0; ; hop++) {
    if (url.username || url.password) throw new FetchBlocked('bad_url');
    if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new FetchBlocked('bad_url');
    if (url.protocol === 'http:' && !(opts.allowPrivate && LOCAL.has(url.hostname))) throw new FetchBlocked('insecure');
    if (!onAllowedSite(url, opts.allowedOrigins)) throw new FetchBlocked('not_allowed_domain');

    // Try each checked address in turn (IPv6 then IPv4, say) if a connection is refused.
    const addresses = await checkedAddresses(url.hostname, opts);
    let res: OneResponse | null = null;
    for (const [i, address] of addresses.entries()) {
      try {
        res = await requestOnce(url, address, limits);
        break;
      } catch (e) {
        const last = i === addresses.length - 1;
        if (last || !(e instanceof FetchBlocked) || e.reason !== 'network') throw e;
      }
    }
    if (!res) throw new FetchBlocked('network');

    if (res.location) {
      if (hop >= maxRedirects) throw new FetchBlocked('too_many_redirects');
      try {
        url = new URL(res.location, url);
      } catch {
        throw new FetchBlocked('bad_url');
      }
      continue;
    }
    if (res.status < 200 || res.status >= 300) throw new FetchBlocked('http_error', `The page answered ${res.status}`);
    const wanted = opts.kind === 'xml' ? /xml/i : /text\/html|application\/xhtml\+xml/i;
    if (!wanted.test(res.contentType)) throw new FetchBlocked('not_html');
    return { url: url.toString(), html: res.body };
  }
}

// ---------------------------------------------------------------- posting (merchant webhooks)

export interface PostOptions {
  /** development only: allow http://localhost and private addresses (a test server on your machine) */
  allowPrivate?: boolean;
  timeoutMs?: number;
  /** for tests: replace DNS */
  resolve?: (host: string) => Promise<string[]>;
}

export interface PostResult {
  status: number;
  /** the start of the answer, for the delivery log */
  body: string;
}

/**
 * POST a JSON body to a URL a merchant gave us (their webhook endpoint). The same protection as
 * fetching pages: https only, every address public, connect to the checked address. Redirects are
 * not followed: a 3xx comes back as the status. Throws FetchBlocked when nothing was sent.
 */
export async function postJson(rawUrl: string, body: string, headers: Record<string, string>, opts: PostOptions = {}): Promise<PostResult> {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new FetchBlocked('bad_url');
  }
  if (url.username || url.password) throw new FetchBlocked('bad_url');
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new FetchBlocked('bad_url');
  if (url.protocol === 'http:' && !(opts.allowPrivate && LOCAL.has(url.hostname))) throw new FetchBlocked('insecure');
  const addresses = await checkedAddresses(url.hostname, { allowedOrigins: [], allowPrivate: opts.allowPrivate, resolve: opts.resolve });
  const limits = { timeoutMs: opts.timeoutMs ?? 10_000, maxBytes: 64 * 1024 };
  const send: Send = { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body };
  for (const [i, address] of addresses.entries()) {
    try {
      const res = await requestOnce(url, address, limits, send);
      return { status: res.status, body: res.body.slice(0, 500) };
    } catch (e) {
      const last = i === addresses.length - 1;
      // the answer was too big: it still arrived, the size only matters for pages
      if (e instanceof FetchBlocked && e.reason === 'too_large') return { status: 200, body: '' };
      if (last || !(e instanceof FetchBlocked) || e.reason !== 'network') throw e;
    }
  }
  throw new FetchBlocked('network');
}
```
