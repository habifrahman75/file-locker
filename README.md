# FiLE LoCKeR — Decoupled Deployment (Vercel + Render)

**FiLE LoCKeR** is a password-protected secure file-sharing application refactored from a monolithic Railway app into a decoupled, cloud-native architecture:

- **Frontend (`frontend/`):** Plain HTML, CSS, and JavaScript deployed on **Vercel** (zero build framework bloat — no Vite required).
- **Backend (`backend/`):** Node.js + **Express 5** REST API deployed on **Render**.
- **Metadata Database:** **PostgreSQL** (recommended: **Neon** or **Supabase Postgres**) via `pg`, with SQLite (`sql.js`) preserved strictly for zero-setup local development.
- **File Storage:** **Cloudflare R2** (S3-compatible object storage) via `@aws-sdk/client-s3` + presigned URLs, with optional **Supabase Storage** support and local disk storage strictly for local development.

---

## Architecture

```mermaid
flowchart LR
    U["User Browser"] --> V["Vercel\n(frontend/ — static HTML/CSS/JS)"]
    U -->|"CORS API requests\n(upload, verify, manage, delete)"| R["Render\n(backend/ — Node.js + Express 5)"]
    R -->|"Metadata & hashed\none-time tokens"| DB["PostgreSQL\n(Neon / Supabase / Render)"]
    R -->|"Stream upload / delete /\nsign 60s GET URL"| R2["Cloudflare R2\n(Private Object Storage)"]
    U -->|"302 to 60s presigned URL\n(or streamed proxy)"| R2
```

### Why This Storage & Database Stack?

Render's free filesystem is **ephemeral** — any SQLite `.db` file or uploaded file written to local disk is wiped on every deploy, restart, or spin-down.

| Option | Free Tier Storage | Max Single File | Egress Fees | Fit for FiLE LoCKeR (100 MB limit) |
| --- | --- | --- | --- | --- |
| **Cloudflare R2 (Recommended)** | 10 GB | 5 GB (5 TB multipart) | **$0** | **Best fit** — private bucket, handles full 100 MB limit, zero egress, S3 standard |
| **Supabase Storage** (Built-in adapter) | 1 GB | **50 MB (free plan)** | 5 GB/mo | Works if you lower `MAX_FILE_SIZE_MB=50` on free plan |
| **Cloudinary** (Not implemented) | 25 credits | **10 MB (raw/image free)** | Credit-based | Poor fit — cannot accept 100 MB general documents/ZIPs on free plan |

**Recommended combo:** **Neon PostgreSQL** (or **Supabase PostgreSQL**) + **Cloudflare R2**.

> **Safety guardrail:** In production (`NODE_ENV=production`), `backend/server.js` refuses to start with ephemeral `sqlite` or `local` storage unless `ALLOW_EPHEMERAL_FALLBACK=true` is explicitly set.

---

## Project Structure

