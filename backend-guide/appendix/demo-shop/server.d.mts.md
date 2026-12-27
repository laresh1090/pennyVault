# demo-shop/server.d.mts

Copy this file to `project/demo-shop/server.d.mts`. 22 lines. Generated from the real code: do not edit here.

```ts
import type { Server } from 'node:http';

export interface DemoShopState {
  key: string;
  api: string;
  widget: string;
  /** price overrides in naira: "slug" or "slug:variantId" */
  prices: Record<string, number>;
  origin?: string;
}

export interface DemoShop {
  server: Server;
  origin: string;
  state: DemoShopState;
  close(): Promise<void>;
}

export const PRODUCTS: Array<{ slug: string; name: string; sku?: string; price?: number; kind: string; variants?: Array<{ id: string; name: string; sku: string; price: number }> }>;

export function startDemoShop(options?: { port?: number; host?: string; state?: Partial<DemoShopState>; persist?: boolean }): Promise<DemoShop>;
```
