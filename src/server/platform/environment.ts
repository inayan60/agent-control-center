import os from 'node:os';
import path from 'node:path';

export function detectPlatform() {
  return { os: process.platform, architecture: process.arch, node: process.version, wsl: process.platform === 'linux' && /microsoft/i.test(os.release()) };
}
export function dataDirectory() {
  if (process.env.ACC_DATA_DIR) {
    if (!path.isAbsolute(process.env.ACC_DATA_DIR)) throw new Error('ACC_DATA_DIR must be absolute');
    return process.env.ACC_DATA_DIR;
  }
  return path.resolve('.demo-data');
}
export function instanceDirectory() {
  const enabled = process.env.ACC_ENABLE_RUNTIME === '1' || process.env.ACC_TESTING === '1';
  const directory = enabled && process.env.CLAUDE_CONFIG_DIR ? process.env.CLAUDE_CONFIG_DIR : path.resolve('demo/claude');
  if (!path.isAbsolute(directory)) throw new Error('Claude config directory must be absolute');
  return directory;
}