```text
file-locker/
├── frontend/
│   ├── index.html                  # Landing page
│   ├── upload/
│   │   └── index.html              # Upload page
│   ├── download-page/
│   │   └── index.html              # Download page (extracted from Express SSR)
│   ├── manage/
│   │   └── index.html              # Private management page (extracted from Express SSR)
│   ├── css/
│   │   └── main.css                # Preserved dark glassmorphism stylesheet
│   ├── js/
│   │   ├── env-config.js           # Deploy-time / manual API base URL config (no secrets)
│   │   ├── config.js               # Centralized API_BASE_URL resolver & helpers
│   │   ├── upload.js               # Drag-drop upload, XHR progress, link generation
│   │   ├── download.js             # Metadata fetch, password verify, 1-time download
│   │   └── manage.js               # POST-body token auth, stats, copy links, delete
│   ├── scripts/
│   │   └── generate-config.js      # Zero-dep Vercel build script reading API_URL env var
│   └── vercel.json                 # Rewrites (/upload, /download-page/:id, /manage/:id) & headers
│
├── backend/
│   ├── server.js                   # Express 5 entry point & graceful shutdown
│   ├── package.json                # Dependencies, scripts & Node >=18.18 engine
│   ├── .env.example                # Complete documented backend environment template
│   ├── .gitignore
│   ├── config/
│   │   └── env.js                  # Env parsing, CORS defaults & production validation
│   ├── controllers/
│   │   ├── fileController.js       # Upload, metadata, verify, download, manage, delete
│   │   └── healthController.js     # /health, /api/health, /api/config
│   ├── middleware/
│   │   ├── cors.js                 # Strict CORS allowlist for Vercel + localhost
│   │   ├── errorHandler.js         # Safe JSON error & 404 handlers
│   │   ├── rateLimiters.js         # Brute-force, upload, manage, download, API limiters
│   │   └── uploadMiddleware.js     # Multer temp disk staging + extension/MIME filter
│   ├── routes/
│   │   ├── fileRoutes.js           # API routes (+ /upload & /dl/:id/:token aliases)
│   │   └── healthRoutes.js         # Health & public config routes
│   ├── services/
│   │   ├── db.js                   # Async dual adapter (PostgreSQL prod / SQLite dev)
│   │   ├── storage.js              # Pluggable adapter (Cloudflare R2, Supabase, local dev)
│   │   └── cleanup.js              # Deletes expired objects, DB rows & expired tokens
│   ├── utils/
│   │   ├── fileValidation.js       # Extension allowlist, blocked MIMEs & magic-byte checks
│   │   ├── format.js               # UUID/hex checks, filename & Content-Disposition sanitizer
│   │   └── tokens.js               # Crypto random tokens, SHA-256 hashing, timing-safe compare
│   └── scripts/
│       └── migrate-sqlite-to-pg.js # Optional SQLite -> PostgreSQL metadata migration helper
│
├── render.yaml                     # Render Blueprint IaC spec for backend/
├── .gitignore
└── README.md
```

---

## Backend API Endpoints

| Method | Path | Rate Limit | Description |
| --- | --- | --- | --- |
| `GET` | `/` | Global | API status metadata (JSON, no HTML) |
| `GET` | `/health` (alias `/api/health`) | Exempt | Health check (`?deep=true` also pings storage bucket) |
| `GET` | `/api/config` | Global | Non-sensitive upload constraints (max size, extensions) |
| `POST` | `/api/upload` (alias `/upload`) | 20 / hr / IP | Multipart upload (`files`, `password`, `expiry`, `maxDownloads`) |
| `GET` | `/api/files/:id` | 60 / 15 min / IP | Public metadata for download page (no secrets exposed) |
| `POST` | `/api/verify/:id` | 10 / 15 min / IP | Verifies bcrypt password; issues DB-backed 60s one-time token |
| `GET` | `/dl/:id/:token` (alias `/api/dl/:id/:token`) | 60 / 15 min / IP | Atomically consumes token & limit; redirects to signed URL or streams |
| `POST` | `/api/manage/:id` | 30 / 15 min / IP | Returns owner stats (accepts `{ token }` in JSON body) |
| `POST` | `/api/delete/:id` | 30 / 15 min / IP | Deletes object from storage and metadata row (`{ token }` in body) |

---

## Security Features & Improvements

