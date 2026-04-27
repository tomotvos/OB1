import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPTransport } from "@hono/mcp";
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { z } from "zod";
import postgres from "postgres";
import { BedrockRuntimeClient, InvokeModelCommand } from "@aws-sdk/client-bedrock-runtime";
import { fromIni } from "@aws-sdk/credential-provider-ini";

const DATABASE_URL = process.env.DATABASE_URL!;
const MCP_ACCESS_KEY = process.env.MCP_ACCESS_KEY!;
const PORT = parseInt(process.env.PORT || "3000");
const AWS_REGION = process.env.AWS_REGION || "us-west-2";
const AWS_PROFILE = process.env.AWS_PROFILE || "default";

const sql = postgres(DATABASE_URL);

// SDK memoizes credentials until `expiration` passes. STS tokens from the
// bind-mounted ~/.aws rotate every ~59 min with only ~1 min overlap before
// the old token expires. A 60s TTL ensures the SDK re-reads the credentials
// file frequently enough to pick up the new token within that window.
const CRED_TTL_MS = 60_000;
const bedrock = new BedrockRuntimeClient({
  region: AWS_REGION,
  credentials: async () => {
    const creds = await fromIni({ profile: AWS_PROFILE })();
    return { ...creds, expiration: new Date(Date.now() + CRED_TTL_MS) };
  },
});

function parseMeta(raw: unknown): Record<string, unknown> {
  if (!raw) return {};
  if (typeof raw === "string") { try { return JSON.parse(raw); } catch { return {}; } }
  return raw as Record<string, unknown>;
}

async function getEmbedding(text: string): Promise<number[]> {
  const cmd = new InvokeModelCommand({
    modelId: "amazon.titan-embed-text-v2:0",
    contentType: "application/json",
    accept: "application/json",
    body: JSON.stringify({ inputText: text, dimensions: 1024, normalize: true }),
  });
  const resp = await bedrock.send(cmd);
  const body = JSON.parse(new TextDecoder().decode(resp.body));
  return body.embedding;
}

async function extractMetadata(text: string): Promise<Record<string, unknown>> {
  const cmd = new InvokeModelCommand({
    modelId: "us.anthropic.claude-haiku-4-5-20251001-v1:0",
    contentType: "application/json",
    accept: "application/json",
    body: JSON.stringify({
      anthropic_version: "bedrock-2023-05-31",
      max_tokens: 512,
      messages: [{
        role: "user",
        content: `Extract metadata from the following thought and return a JSON object with these fields:
- "people": array of people mentioned (empty if none)
- "action_items": array of implied to-dos (empty if none)
- "dates_mentioned": array of dates YYYY-MM-DD (empty if none)
- "topics": array of 1-3 short topic tags (always at least one)
- "type": one of "observation", "task", "idea", "reference", "person_note"
Only extract what's explicitly there. Return only the JSON object, nothing else.

Thought: ${text}`,
      }],
    }),
  });
  const resp = await bedrock.send(cmd);
  const body = JSON.parse(new TextDecoder().decode(resp.body));
  try {
    const match = body.content[0].text.match(/\{[\s\S]*\}/);
    return match ? JSON.parse(match[0]) : { topics: ["uncategorized"], type: "observation" };
  } catch {
    return { topics: ["uncategorized"], type: "observation" };
  }
}

// --- MCP Server Setup ---

const server = new McpServer({ name: "open-brain", version: "1.0.0" });

server.registerTool(
  "search_thoughts",
  {
    title: "Search Thoughts",
    description: "Search captured thoughts by meaning. Use this when the user asks about a topic, person, or idea they've previously captured.",
    inputSchema: {
      query: z.string().describe("What to search for"),
      limit: z.number().optional().default(10),
      threshold: z.number().optional().default(0.25),
    },
  },
  async ({ query, limit, threshold }) => {
    try {
      const qEmb = await getEmbedding(query);
      const vecStr = `[${qEmb.join(",")}]`;
      const rows = await sql<{ content: string; metadata: Record<string, unknown>; similarity: number; created_at: string }[]>`
        select content, metadata, similarity, created_at
        from match_thoughts(${vecStr}::vector, ${threshold}, ${limit}, '{}'::jsonb)
      `;
      if (!rows.length) return { content: [{ type: "text" as const, text: `No thoughts found matching "${query}".` }] };
      const results = rows.map((t, i) => {
        const m = parseMeta(t.metadata);
        const parts = [
          `--- Result ${i + 1} (${(t.similarity * 100).toFixed(1)}% match) ---`,
          `Captured: ${new Date(t.created_at).toLocaleDateString()}`,
          `Type: ${m.type || "unknown"}`,
        ];
        if (Array.isArray(m.topics) && m.topics.length) parts.push(`Topics: ${(m.topics as string[]).join(", ")}`);
        if (Array.isArray(m.people) && m.people.length) parts.push(`People: ${(m.people as string[]).join(", ")}`);
        if (Array.isArray(m.action_items) && m.action_items.length) parts.push(`Actions: ${(m.action_items as string[]).join("; ")}`);
        parts.push(`\n${t.content}`);
        return parts.join("\n");
      });
      return { content: [{ type: "text" as const, text: `Found ${rows.length} thought(s):\n\n${results.join("\n\n")}` }] };
    } catch (err: unknown) {
      return { content: [{ type: "text" as const, text: `Error: ${(err as Error).message}` }], isError: true };
    }
  }
);

