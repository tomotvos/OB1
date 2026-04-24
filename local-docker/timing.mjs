import postgres from "postgres";
import { BedrockRuntimeClient, InvokeModelCommand } from "@aws-sdk/client-bedrock-runtime";
import { fromIni } from "@aws-sdk/credential-providers";

const sql = postgres(process.env.DATABASE_URL);
const bedrock = new BedrockRuntimeClient({
  region: process.env.AWS_REGION || "us-east-1",
  credentials: fromIni({
    profile: process.env.AWS_PROFILE || "default",
    filepath: process.env.AWS_SHARED_CREDENTIALS_FILE || undefined,
    configFilepath: process.env.AWS_CONFIG_FILE || undefined,
  }),
});

async function getEmbedding(text) {
  const cmd = new InvokeModelCommand({
    modelId: "amazon.titan-embed-text-v2:0",
    contentType: "application/json",
    accept: "application/json",
    body: JSON.stringify({ inputText: text, dimensions: 1024, normalize: true }),
  });
  const resp = await bedrock.send(cmd);
  return JSON.parse(new TextDecoder().decode(resp.body)).embedding;
}

async function extractMetadata(text) {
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

const thoughts = [
  "The quarterly budget review is scheduled for next Friday with the finance team.",
  "Consider refactoring the authentication module to use OAuth 2.0 for better security.",
  "Met with Sarah from the data team today to discuss the pipeline latency issues.",
  "The new onboarding documentation needs to be updated before the next cohort starts.",
  "Performance testing on the API gateway showed a 40% improvement after the caching changes.",
];

const captured = [];

console.log("\n=== CAPTURE ===");
console.log("# | Embed    | Metadata | DB write | Total");
console.log("--|----------|----------|----------|------");

for (let i = 0; i < thoughts.length; i++) {
  const content = thoughts[i];

  const t0 = Date.now();
  const embedding = await getEmbedding(content);
  const t1 = Date.now();
  const metadata = await extractMetadata(content);
  const t2 = Date.now();

  const payload = { metadata: { ...metadata, source: "timing-test" } };
  const [{ upsert_thought: result }] = await sql`select upsert_thought(${content}, ${sql.json(payload)})`;
  const vecStr = `[${embedding.join(",")}]`;
  await sql`update thoughts set embedding = ${vecStr}::vector where id = ${result.id}::uuid`;
  const t3 = Date.now();

  const embedMs = t1 - t0;
  const metaMs  = t2 - t1;
  const dbMs    = t3 - t2;
  const totalMs = t3 - t0;

  captured.push({ content, embedMs, metaMs, dbMs, totalMs });
  console.log(`${i + 1} | ${String(embedMs).padStart(6)}ms | ${String(metaMs).padStart(6)}ms | ${String(dbMs).padStart(6)}ms | ${totalMs}ms`);
}

const avgCEmbed = Math.round(captured.reduce((s, r) => s + r.embedMs, 0) / captured.length);
const avgCMeta  = Math.round(captured.reduce((s, r) => s + r.metaMs,  0) / captured.length);
const avgCDb    = Math.round(captured.reduce((s, r) => s + r.dbMs,    0) / captured.length);
const avgCTotal = Math.round(captured.reduce((s, r) => s + r.totalMs, 0) / captured.length);
console.log(`avg | ${String(avgCEmbed).padStart(6)}ms | ${String(avgCMeta).padStart(6)}ms | ${String(avgCDb).padStart(6)}ms | ${avgCTotal}ms`);

console.log("\n=== SEARCH ===");
console.log("# | Embed    | DB query | Total    | Top match");
console.log("--|----------|----------|----------|----------");

const searches = [];
for (let i = 0; i < thoughts.length; i++) {
  const query = thoughts[i];

  const t0 = Date.now();
  const qEmb = await getEmbedding(query);
  const t1 = Date.now();
  const vecStr = `[${qEmb.join(",")}]`;
  const rows = await sql`select similarity from match_thoughts(${vecStr}::vector, 0.3, 5, '{}'::jsonb)`;
  const t2 = Date.now();

  const embedMs = t1 - t0;
  const dbMs    = t2 - t1;
  const totalMs = t2 - t0;
  const topMatch = rows[0]?.similarity ? `${(rows[0].similarity * 100).toFixed(1)}%` : "no match";

  searches.push({ embedMs, dbMs, totalMs });
  console.log(`${i + 1} | ${String(embedMs).padStart(6)}ms | ${String(dbMs).padStart(6)}ms | ${String(totalMs).padStart(6)}ms | ${topMatch}`);
}

const avgSEmbed = Math.round(searches.reduce((s, r) => s + r.embedMs, 0) / searches.length);
const avgSDb    = Math.round(searches.reduce((s, r) => s + r.dbMs,    0) / searches.length);
const avgSTotal = Math.round(searches.reduce((s, r) => s + r.totalMs, 0) / searches.length);
console.log(`avg | ${String(avgSEmbed).padStart(6)}ms | ${String(avgSDb).padStart(6)}ms | ${String(avgSTotal).padStart(6)}ms`);

await sql.end();