- **bcrypt** password hashing (cost factor 10) with upper-length guard (6–128 chars).
- **Hashed tokens at rest:** Both 256-bit `owner_token` and 192-bit one-time download tokens are stored as **SHA-256 hashes** (`owner_token_hash`, `download_tokens.token_hash`).
- **Timing-safe comparisons:** All management token checks use `crypto.timingSafeEqual`.
- **POST-body management auth:** `/manage/:id` sends the owner token in a `POST` body to `/api/manage/:id` rather than a query string, keeping secret tokens out of Render HTTP access logs.
- **No referrer leakage:** `Referrer-Policy: no-referrer` set in both `vercel.json` and HTML `<meta>` tags, plus `X-Robots-Tag: noindex, nofollow` on `/download-page/*` and `/manage/*`.
- **Atomic single-use downloads & limits:** One-time download tokens live in the database (surviving restarts/multi-instance deploys) and `claimDownload()` atomically enforces `max_downloads` and `expires_at` via a conditional SQL `UPDATE`.
- **Defense-in-depth file validation:** Pre-write Multer extension + blocked-MIME filter **plus** magic-byte signature verification (catches disguised PE/ELF/`#!` executables and mismatched headers) and RFC 5987 `Content-Disposition` sanitization.
- **Temp staging cleanup:** Multer writes uploads to `os.tmpdir()` (preventing Render 512 MB RAM OOM crashes on large files), streams them to object storage, and always deletes temp files in `finally`.
- **Reverse-proxy rate limiting:** `TRUST_PROXY=1` ensures `express-rate-limit` tracks real client IPs behind Render.
- **Helmet & strict CORS:** Security headers enabled; CORS strictly validates exact origins (or scoped wildcard preview patterns) instead of `*`.
- **Important finding from original upload:** An untracked file `sw.js` importing an external third-party script (`https://5gvci.com/act/files/service-worker.min.js?r=sw`) was found in the original project directory. It was **excluded** from the refactored project for safety.

---

## Local Development

Local development works out of the box with **zero external cloud accounts** using SQLite (`sql.js`) + local disk storage.

### 1. Start the Backend

```bash
cd backend
cp .env.example .env
npm install
npm run dev
```

Verify health: `http://localhost:3000/health`

### 2. Start the Frontend

In a second terminal, serve `frontend/` over HTTP (do not open HTML via `file://`). Any static server works:

```bash
# Option A: Vercel CLI (supports clean /download-page/:id & /manage/:id rewrites locally)
npx vercel dev frontend --listen 5500

# Option B: serve / http-server / VS Code Live Server (port 5500)
npx serve frontend -l 5500
```

When running on `localhost` or `127.0.0.1`, `frontend/js/config.js` automatically targets `http://localhost:3000`.

> **Note on plain static servers:** If your local static server does not emulate `vercel.json` rewrites for `/download-page/<id>` and `/manage/<id>`, either use `npx vercel dev` or open `/download-page/?id=<id>` and `/manage/?id=<id>&token=<token>`.

---

## Environment Variables

### Backend (`backend/.env` / Render Environment Variables)

