import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../scripts/browser-check.mjs', import.meta.url));

// Stands in for Chrome: it announces a DevTools port and accepts the connection.
// What it does at the first request is the case under test.
const standIn = (pidFile, atRequest) => `#!${process.execPath}
const { createHash } = require('node:crypto');
const { writeFileSync } = require('node:fs');
const http = require('node:http');
const profile = process.argv.find(arg => arg.startsWith('--user-data-dir=')).split('=')[1];
writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
const server = http.createServer();
server.on('upgrade', (request, socket) => {
  const accept = createHash('sha1').update(request.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  socket.on('error', () => {});
  socket.once('data', () => { ${atRequest} });
  socket.write('HTTP/1.1 101 Switching Protocols\\r\\nUpgrade: websocket\\r\\nConnection: Upgrade\\r\\nSec-WebSocket-Accept: ' + accept + '\\r\\n\\r\\n');
});
server.listen(0, '127.0.0.1', () => writeFileSync(profile + '/DevToolsActivePort', server.address().port + '\\n/devtools/browser/sample'));
`;

const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };

for (const [name, atRequest] of [
  ['closes the connection and keeps running', 'socket.destroy();'],
  ['closes the connection between two requests', `
    const answer = JSON.stringify({ id: 1, result: { targetInfos: [] } });
    socket.end(Buffer.concat([Buffer.from([0x81, answer.length]), Buffer.from(answer)]));`],
  ['is gone altogether', 'process.exit(1);'],
  ['closes the connection and ignores the request to stop', "process.on('SIGTERM', () => {}); socket.destroy();"]
]) {
  test(`the browser check ends when Chrome ${name}`, { skip: process.platform === 'win32' }, async t => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'foldnex-stand-in-'));
    const profiles = path.join(dir, 'tmp');
    const pidFile = path.join(dir, 'pid');
    const chrome = path.join(dir, 'chrome.cjs');
    await mkdir(profiles);
    await writeFile(chrome, standIn(pidFile, atRequest), { mode: 0o755 });

    const run = spawn(process.execPath, [script, '--chrome', chrome], { env: { ...process.env, TMPDIR: profiles }, stdio: ['ignore', 'ignore', 'pipe'] });
    t.after(async () => {
      run.kill('SIGKILL');
      const pid = Number(await readFile(pidFile, 'utf8').catch(() => 0));
      if (pid && alive(pid)) process.kill(pid, 'SIGKILL');
      await rm(dir, { recursive: true, force: true });
    });
    let errors = '';
    run.stderr.on('data', text => { errors += text; });
    // Without an end of its own the check would wait for ever.
    const limit = setTimeout(() => run.kill('SIGKILL'), 15000);
    const [code, signal] = await new Promise(resolve => run.once('close', (...how) => resolve(how)));
    clearTimeout(limit);

    assert.equal(signal, null, 'the check did not end by itself');
    assert.equal(code, 1);
    assert.match(errors, /^The browser check stopped: Chrome closed the DevTools connection, so Target\.getTargets got no answer$/m);
    assert.deepEqual(await readdir(profiles), [], 'the profile stayed behind');
    assert.equal(alive(Number(await readFile(pidFile, 'utf8'))), false, 'Chrome is still running');
  });
}
