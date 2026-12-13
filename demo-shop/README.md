# Kasa Home & Solar (demo shop)

A pretend online shop for trying the PennyVault widget the way a merchant and their shoppers would.
No dependencies.

```bash
cd demo-shop
npm start            # http://localhost:5600 (5500 is often taken by VS Code Live Server)
```

1. In the PennyVault dashboard: **Settings → Integration → Your websites**, add `http://localhost:5600`.
2. Open http://localhost:5600/admin, paste your **public key** (`pk_test_...`) and save.
3. Build the widget once (`cd widget && npm install && npm run build`) so `http://localhost:3000/v1/pv.js` exists.
4. Open the product pages. Each one publishes its product differently (see the blue box on each page).
5. In PennyVault → **Products → Needs review**, approve the items the widget found.

Use **Shop admin → Prices** to change a price and watch PennyVault follow it (a drop of more than 25%
waits for approval). Settings are saved in `state.json` (not in git).

The API's integration tests start this shop on a random port (`startDemoShop` in `server.mjs`).
