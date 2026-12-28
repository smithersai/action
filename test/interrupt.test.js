'use strict';
const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const { once } = require('node:events');
const { createServer } = require('node:net');
const { test } = require('node:test');

const entry = require.resolve('../dist');
const coverage = process.env.NODE_V8_COVERAGE ? { NODE_V8_COVERAGE: process.env.NODE_V8_COVERAGE } : {};

test('missing runner input reports one error before any dispatch or output', () => {
  const result = spawnSync(process.execPath, [entry], { env: coverage, encoding: 'utf8', timeout: 15000 });
  assert.ifError(result.error);
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.equal(result.stderr, '::error::Set the token input to a Smithers Cloud workflow-write token.\n');
});

// A loopback socket accepts the actual client's connection and never sends a
// response. The first bytes tell us the runner is inside fetch, without sleeps
// or replacing the clock, network stack, signal handlers or child entry point.
for (const signal of ['SIGINT', 'SIGTERM']) {
  test(`${signal} interrupts an in-flight dispatch without a second connection`, async t => {
    const sockets = new Set();
    const server = createServer(socket => {
      sockets.add(socket);
      socket.once('data', () => child.kill(signal));
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => {
      for (const socket of sockets) socket.destroy();
      server.close();
    });
    const child = spawn(process.execPath, [entry], {
      env: {
        ...coverage, INPUT_TOKEN: 'fixture', GITHUB_REPOSITORY: 'demo/app',
        GITHUB_SHA: 'a'.repeat(40), 'INPUT_API-URL': `https://127.0.0.1:${server.address().port}`
      },
      timeout: 15000, killSignal: 'SIGKILL'
    });
    let stdout = '', stderr = '';
    child.stdout.setEncoding('utf8').on('data', text => { stdout += text; });
    child.stderr.setEncoding('utf8').on('data', text => {
      stderr += text;
      // Let any connection still awaiting a handshake drain on process exit.
      if (stderr.includes('\n')) for (const socket of sockets) socket.destroy();
    });
    const [code, killedBy] = await once(child, 'close');
    assert.equal(killedBy, null, stderr);
    assert.equal(code, 1, stderr);
    assert.equal(sockets.size, 1);
    assert.equal(stdout, '::add-mask::fixture\n');
    assert.equal(stderr, '::error::GitHub job cancelled.\n');
  });
}

test('the public runner with default options rejects an exhausted budget before I/O', async () => {
  const { configuration, run } = require('../dist');
  const config = configuration({
    INPUT_TOKEN: 'fixture', GITHUB_REPOSITORY: 'demo/app', GITHUB_SHA: 'a'.repeat(40),
    'INPUT_API-URL': 'https://127.0.0.1:1'
  });
  await assert.rejects(run({ ...config, timeoutMs: 0 }), { message: 'Timed out waiting for Smithers Cloud.' });
});