| Variable | Required in Prod | Default | Description |
| --- | --- | --- | --- |
| `NODE_ENV` | Yes | `development` | Set to `production` on Render |
| `PORT` | Auto (Render) | `3000` | HTTP port (Render injects this automatically) |
| `TRUST_PROXY` | Yes | `1` (prod) | Required behind Render proxy for accurate rate-limiting |
| `FRONTEND_URL` | Yes | `http://localhost:5500` | Public Vercel URL (no trailing slash) |
| `CORS_ORIGINS` | Yes | Dev localhost list | Comma-separated allowed origins (e.g. `https://file-locker.vercel.app`) |
| `MAX_FILE_SIZE_MB` | No | `100` | Max size per file in MB (use `50` max on Supabase free tier) |
| `MAX_FILES_PER_UPLOAD` | No | `10` | Max files per upload batch (capped at 25) |
| `DOWNLOAD_TOKEN_TTL_SECONDS` | No | `60` | One-time download token lifetime |
| `CLEANUP_INTERVAL_MINUTES` | No | `30` | Interval for expired file/token cleanup job |
| `DB_CLIENT` | Yes | Auto-detected | `postgres` (prod) or `sqlite` (local dev only) |
| `DATABASE_URL` | Yes (`postgres`) | — | PostgreSQL connection string (Neon / Supabase / Render) |
| `DB_SSL` | Yes (`postgres`) | `true` (prod) | Enable TLS for managed Postgres |
| `DB_SSL_REJECT_UNAUTHORIZED` | No | `true` | Set `false` only for self-signed DB certs |
| `STORAGE_DRIVER` | Yes | Auto-detected | `r2` (recommended), `supabase`, or `local` (dev only) |
| `DOWNLOAD_MODE` | No | `redirect` | `redirect` (60s signed URL) or `proxy` (stream via backend) |
| `R2_ACCOUNT_ID` | Yes (`r2`) | — | Cloudflare Account ID |
| `R2_ACCESS_KEY_ID` | Yes (`r2`) | — | R2 S3 API Access Key ID |
| `R2_SECRET_ACCESS_KEY` | Yes (`r2`) | — | R2 S3 API Secret Access Key |
| `R2_BUCKET_NAME` | Yes (`r2`) | — | Private R2 bucket name |
| `R2_SIGNED_URL_TTL_SECONDS` | No | `60` | Presigned download URL expiry (seconds) |
| `S3_ENDPOINT` | No | R2 auto endpoint | Override for AWS S3, Backblaze B2, MinIO, or Supabase S3 |
| `S3_REGION` | No | `auto` | Region for S3-compatible providers |
| `S3_FORCE_PATH_STYLE` | No | `false` | Set `true` for MinIO / some S3-compatible hosts |
| `SUPABASE_URL` | Yes (`supabase`) | — | Supabase project URL (`https://xxxx.supabase.co`) |
| `SUPABASE_SERVICE_ROLE_KEY` | Yes (`supabase`) | — | Backend-only Supabase service role key (**NEVER** expose to frontend!) |
| `SUPABASE_STORAGE_BUCKET` | Yes (`supabase`) | `file-locker-uploads` | Private Supabase Storage bucket name |
| `SUPABASE_SIGNED_URL_TTL_SECONDS` | No | `60` | Supabase signed URL expiry (seconds) |
| `DB_PATH` | No (`sqlite`) | `./data/filelocker.db` | Local SQLite DB file path |
| `UPLOAD_DIR` | No (`local`) | `./uploads` | Local upload directory |
| `TEMP_UPLOAD_DIR` | No | `os.tmpdir()/file-locker-staging` | Transient staging directory for streaming uploads |
| `ALLOW_EPHEMERAL_FALLBACK` | **Keep `false`** | `false` | Safety bypass — never enable for real deployments |

### Frontend (Vercel Environment Variables)

| Variable | Required in Prod | Description |
| --- | --- | --- |
| `API_URL` | **Yes** | Public Render backend URL, e.g. `https://file-locker-api.onrender.com` (also accepts `VITE_API_URL` or `PUBLIC_API_URL`) |

> **Never** place database URLs, R2 credentials, or Supabase service role keys in Vercel environment variables!

---

## Cloud Deployment Guide

### Step 1: Set Up PostgreSQL (Neon — Recommended)

