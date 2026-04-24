# Open Brain Local Docker — Architecture & Decision Log

## What This Is

A local Docker adaptation of the stock Open Brain (OB1) MCP server. The goal is a
self-contained personal knowledge capture system with no cloud dependencies, suitable
for work content under corporate data privacy constraints.

---

## What We Changed From Stock OB1 and Why

### 1. No Supabase (cloud → local Postgres)

**Stock OB1:** Supabase cloud hosts both the database (Postgres + pgvector) and the
MCP server runtime (Supabase Edge Functions / Deno).

**Our version:** `pgvector/pgvector:pg16` Docker container. Same schema, same SQL
functions (`match_thoughts`, `upsert_thought`), same everything — just running locally.

**Why:** Work content cannot go to arbitrary cloud services. Supabase cloud is out.

---

### 2. No OpenRouter / OpenAI (cloud AI → local or AWS)

**Stock OB1:** OpenRouter proxies to OpenAI for:
- Embeddings: `text-embedding-3-small` → 1536-dim vectors
- Metadata extraction: `gpt-4o-mini`

**Our version (current target):** AWS Bedrock for both:
- Embeddings: `amazon.titan-embed-text-v2:0` → 1024-dim vectors
- Metadata extraction: `anthropic.claude-haiku-4-5-20251001`

**Why:** Same data privacy constraint. AWS Bedrock is already approved — data stays
within the corporate AWS account. IAM is already set up (profile: `ic-dev-refresh`,
region: `us-west-2`).

**Schema impact:** Vector dimension changed from 1536 → 1024. Both `01-schema.sql`
references updated accordingly.

**We also tried:** Ollama (local, fully offline) with `nomic-embed-text` (768-dim)
and `llama3.2` / `qwen2.5:0.5b`. This worked but was too slow on CPU (~12-16s per
embedding, ~30s+ for metadata extraction). Bedrock is the right answer — sub-second
latency and data stays in AWS.

---

### 3. MCP server runtime — Node.js (ported from Deno)

**Stock OB1:** Deno running in Supabase Edge Functions. Uses `@supabase/supabase-js`
for database access.

**Our version:** Node.js 22 running in a `node:22-alpine` container. Switched database
client from `@supabase/supabase-js` to `postgres` (postgres.js) for direct
Postgres access.

**Key fix made:** postgres.js requires `sql.json()` to pass JSONB parameters — plain
object passing silently stores `{}`. This was the metadata storage bug.

**Why we moved from Deno to Node.js:** The AWS SDK for JavaScript
(`@aws-sdk/client-bedrock-runtime`) is a Node.js SDK. It uses Node.js's `http2`
module which Deno does not fully implement — causing `Not implemented:
Http2Session.settings` at runtime. Node.js is the native target for the AWS SDK:
no shims, no workarounds, clean credential handling via `fromIni`.

**Runtime is inside Docker** — no Node.js installation required on the host machine.
The `node:22-alpine` image is pulled and built as part of `docker compose up`.

**Deno-isms removed in the port:**
- `Deno.env.get()` → `process.env`
- `Deno.serve()` → `@hono/node-server` (`serve()`)
- `NodeHttpHandler` shim → removed (not needed on Node.js)
- `duplex: "half"` request workaround → removed
- `deno.json` import map → standard `package.json`; TypeScript run via `tsx`

---

### 4. Credentials

AWS credentials (`ic-dev-refresh` profile) are temporary session tokens that rotate
automatically. The `~/.aws/credentials` file on the host is always current.

**Attempted approaches:**
- Copy credentials into `.env` — fails when tokens rotate
- Bind-mount `~/.aws` into container — works, but Git Bash path translation (`/root`
  → `C:/Program Files/Git/root`) requires `MSYS_NO_PATHCONV=1` for docker exec
  commands. The actual mount using a Windows absolute path
  (`C:\Users\tom.otvos\.aws`) works correctly inside the container.

**Confirmed working:** The credentials file is correctly mounted at `/root/.aws/` in
the container. The issue is not the mount — it is the AWS SDK's HTTP/2 dependency in
Deno.

---

## Current Stack

