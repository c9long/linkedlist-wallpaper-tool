// Quick sanity check: syntax-checks every JS file and validates bundled JSON / project files.
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const root = path.join(__dirname, '..');
let failed = 0;

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

const files = walk(path.join(root, 'src')).concat(walk(path.join(root, 'scripts')));
for (const f of files.filter((f) => f.endsWith('.js'))) {
  const r = spawnSync(process.execPath, ['--check', f], { encoding: 'utf8' });
  if (r.status !== 0) {
    failed++;
    console.error('✗', path.relative(root, f), '\n', r.stderr);
  }
}

for (const f of files.filter((f) => f.endsWith('.json'))) {
  try {
    JSON.parse(fs.readFileSync(f, 'utf8'));
  } catch (err) {
    failed++;
    console.error('✗', path.relative(root, f), err.message);
  }
}

// Built-in wallpapers: every project.json must reference an existing entry file.
const builtin = path.join(root, 'src', 'builtin');
for (const d of fs.readdirSync(builtin)) {
  const pj = JSON.parse(fs.readFileSync(path.join(builtin, d, 'project.json'), 'utf8'));
  if (!fs.existsSync(path.join(builtin, d, pj.file || 'index.html'))) {
    failed++;
    console.error('✗ builtin', d, 'missing entry file');
  }
}

// Shader index entries must exist.
for (const s of JSON.parse(fs.readFileSync(path.join(root, 'src', 'shaders', 'index.json'), 'utf8'))) {
  if (!fs.existsSync(path.join(root, 'src', 'shaders', s.file))) {
    failed++;
    console.error('✗ shader', s.id, 'missing file');
  }
}

console.log(failed ? `${failed} problem(s) found` : `OK — ${files.length} files checked`);
process.exit(failed ? 1 : 0);
