import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

// Filter *before* loading any test module, including suites with mixed cases.
const args = process.argv.slice(2);
const omit = args.includes('--exclude-whatsapp');
const files = args.filter(file => file.endsWith('.test.ts'));
const flags = args.filter(arg => !files.includes(arg) && arg !== '--exclude-whatsapp');
const selected = omit ? files.filter(file => !/whatsapp/i.test(file + readFileSync(file, 'utf8'))) : files;
if (selected.length === 0) throw new Error('No test files selected');
if (omit) console.log(`Excluding ${files.length - selected.length} WhatsApp or mixed files before execution.`);
const run = spawnSync(process.execPath, ['--import', 'tsx', '--test', ...flags, ...selected], { stdio: 'inherit' });
if (run.error) throw run.error;
process.exitCode = run.status ?? 1;
