import { fileURLToPath } from 'node:url';
// All test dependencies are synthetic; never inherit an actual runtime selection.
for (const key of ['ACC_ENABLE_RUNTIME', 'ACC_ENABLE_MUTATIONS', 'ACC_CLAUDE_EXECUTABLE', 'CLAUDE_CONFIG_DIR', 'ACC_MANAGED_DIR', 'ACC_FAKE_CLAUDE', 'ACC_FAKE_CODEX', 'ACC_FAKE_CODEX_ROOT']) delete process.env[key];
process.env.ACC_TESTING = '1';
process.env.ACC_MANAGED_DIR = fileURLToPath(new URL('../demo/managed/', import.meta.url));