```
postgres (pgvector/pgvector:pg16)
  - Port 5432
  - Data volume: postgres-data
  - Init SQL: local-docker/init-db/01-schema.sql

mcp-server (node:22-alpine)
  - Port 3000
  - Source: local-docker/server/
  - Env: DATABASE_URL, MCP_ACCESS_KEY, AWS_REGION, AWS_PROFILE
  - Volume: C:\Users\tom.otvos\.aws → /root/.aws (read-only)
```

Ollama container was removed — Bedrock replaces it entirely.

---

## File Map

```
local-docker/
  docker-compose.yml       — 2-container stack (postgres + mcp-server)
  .env                     — POSTGRES_PASSWORD, MCP_ACCESS_KEY, AWS_PROFILE
  .env.example             — template (committed)
  timing-test.sh           — direct HTTP benchmark script (bash timing-test.sh)
  init-db/
    01-schema.sql          — thoughts table, indexes, match_thoughts, upsert_thought
  server/
    index.ts               — MCP server (Node.js)
    package.json           — npm dependencies
    Dockerfile             — node:22-alpine base
```

---

## How to Run Timing Tests

Timing is measured by calling `date +%s%3N` (milliseconds since epoch) immediately
before and after each MCP tool call, then subtracting. This is done from Claude Code
by interleaving `Bash` tool calls with MCP tool calls in the same response.

Example pattern:

```
1. Bash: date +%s%3N          → capture start timestamp
2. MCP:  capture_thought(...)  → capture call
3. Bash: date +%s%3N          → capture end / search start
4. MCP:  search_thoughts(...)  → search call
5. Bash: date +%s%3N          → search end timestamp
```

Elapsed = (end - start) / 1000 seconds.

**How to run:** From Git Bash in `local-docker/`:

```bash
bash timing-test.sh
```

The script does a warmup call then 3 capture + search pairs, printing elapsed ms for
each. This measures true server latency — not Claude Code round-trip time.

**Important:** Do not use `date +%s%3N` around MCP tool calls in Claude Code to
measure latency. That captures the full Claude Code transport round-trip and produces
wildly inflated numbers (20-60s). Always use the timing script for benchmarks.

---

**Ollama results (CPU only, warm, embedding-only capture — no metadata extraction):**

| Operation | Time |
|---|---|
| Capture (nomic-embed-text, 768-dim, no metadata) | ~12-16s |
| Search (nomic-embed-text) | ~12-15s |

No meaningful difference between Ollama in Docker vs Ollama native on Windows —
virtualization overhead was not the bottleneck. Pure CPU compute.

**Bedrock results (Node.js server, Titan V2 1024-dim + Claude Haiku metadata, warm):**

| Operation | Time |
|---|---|
| Capture (embedding + metadata extraction in parallel) | ~4s |
| Search (embedding only) | ~2.5s |

Bedrock capture includes both Titan V2 embedding AND Claude Haiku metadata extraction
running in parallel — yet still 3-4x faster than Ollama embedding alone on CPU.
Search is embedding-only in both cases, so the 2.5s vs 12-15s gap is pure
Bedrock-vs-CPU difference.

**Estimated self-contained Ollama result with metadata (never fully measured):**
Capture would have been ~40-50s (12-16s embedding + 30s metadata extraction
sequentially). This was why metadata extraction was decoupled from capture in the
Ollama configuration.

**Note on "cold" vs "warm":** First call after container start is slow (model loading).
Subsequent calls are the warm numbers above. Always run at least one throwaway call
before recording benchmark numbers.

---

## What Works Today

- Postgres + pgvector schema initializes correctly
- MCP server starts and serves all 5 tools
- Auth (`x-brain-key` header) works
- All 5 tools work correctly against Postgres:
  - `capture_thought` — stores content + metadata, updates embedding
  - `search_thoughts` — vector similarity search with threshold
  - `list_thoughts` — filtered recent thoughts
  - `thought_stats` — aggregated counts
  - `enrich_thoughts` — batch metadata extraction for untagged thoughts
- Claude Code MCP connection works (`claude mcp add --transport http --scope user`)
- Credential file mount works (Windows path required)

## What Does Not Work

- Nothing known. All blockers resolved by the Node.js port.
