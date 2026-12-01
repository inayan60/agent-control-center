import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
const mode = process.argv[2];
if (!['dev', 'start'].includes(mode) || process.argv.length !== 3) throw new Error('Use npm run dev or npm start');
const port = process.env.ACC_PORT || '3000';
if (!/^\d{1,5}$/.test(port) || Number(port) < 1024 || Number(port) > 65535) throw new Error('ACC_PORT must be between 1024 and 65535');
const require = createRequire(import.meta.url);
const child = spawn(process.execPath, [require.resolve('next/dist/bin/next'), mode, '-H', '127.0.0.1', '-p', port], {
  shell: false, stdio: 'inherit', windowsHide: true, env: { ...process.env, NEXT_TELEMETRY_DISABLED: '1' },
});
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal));
child.on('error', () => { console.error('Local server could not start'); process.exitCode = 1; });
child.on('exit', code => { process.exitCode = code ?? 1; });