server.registerTool(
  "list_thoughts",
  {
    title: "List Recent Thoughts",
    description: "List recently captured thoughts with optional filters by type, topic, person, or time range.",
    inputSchema: {
      limit: z.number().optional().default(10),
      type: z.string().optional().describe("Filter by type: observation, task, idea, reference, person_note"),
      topic: z.string().optional().describe("Filter by topic tag"),
      person: z.string().optional().describe("Filter by person mentioned"),
      days: z.number().optional().describe("Only thoughts from the last N days"),
    },
  },
  async ({ limit, type, topic, person, days }) => {
    try {
      const rows = await sql<{ content: string; metadata: Record<string, unknown>; created_at: string }[]>`
        select content, metadata, created_at from thoughts
        where true
          ${type ? sql`and metadata @> ${JSON.stringify({ type })}::jsonb` : sql``}
          ${topic ? sql`and metadata @> ${JSON.stringify({ topics: [topic] })}::jsonb` : sql``}
          ${person ? sql`and metadata @> ${JSON.stringify({ people: [person] })}::jsonb` : sql``}
          ${days ? sql`and created_at >= now() - ${`${days} days`}::interval` : sql``}
        order by created_at desc limit ${limit}
      `;
      if (!rows.length) return { content: [{ type: "text" as const, text: "No thoughts found." }] };
      const results = rows.map((t, i) => {
        const m = parseMeta(t.metadata);
        const tags = Array.isArray(m.topics) ? (m.topics as string[]).join(", ") : "";
        return `${i + 1}. [${new Date(t.created_at).toLocaleDateString()}] (${m.type || "??"}${tags ? " - " + tags : ""})\n   ${t.content}`;
      });
      return { content: [{ type: "text" as const, text: `${rows.length} recent thought(s):\n\n${results.join("\n\n")}` }] };
    } catch (err: unknown) {
      return { content: [{ type: "text" as const, text: `Error: ${(err as Error).message}` }], isError: true };
    }
  }
);

server.registerTool(
  "thought_stats",
  {
    title: "Thought Statistics",
    description: "Get a summary of all captured thoughts: totals, types, top topics, and people.",
    inputSchema: {},
  },
  async () => {
    try {
      const [{ count }] = await sql<{ count: string }[]>`select count(*)::text as count from thoughts`;
      const rows = await sql<{ metadata: Record<string, unknown>; created_at: string }[]>`
        select metadata, created_at from thoughts order by created_at desc
      `;
      const types: Record<string, number> = {};
      const topics: Record<string, number> = {};
      const people: Record<string, number> = {};
      for (const r of rows) {
        const m = parseMeta(r.metadata);
        if (m.type) types[m.type as string] = (types[m.type as string] || 0) + 1;
        if (Array.isArray(m.topics)) for (const t of m.topics) topics[t as string] = (topics[t as string] || 0) + 1;
        if (Array.isArray(m.people)) for (const p of m.people) people[p as string] = (people[p as string] || 0) + 1;
      }
      const sort = (o: Record<string, number>): [string, number][] => Object.entries(o).sort((a, b) => b[1] - a[1]).slice(0, 10);
      const lines = [
        `Total thoughts: ${count}`,
        `Date range: ${rows.length ? new Date(rows[rows.length - 1].created_at).toLocaleDateString() + " → " + new Date(rows[0].created_at).toLocaleDateString() : "N/A"}`,
        "", "Types:", ...sort(types).map(([k, v]) => `  ${k}: ${v}`),
      ];
      if (Object.keys(topics).length) { lines.push("", "Top topics:"); for (const [k, v] of sort(topics)) lines.push(`  ${k}: ${v}`); }
      if (Object.keys(people).length) { lines.push("", "People mentioned:"); for (const [k, v] of sort(people)) lines.push(`  ${k}: ${v}`); }
      return { content: [{ type: "text" as const, text: lines.join("\n") }] };
    } catch (err: unknown) {
      return { content: [{ type: "text" as const, text: `Error: ${(err as Error).message}` }], isError: true };
    }
  }
);

