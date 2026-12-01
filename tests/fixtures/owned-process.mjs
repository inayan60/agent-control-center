import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import readline from 'node:readline';

const [root, mode, ...rest] = process.argv.slice(2);
if (!root || !path.isAbsolute(root) || !fs.existsSync(path.join(root, 'fixture-only'))) process.exit(2);
const script = fileURLToPath(import.meta.url);
if (mode === 'argv') {
  fs.writeFileSync(path.join(root, 'argv.json'), JSON.stringify(rest));
  fs.writeFileSync(path.join(root, 'environment.json'), JSON.stringify({ cwd: process.cwd(), marker: process.env.ACC_OWNED_FIXTURE_MARKER }));
  for await (const line of readline.createInterface({ input: process.stdin })) console.log(JSON.stringify({ literal: line }));
} else if (mode === 'wrapper') {
  const [host] = rest;
  const child = spawn(host, [String(process.pid), process.execPath, script, root, 'tree'], { shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  child.stderr.on('data', () => {}); child.stdout.on('data', () => {});
  fs.writeFileSync(path.join(root, 'wrapper.json'), JSON.stringify({ pid: process.pid, hostPid: child.pid }));
  setInterval(() => {}, 1000);
} else {
  if (!['tree', 'grandchild', 'descendant', 'exit-tree', 'detached-tree', 'exit-code'].includes(mode)) process.exit(2);
  fs.writeFileSync(path.join(root, mode + '.json'), JSON.stringify({ pid: process.pid }));
  if (['tree', 'exit-tree', 'detached-tree'].includes(mode)) spawn(process.execPath, [script, root, 'grandchild'], { shell: false, windowsHide: true, stdio: 'ignore', detached: mode === 'detached-tree' });
  if (mode === 'grandchild') spawn(process.execPath, [script, root, 'descendant'], { shell: false, windowsHide: true, stdio: 'ignore' });
  if (mode === 'exit-tree') setTimeout(() => process.exit(0), 700);
  if (mode === 'exit-code') process.exit(7);
  setInterval(() => {}, 1000);
}
