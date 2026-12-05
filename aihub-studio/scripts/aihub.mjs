#!/usr/bin/env node
import { readFileSync } from 'node:fs';
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const minimum = Number(/^>=(\d+)$/.exec(pkg.engines.node)?.[1]);
const nodeInstallHint = process.platform === 'win32'
  ? 'winget install OpenJS.NodeJS.LTS'
  : process.platform === 'darwin'
    ? 'brew install node'
    : 'https://nodejs.org/';
if (!Number.isSafeInteger(minimum) || Number(process.versions.node.split('.')[0]) < minimum) {
  process.stdout.write(JSON.stringify({ schema_version: 1, status: 'not_submitted', error: `Node ${pkg.engines.node} is required; current ${process.version}. Install Node: ${nodeInstallHint}` }) + '\n');
  process.exit(1);
}
// Published dist uses only Node built-ins: no runtime package installation or transpilation.
let main;
try {
  ({ main } = await import('../dist/cli.js'));
} catch (error) {
  process.stdout.write(JSON.stringify({ schema_version: 1, status: 'not_submitted', error: `AIhub Studio installation is incomplete: ${error.code || error.name}. Reinstall the complete Plugin; maintainers can run npm ci && npm run build in the Plugin source directory.` }) + '\n');
  process.exit(1);
}
try {
  process.exitCode = await main(process.argv.slice(2));
} catch (error) {
  process.stdout.write(JSON.stringify({ schema_version: 1, status: 'not_submitted', error: error instanceof Error ? error.message : String(error) }) + '\n');
  process.exitCode = 1;
}
