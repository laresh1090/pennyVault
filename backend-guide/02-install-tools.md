# 02. Install the tools

You need: Node.js, Git, PostgreSQL, Redis, a code editor, and (later) a Paystack account and a
Resend account. Instructions are given for **Windows** (what the project is developed on) and
for **macOS / Linux**.

> **Terminal words.** "Terminal" means PowerShell or Git Bash on Windows, and Terminal on macOS.
> Lines starting with `$` or shown in code blocks are commands: type them without the `$`.

---

## 1. Node.js (version 22 or newer)

Node runs our TypeScript code. The project is developed on Node 24 and needs at least Node 22.

**Windows**
1. Go to https://nodejs.org and download the **LTS** installer (.msi).
2. Run it. Keep the defaults. Tick "Automatically install the necessary tools" if offered
   (needed to build `argon2` if a ready-made build is missing).
3. Close and reopen your terminal.

**macOS**: `brew install node@22` (install Homebrew first from https://brew.sh), or use the
installer from nodejs.org.

**Linux (Ubuntu)**: use NodeSource or `nvm`:
```bash
curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.1/install.sh | bash
nvm install 22
```

**Check**
```bash
node -v    # v22.x or newer
npm -v     # 10.x or newer
```

## 2. Git

**Windows**: https://git-scm.com/download/win. Keep defaults; this also installs **Git Bash**,
a Linux-style terminal that works with every command in this guide.
**macOS**: `xcode-select --install`. **Linux**: `sudo apt install git`.

**Check**: `git --version`

## 3. PostgreSQL (version 16 or newer)

PostgreSQL ("Postgres") is the permanent database. You have three choices. Pick **one**.

### Option A: install Postgres directly (recommended on Windows)

**Windows**
1. Download the installer from https://www.postgresql.org/download/windows/ (EDB installer).
2. During setup:
   - Set a password for the `postgres` superuser. **Write it down.**
   - Port: keep **5432**.
   - You can untick Stack Builder.
3. After install, open **SQL Shell (psql)** from the Start menu. Press Enter to accept the
   defaults for server, database, port and username, then type your `postgres` password.
4. Create the PennyVault user and database. Type these lines one by one:
   ```sql
   CREATE USER pv WITH PASSWORD 'pv' CREATEDB;
   CREATE DATABASE pennyvault OWNER pv;
   \q
   ```
   `CREATEDB` matters: the integration tests create a second database called
   `pennyvault_test`, and Prisma needs a temporary "shadow" database when making migrations.

**macOS**
```bash
brew install postgresql@16
brew services start postgresql@16
psql postgres -c "CREATE USER pv WITH PASSWORD 'pv' CREATEDB;"
psql postgres -c "CREATE DATABASE pennyvault OWNER pv;"
```

**Linux (Ubuntu)**
```bash
sudo apt install postgresql
sudo -u postgres psql -c "CREATE USER pv WITH PASSWORD 'pv' CREATEDB;"
sudo -u postgres psql -c "CREATE DATABASE pennyvault OWNER pv;"
```

Your connection URL is then:
```
postgresql://pv:pv@localhost:5432/pennyvault
```
Format: `postgresql://USER:PASSWORD@HOST:PORT/DATABASE`.

> The password `pv` is fine on your own laptop only. Production uses a long random password
> (chapter 23).

### Option B: Docker

If you have **Docker Desktop**, the project already has `backend/docker-compose.yml`, which
starts Postgres 16 **and** Redis 7:
```bash
cd project/backend
docker compose up -d       # start in the background
docker compose ps          # both should say "running"
docker compose down        # stop (data is kept in a volume)
```
It creates user `pv`, password `pv`, database `pennyvault`, the same as Option A.

### Option C: a free cloud database (Neon)

1. Sign up at https://neon.tech and create a project.
2. Copy the connection string (it looks like
   `postgresql://user:pass@ep-xxx.eu-central-1.aws.neon.tech/neondb?sslmode=require`).
3. Use it as `DATABASE_URL`. For the tests, create a second database whose name ends in
   `_test`, and set `TEST_DATABASE_URL` to it (chapter 19).

**Check (any option)**
```bash
psql "postgresql://pv:pv@localhost:5432/pennyvault" -c "SELECT version();"
```
You should see a line starting with `PostgreSQL 16` (or newer). On Windows, `psql` is in
`C:\Program Files\PostgreSQL\<version>\bin`. Add that folder to your PATH, or use the SQL Shell.

**Optional GUI tools**: pgAdmin (comes with the Windows installer), TablePlus, DBeaver, or
`npx prisma studio`, which opens a web page showing every table (chapter 04).

## 4. Redis

Redis keeps short-lived data: login sessions, rate-limit counters, one-time codes, and progress
of website imports.

> **Shortcut for day one:** you can leave `REDIS_URL` empty in `.env` while developing. The API
> then uses an in-memory imitation (`ioredis-mock`). Everything works, but sessions disappear
> whenever the dev server restarts, so you will have to sign in again. Production **must** have
> real Redis; the config check refuses to start without it.

**Windows**: Redis does not officially support Windows. Use **Memurai** (a Redis-compatible
server for Windows, free developer edition):
1. Download from https://www.memurai.com/get-memurai and install. Keep port **6379**.
2. It installs as a Windows service and starts automatically.
3. Check: `memurai-cli ping` should answer `PONG` (it is in `C:\Program Files\Memurai\`).

Alternatives on Windows: Docker (Option B above), or WSL with `sudo apt install redis-server`.

**macOS**: `brew install redis && brew services start redis`
**Linux**: `sudo apt install redis-server && sudo systemctl enable --now redis-server`

Your URL is then `redis://localhost:6379`.

**Check**: `redis-cli ping` (or `memurai-cli ping`) answers `PONG`.

## 5. Code editor

Install **Visual Studio Code** (https://code.visualstudio.com) and these extensions:

| Extension | Why |
|---|---|
| **Prisma** (Prisma.prisma) | Colours and formats `schema.prisma`, shows errors |
| **ESLint** | Shows code problems as you type |
| **Vitest** (optional) | Run single tests from the editor |
| **REST Client** or **Thunder Client** (optional) | Send requests to the API by hand |

## 6. Accounts you will need (free)

You can build and test everything **without** these by using mock mode (chapter 03). You need
them before testing real payments and real emails.

### Paystack (payments)

1. Sign up at https://dashboard.paystack.com/#/signup.
2. You start in **Test Mode** (toggle at the top of the dashboard). Test mode never moves real
   money.
3. Go to **Settings → API Keys & Webhooks**. Copy the **Test Secret Key**: it starts with
   `sk_test_`. This goes in `PAYSTACK_SECRET_KEY_TEST`.
4. **Never** put a secret key in frontend code, in Git, or in a chat message. The `pk_test_`
   public key is not needed by our backend.
5. The live key (`sk_live_`) only becomes available after Paystack approves the business.
   Leave `PAYSTACK_SECRET_KEY_LIVE` empty until then.

Test cards for later (from Paystack's docs): card `4084 0840 8408 4081`, any future expiry
date, CVV `408`, PIN `0000`, OTP `123456`.

### Resend (emails)

1. Sign up at https://resend.com.
2. Create an API key (starts with `re_`). This goes in `RESEND_API_KEY`.
3. To send from your own address (for example `noreply@pennyvault.com`) you must verify the
   domain in Resend (add the DNS records it shows). Until then you can only send to your own
   email address, from `onboarding@resend.dev`.

Without a key, every email is printed in the API terminal instead (with the link or code you
need), which is the normal way to develop.

## 7. Get the code

```bash
git clone https://github.com/laresh1090/pennyVault.git
cd pennyVault/project
```
The folder layout is:
```
project/
├── backend/       ← this guide
├── frontend/      Next.js dashboard + checkout
├── widget/        pv.js
└── demo-shop/     test shop
```

If you are building **from scratch** to learn, create an empty `project/backend` folder instead
and follow chapter 03. Use the appendix listings to copy each file.

## Check

All of these should work before chapter 03:

```bash
node -v                 # v22+
git --version
psql "postgresql://pv:pv@localhost:5432/pennyvault" -c "select 1"
redis-cli ping          # PONG  (or memurai-cli ping; or skip and leave REDIS_URL empty)
```