server.registerTool(
  "capture_thought",
  {
    title: "Capture Thought",
    description: "Save a new thought to the Open Brain. Generates an embedding and extracts metadata automatically.",
    inputSchema: {
      content: z.string().describe("The thought to capture — a clear, standalone statement that will make sense when retrieved later by any AI"),
    },
  },
  async ({ content }) => {
    try {
      const [embedding, metadata] = await Promise.all([getEmbedding(content), extractMetadata(content)]);
      const payload = { metadata: { ...metadata, source: "mcp" } };
      const [{ upsert_thought: result }] = await sql<{ upsert_thought: { id: string } }[]>`
        select upsert_thought(${content}, ${sql.json(payload)})
      `;
      const vecStr = `[${embedding.join(",")}]`;
      await sql`update thoughts set embedding = ${vecStr}::vector where id = ${result.id}::uuid`;
      const meta = metadata as Record<string, unknown>;
      let confirmation = `Captured as ${meta.type || "thought"}`;
      if (Array.isArray(meta.topics) && meta.topics.length) confirmation += ` — ${(meta.topics as string[]).join(", ")}`;
      if (Array.isArray(meta.people) && meta.people.length) confirmation += ` | People: ${(meta.people as string[]).join(", ")}`;
      if (Array.isArray(meta.action_items) && meta.action_items.length) confirmation += ` | Actions: ${(meta.action_items as string[]).join("; ")}`;
      return { content: [{ type: "text" as const, text: confirmation }] };
    } catch (err: unknown) {
      return { content: [{ type: "text" as const, text: `Error: ${(err as Error).message}` }], isError: true };
    }
  }
);

server.registerTool(
  "enrich_thoughts",
  {
    title: "Enrich Untagged Thoughts",
    description: "Run metadata extraction on all thoughts that have no metadata yet.",
    inputSchema: {
      limit: z.number().optional().default(20).describe("Max thoughts to process in one run"),
    },
  },
  async ({ limit }) => {
    try {
      const rows = await sql<{ id: string; content: string }[]>`
        select id, content from thoughts
        where metadata = '{}'::jsonb or metadata = '{"source":"mcp"}'::jsonb
        order by created_at asc limit ${limit}
      `;
      if (!rows.length) return { content: [{ type: "text" as const, text: "No untagged thoughts found." }] };
      let processed = 0;
      for (const row of rows) {
        const metadata = await extractMetadata(row.content);
        await sql`update thoughts set metadata = ${sql.json({ ...metadata, source: "mcp" })} where id = ${row.id}::uuid`;
        processed++;
      }
      return { content: [{ type: "text" as const, text: `Enriched ${processed} thought(s).` }] };
    } catch (err: unknown) {
      return { content: [{ type: "text" as const, text: `Error: ${(err as Error).message}` }], isError: true };
    }
  }
);

// --- Hono App with Auth + CORS ---

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-brain-key, accept, mcp-session-id",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS, DELETE",
};

const app = new Hono();
app.options("*", (c) => c.text("ok", 200, corsHeaders));
app.all("*", async (c) => {
  const provided = c.req.header("x-brain-key") || new URL(c.req.url).searchParams.get("key");
  if (!provided || provided !== MCP_ACCESS_KEY) return c.json({ error: "Invalid or missing access key" }, 401, corsHeaders);
  const transport = new StreamableHTTPTransport();
  await server.connect(transport);
  return transport.handleRequest(c);
});

(async () => {
  try {
    const creds = await fromIni({ profile: AWS_PROFILE })();
    console.log(`AWS credentials loaded for profile "${AWS_PROFILE}" (${creds.accessKeyId.substring(0, 8)}…)`);
  } catch (e) {
    console.error(`FATAL: Cannot load AWS credentials for profile "${AWS_PROFILE}":`, (e as Error).message);
    process.exit(1);
  }
  serve({ fetch: app.fetch, port: PORT }, () => {
    console.log(`Open Brain MCP server running on port ${PORT}`);
  });
})();
