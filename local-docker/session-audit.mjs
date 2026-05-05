import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const home = os.homedir();
const historyFile = path.join(home, '.claude/history.jsonl');
const projectsDir = path.join(home, '.claude/projects');
const outputFile = path.join(__dirname, 'session-audit.tsv');

const lines = fs.readFileSync(historyFile, 'utf8').trim().split('\n');

// Extract distinct project+sessionId pairs
const seen = new Map();
for (const line of lines) {
  let entry;
  try { entry = JSON.parse(line); } catch { continue; }
  const { project, sessionId } = entry;
  if (!project || !sessionId) continue;
  const key = `${project}|||${sessionId}`;
  if (!seen.has(key)) seen.set(key, { project, sessionId });
}

// Convert Windows project path to Claude project dir slug
// e.g. C:\Users\alice\Dev\foo -> C--Users-alice-Dev-foo
function toSlug(winPath) {
  return winPath
    .replace(/^[A-Za-z]:\\/, 'C--')
    .replace(/\\/g, '-')
    .replace(/\./g, '-');
}

const rows = [['project', 'sessionId', 'availability', 'path']];

for (const { project, sessionId } of seen.values()) {
  const slug = toSlug(project);
  const projectDir = path.join(projectsDir, slug);

  if (!fs.existsSync(projectDir)) {
    rows.push([project, sessionId, 'no_project_dir', '']);
    continue;
  }

  // Check directly for the JSONL file — sessions-index.json is not always present
  const jsonlFile = path.join(projectDir, `${sessionId}.jsonl`);
  if (fs.existsSync(jsonlFile)) {
    rows.push([project, sessionId, 'available', jsonlFile]);
  } else {
    rows.push([project, sessionId, 'no_jsonl_file', '']);
  }
}

const tsv = rows.map(r => r.join('\t')).join('\n');
fs.writeFileSync(outputFile, tsv + '\n');

const total = rows.length - 1;
const available = rows.filter(r => r[2] === 'available').length;
const byStatus = {};
for (const r of rows.slice(1)) {
  byStatus[r[2]] = (byStatus[r[2]] || 0) + 1;
}

console.log(`\nSession audit complete: ${total} distinct sessions across history.jsonl`);
console.log(`\nBreakdown:`);
for (const [status, count] of Object.entries(byStatus).sort((a,b) => b[1]-a[1])) {
  console.log(`  ${status}: ${count}`);
}
console.log(`\nResults written to: ${outputFile}`);
