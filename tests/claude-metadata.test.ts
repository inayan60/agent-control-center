import { afterEach, beforeEach, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ClaudeClient } from '../src/server/claude/client';
let temporary:string, client:ClaudeClient;
beforeEach(()=>{temporary=fs.mkdtempSync(path.join(os.tmpdir(),'acc-metadata-'));client=new ClaudeClient({executable:process.execPath,prefix:[path.resolve('tests/fixtures/fake-claude.mjs')],native:true},temporary);});
afterEach(()=>{client.dispose();fs.rmSync(temporary,{recursive:true,force:true});});
it('reads only selected native metadata fields from a fixture CLI',async()=>{
  fs.writeFileSync(path.join(temporary,'fixture-plugins.json'),JSON.stringify([{id:'synthetic@fixture',enabled:true,installPath:path.join(temporary,'plugin'),scope:'user',secret:'PRIVATE_CANARY'},{id:'disabled@fixture',enabled:false,installPath:temporary,scope:'user'}]));
  expect(await client.getVersion()).toBe('2.1.303');
  const plugins=await client.getPlugins();expect(plugins).toHaveLength(1);expect(plugins[0].name).toBe('synthetic');expect(JSON.stringify(plugins)).not.toContain('PRIVATE_CANARY');
});
it('fails closed on an unknown nonempty plugin schema and missing launchers',async()=>{
  fs.writeFileSync(path.join(temporary,'fixture-plugins.json'),'[{"unexpected":"PRIVATE_CANARY"}]');
  await expect(client.getPlugins()).rejects.toThrow('plugin_schema_unverified');
  const missing=new ClaudeClient(null,temporary);await expect(missing.getVersion()).rejects.toThrow('claude_native_launcher_unavailable');missing.dispose();
});