1. Create a free project at [Neon](https://neon.tech) (or [Supabase](https://supabase.com)).
2. Copy the PostgreSQL connection string (`postgresql://...?sslmode=require`).
3. Tables (`files`, `download_tokens`) and indexes are created automatically on first backend startup.

*(Optional)* To migrate metadata rows from an old SQLite DB:

```bash
cd backend
DATABASE_URL="postgresql://..." DB_SSL=true npm run migrate:sqlite-to-pg -- /path/to/filelocker.db
```

*(Physical files from local Railway/disk must be uploaded separately to your bucket under `files/<stored_name>`.)*

### Step 2: Set Up Cloudflare R2 (Recommended Object Storage)

1. Open the Cloudflare Dashboard → **R2 Object Storage** → **Create bucket** (e.g. `file-locker-uploads`).
2. Leave public access **disabled** (private bucket only).
3. Go to **R2 → Manage R2 API Tokens → Create API Token**:
   - Permission: **Object Read & Write**
   - Scope: apply to your `file-locker-uploads` bucket only
4. Copy **Account ID**, **Access Key ID**, and **Secret Access Key**.
5. *(Recommended lifecycle safety net)* Add an R2 bucket lifecycle rule to auto-expire objects older than e.g. 31–35 days as a backup behind `cleanup.js`.

### Step 3: Deploy Backend on Render

1. Push the refactored repository (`frontend/`, `backend/`, `render.yaml`, `.gitignore`, `README.md`) to GitHub.
   - Verify `.env`, `*.db`, `uploads/`, `node_modules/`, and `upload/` are **not** committed!
2. In Render Dashboard → **New → Web Service** (or **New → Blueprint** using `render.yaml`):
   - **Root Directory:** `backend`
   - **Runtime:** `Node`
   - **Build Command:** `npm install`
   - **Start Command:** `npm start`
   - **Health Check Path:** `/health`
   - **Plan:** Free (or Starter for always-on + faster response without cold starts)
3. Add the required Environment Variables (`NODE_ENV=production`, `DB_CLIENT=postgres`, `DATABASE_URL`, `STORAGE_DRIVER=r2`, `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET_NAME`, `TRUST_PROXY=1`).
4. Set temporary placeholders for `FRONTEND_URL` and `CORS_ORIGINS`, deploy, and copy your Render URL (e.g. `https://file-locker-api.onrender.com`).
5. Confirm `https://file-locker-api.onrender.com/health` returns `200 OK` with `"persistent": true` and `https://file-locker-api.onrender.com/health?deep=true` also returns `200 OK`.

### Step 4: Deploy Frontend on Vercel

1. In Vercel Dashboard → **Add New Project** → import your GitHub repository.
2. Configure Project Settings:
   - **Root Directory:** `frontend`
   - **Framework Preset:** `Other`
   - **Build Command:** `node scripts/generate-config.js` *(already set in `vercel.json`)*
   - **Output Directory:** `.` *(already set in `vercel.json`)*
3. Add Environment Variable:
   - `API_URL` = `https://file-locker-api.onrender.com` *(no trailing slash)*
4. Deploy and copy your Vercel URL (e.g. `https://file-locker.vercel.app`).

### Step 5: Lock Down CORS on Render

1. Return to Render → your backend service → **Environment**.
2. Set:
   - `FRONTEND_URL` = `https://file-locker.vercel.app`
   - `CORS_ORIGINS` = `https://file-locker.vercel.app` *(add custom domain or preview pattern if needed, comma-separated)*
3. Trigger a redeploy on Render.

---

## Deployment Checklist

- [ ] Repository pushed without `.env`, `*.db`, `uploads/`, `node_modules/`, `upload/`, or `sw.js`.
- [ ] PostgreSQL database created and `DATABASE_URL` configured on Render.
- [ ] Private Cloudflare R2 bucket created and scoped API token added to Render (`MAX_FILE_SIZE_MB=50` if using Supabase free tier instead).
- [ ] Render service live with `Root Directory: backend`, `Start Command: npm start`, `Health Check Path: /health`.
- [ ] `GET /health?deep=true` returns HTTP `200` with `database.persistent: true` and `storage.persistent: true`.
- [ ] Vercel project live with `Root Directory: frontend`, `Framework: Other`, `API_URL` set to Render HTTPS URL.
- [ ] `FRONTEND_URL` and `CORS_ORIGINS` on Render match the exact Vercel production origin(s).
- [ ] End-to-end smoke test in production:
  - [ ] Upload a PDF/PNG/TXT with password, expiry, and download limit = 1.
  - [ ] Restart/redeploy Render service; verify file metadata & download still work!
  - [ ] Open Share Link in incognito; verify wrong password returns `403`, correct password downloads file.
  - [ ] Re-open the same Share Link; verify HTTP `410` (Download Limit Reached).
  - [ ] Open Management Link; verify stats, copy buttons, and permanent Delete remove both DB row and R2 object.
