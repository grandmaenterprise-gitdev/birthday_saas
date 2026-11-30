#!/usr/bin/env node
'use strict';

/**
 * Syntax-checks browser modules the way the browser will read them.
 *
 * `node --check file.js` silently exits 0 for a .js file that contains ESM
 * syntax: Node 22 detects the module syntax, then stops before reporting the
 * error. (An invalid `{ a: b, c: d }`-shaped tail in dashboard.js passed
 * `npm run check` for exactly that reason.) Piping the source through
 * `--input-type=module --check` forces a real module parse and fails loudly.
 *
 *   node scripts/check-modules.js public/js/admin.js public/super/dashboard.js …
 */

const fs = require('node:fs');
const { spawnSync } = require('node:child_process');

const files = process.argv.slice(2);
if (!files.length) {
  console.error('Pass at least one module file to check.');
  process.exit(2);
}

let failed = 0;
for (const file of files) {
  let source;
  try {
    source = fs.readFileSync(file, 'utf8');
  } catch (err) {
    console.error(`Cannot read ${file}: ${err.message}`);
    failed += 1;
    continue;
  }
  const result = spawnSync(process.execPath, ['--input-type=module', '--check'], {
    input: source,
    stdio: ['pipe', 'inherit', 'inherit'],
  });
  if (result.status !== 0) {
    console.error(`Syntax error: ${file}`);
    failed += 1;
  }
}
if (failed) {
  console.error(`\n${failed} module${failed === 1 ? '' : 's'} failed the syntax check.`);
  process.exitCode = 1;
} else {
  console.log(`Checked ${files.length} browser modules.`);
}
