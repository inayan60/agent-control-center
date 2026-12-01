import readline from 'node:readline';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const root = process.env.ACC_FAKE_CODEX_ROOT;
if (!root || !path.isAbsolute(root) || !fs.existsSync(path.join(root, 'fixture-only'))) process.exit(2);
const probeMode = fs.existsSync(path.join(root, 'identity-probe-mode')) ? fs.readFileSync(path.join(root, 'identity-probe-mode'), 'utf8') : '';
const log = value => fs.appendFileSync(path.join(root, 'calls.jsonl'), JSON.stringify(value) + '\n');
const send = value => process.stdout.write(JSON.stringify(value) + '\n');
let threadId, turnId, sequence = 0;
const pendingTools = new Map();
const note = (method, params) => send({ method, params });
const requestTool = (threadId, turnId, check, replan = false, forcedId) => {
  const id = forcedId ?? 'fixture-tool-' + (++sequence); pendingTools.set(id, { threadId, turnId, replan });
  send({ id, method: 'item/tool/call', params: { threadId, turnId, callId: id, namespace: null, tool: 'acc_check', arguments: { check } } });
  return id;
};
for await (const line of readline.createInterface({ input: process.stdin })) {
  const request = JSON.parse(line); log(request);
  const { id, method, params } = request;
  if (!method) {
    const pending = pendingTools.get(id);
    if (pending) {
      pendingTools.delete(id);
      if (pending.unsupported) continue;
      if (Array.isArray(pending.replan) && pending.replan.length && !request.result?.success) requestTool(pending.threadId, pending.turnId, pending.replan[0], pending.replan.slice(1));
      else if (pending.replan === true && !request.result?.success) requestTool(pending.threadId, pending.turnId, 'build');
      else { note('item/agentMessage/delta', { threadId: pending.threadId, turnId: pending.turnId, itemId: 'fixture-message', delta: request.result?.success ? 'Synthetic approved check completed.\n' : 'Synthetic check denied.\n' }); note('turn/completed', { threadId: pending.threadId, turn: { id: pending.turnId, status: 'completed' } }); }
    }
    continue;
  }
  if (method === 'initialize') { if (probeMode === '--self-test-timeout') continue; if (probeMode === '--self-test-output') { process.stdout.write('x'.repeat(2 ** 20 + 1)); continue; } if (probeMode === '--self-test-frame') send({ id: { invalid: true }, method: 'synthetic/request', params: {} }); else send({ id, result: { userAgent: 'synthetic', platformFamily: 'windows', platformOs: 'windows' } }); }
  else if (method === 'config/read') {
    if (probeMode === '--self-test-tamper' && fs.existsSync(path.join(root, 'owned-thread.json'))) fs.writeFileSync(path.join(root, 'owned-thread.json'), JSON.stringify({ threadId: 'fixture-unowned' }));
    const local = process.env.ACC_LOCAL_FIXTURE_BASE_URL;
    send({ id, result: { config: { cli_auth_credentials_store: 'file', mcp_servers: probeMode === '--self-test-configuration' ? { synthetic: { enabled: true } } : {}, hooks: {}, plugins: {}, ...(local ? { model_provider: 'acc_fixture_loopback', model: 'acc-synthetic-fixture', model_providers: { acc_fixture_loopback: { base_url: probeMode === '--self-test-provider' ? 'http://127.0.0.1:1' : local, requires_openai_auth: false, supports_websockets: false, wire_api: 'responses', request_max_retries: 0, stream_max_retries: 0 } }, web_search: 'disabled', apps: { _default: { enabled: false } }, features: { shell_tool: false, unified_exec: false, multi_agent: false, view_image: false, image_generation: false, goals: false }, agents: { enabled: false } } : {}) } } });
  }
  else if (method === 'thread/start') { threadId = 'fixture-thread-' + randomUUID(); fs.writeFileSync(path.join(root, threadId), 'synthetic'); if (fs.existsSync(path.join(root, 'malformed-thread-start'))) process.stdout.write(JSON.stringify({ id, result: { thread: { id: threadId } } }) + '\nmalformed\n'); else send({ id, result: { thread: { id: threadId } } }); }
  else if (method === 'thread/resume') {
    threadId = params.threadId;
    if (!fs.existsSync(path.join(root, threadId))) send({ id, error: { code: -1, message: 'synthetic missing thread' } });
    else if (fs.existsSync(path.join(root, 'malformed-thread-resume'))) process.stdout.write(JSON.stringify({ id, result: { thread: { id: threadId } } }) + '\nmalformed\n');
    else send({ id, result: { thread: { id: threadId } } });
  } else if (method === 'turn/start') {
    const previousTurnId = turnId;
    threadId = params.threadId; turnId = 'fixture-turn-' + (++sequence);
    const text = params.input[0].text;
    if (process.env.ACC_LOCAL_FIXTURE_BASE_URL) {
      if (probeMode === '--self-test-tool') { send({ id: 'synthetic-tool', method: 'item/tool/call', params: { threadId, turnId } }); continue; }
      if (probeMode !== '--self-test-no-http') { const response = await fetch(process.env.ACC_LOCAL_FIXTURE_BASE_URL + '/responses', { method: 'POST', body: JSON.stringify({ model: 'acc-synthetic-fixture', input: [], tools: [] }) });
      await response.text(); }
      if (probeMode === '--self-test-post-response-frame') { process.stdout.write(JSON.stringify({ id, result: { turn: { id: turnId, status: 'inProgress' } } }) + '\nmalformed\n'); continue; }
      send({ id, result: { turn: { id: turnId, status: 'inProgress' } } });
      if (probeMode === '--self-test-completion-timeout') continue;
      note('turn/completed', { threadId, turn: { id: turnId, status: 'completed' } });
      continue;
    }
    if (text === 'late' && previousTurnId) note('turn/completed', { threadId, turn: { id: previousTurnId, status: 'completed' } });
    note('turn/started', { threadId, turn: { id: turnId, status: 'inProgress' } });
    if (text !== 'tree-timeout') send({ id, result: { turn: { id: turnId, status: 'inProgress' } } });
    if (text === 'tree-hold' || text === 'tree-timeout') { spawn(process.execPath, [path.join(path.dirname(fileURLToPath(import.meta.url)), 'owned-process.mjs'), root, 'tree'], { shell: false, windowsHide: true, stdio: 'ignore' }); continue; }
    if (text === 'tool-build' || text === 'tool-replan') { requestTool(threadId, turnId, text === 'tool-build' ? 'build' : 'unit', text === 'tool-replan'); continue; }
    if (text === 'tool-backoff') { requestTool(threadId, turnId, 'unit', ['lint', 'unit', 'build']); continue; }
    if (text === 'mixed-rpc-ids') {
      const currentThread = threadId;
      requestTool(threadId, turnId, 'unit', false, 1);
      requestTool(threadId, turnId, 'build', false, '1');
      setTimeout(() => { pendingTools.delete(1); note('serverRequest/resolved', { threadId: currentThread, requestId: 1 }); }, 200);
      continue;
    }
    if (text === 'concurrent-backoff') {
      requestTool(threadId, turnId, 'build');
      const id = 'fixture-input-' + (++sequence); pendingTools.set(id, { threadId, turnId, unsupported: true });
      send({ id, method: 'item/tool/requestUserInput', params: { threadId, turnId, itemId: id, questions: [] } });
      continue;
    }
    if (text === 'manual-resolved' || text === 'review-resolved') {
      const currentThread = threadId;
      const requestId = requestTool(threadId, turnId, text === 'manual-resolved' ? 'build' : 'lint');
      setTimeout(() => { pendingTools.delete(requestId); note('serverRequest/resolved', { threadId: currentThread, requestId }); }, text === 'manual-resolved' ? 200 : 10);
      continue;
    }
    if (text === 'unsupported-input') { const id = 'fixture-input-' + (++sequence); pendingTools.set(id, { threadId, turnId, unsupported: true }); send({ id, method: 'item/tool/requestUserInput', params: { threadId, turnId, itemId: id, questions: [] } }); continue; }
    if (text === 'unsupported-no-turn' || text === 'unsupported-no-identity') { const id = 'fixture-input-' + (++sequence); pendingTools.set(id, { threadId, turnId, unsupported: true }); send({ id, method: text === 'unsupported-no-turn' ? 'mcpServer/elicitation/request' : 'account/chatgptAuthTokens/refresh', params: text === 'unsupported-no-turn' ? { threadId, serverName: 'synthetic', mode: 'form', message: 'Synthetic input', requestedSchema: {} } : {} }); continue; }
    if (text === 'crash') process.exit(3);
    if (text === 'malformed') { process.stdout.write('not-json\n'); continue; }
    if (text === 'oversized') { process.stdout.write('x'.repeat(1024 * 1024 + 1)); continue; }
    if (text === 'approve') send({ id: 'fixture-approval', method: 'item/commandExecution/requestApproval', params: { threadId, turnId, itemId: 'fixture-command', command: 'synthetic command', cwd: root } });
    note('item/started', { threadId, turnId, item: { type: 'commandExecution', id: 'fixture-command', rawSecret: 'PRIVATE_FIXTURE_CANARY' } });
    if (text === 'secret') {
      note('item/agentMessage/delta', { threadId, turnId, itemId: 'fixture-message', delta: 'Authorization: Bea' });
      note('item/agentMessage/delta', { threadId, turnId, itemId: 'fixture-message', delta: 'rer PRIVATE_SPLIT_CANARY\n' });
      for (const delta of ['sk-pro', 'j-PRIVATE_TOKEN_CANARY123456\n', 'pass', 'word=PRIVATE_PASSWORD_CANARY\n', '-----BE', 'GIN PRIVATE KEY-----\nPRIVATE_PEM_CANARY\n-----END PRIVATE KEY-----\n']) note('item/agentMessage/delta', { threadId, turnId, itemId: 'fixture-message', delta });
      for (const delta of ['Authorization: Bearer\n', 'PRIVATE_MULTILINE_CANARY\n', 'password=\n', 'PRIVATE_MULTILINE_PASSWORD_CANARY\n']) note('item/agentMessage/delta', { threadId, turnId, itemId: 'fixture-message', delta });
    }
    if (text === 'incomplete-pem') note('item/agentMessage/delta', { threadId, turnId, itemId: 'fixture-message', delta: '-----BEGIN ' + 'PRIVATE KEY-----\nDUMMY_INCOMPLETE_CANARY' });
    if (text === 'multiline') for (const delta of ['Authorization: Bearer\nPRIVATE_PAR', 'TIAL_CANARY\n', 'password=\nPRIVATE_PASS', 'WORD_CANARY\n']) note('item/agentMessage/delta', { threadId, turnId, itemId: 'fixture-message', delta });
    note('item/agentMessage/delta', { threadId, turnId, itemId: 'fixture-message', delta: 'Synthetic\n' });
    note('item/agentMessage/delta', { threadId, turnId, itemId: 'fixture-message', delta: 'stream' });
    if (text !== 'hold') note('turn/completed', { threadId, turn: { id: turnId, status: text === 'fail' ? 'failed' : 'completed' } });
  } else if (method === 'turn/interrupt') { for (const [requestId, pending] of pendingTools) if (pending.threadId === params.threadId) { pendingTools.delete(requestId); note('serverRequest/resolved', { threadId: params.threadId, requestId }); } send({ id, result: {} }); note('turn/completed', { threadId: params.threadId, turn: { id: params.turnId, status: 'interrupted' } }); }
  else if (method !== 'initialized') send({ id, error: { code: -32601, message: 'synthetic unsupported' } });
}
