// Project test command. Edit to your runner (vitest, pytest, go test, ...).
// aigentmap verify runs: node .aigentmap/scripts/verify.mjs [paths...]
import { spawnSync } from 'node:child_process';
const r = spawnSync('npm', ['test', ...(process.argv.length > 2 ? ['--', ...process.argv.slice(2)] : [])], { stdio: 'inherit' });
process.exit(r.status ?? 1);
