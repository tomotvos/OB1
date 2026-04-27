import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const home = 'C:/Users/tom.otvos';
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
// e.g. C:\Users\tom.otvos\Dev\foo -> C--Users-tom-otvos-Dev-foo
function toSlug(winPath) {
  return winPath
    .replace(/^[A-Za-z]:\\/, 'C--')
    .replace(/\\/g, '-')
    .replace(/\./g, '-');
}

const rows = [['project', 'sessionId', 'availability']];

for (const { project, sessionId } of seen.values()) {
  const slug = toSlug(project);
  const projectDir = path.join(projectsDir, slug);

  if (!fs.existsSync(projectDir)) {
    rows.push([project, sessionId, 'no_project_dir']);
    continue;
  }

  const indexFile = path.join(projectDir, 'sessions-index.json');
  if (!fs.existsSync(indexFile)) {
    rows.push([project, sessionId, 'no_sessions_index']);
    continue;
  }

  let index;
  try { index = JSON.parse(fs.readFileSync(indexFile, 'utf8')); } catch {
    rows.push([project, sessionId, 'index_parse_error']);
    continue;
  }

  const entry = (index.entries || []).find(e => e.sessionId === sessionId);
  if (!entry) {
    rows.push([project, sessionId, 'not_in_index']);
    continue;
  }

  const fullPath = entry.fullPath.replace(/\\/g, '/').replace(/^C:/, 'C:');
  if (fs.existsSync(fullPath)) {
    rows.push([project, sessionId, 'available']);
  } else {
    rows.push([project, sessionId, 'index_only_file_missing']);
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
