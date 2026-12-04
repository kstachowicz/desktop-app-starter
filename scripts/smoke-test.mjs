/**
 * Smoke test — launches the **packaged** Electron app with
 * --remote-debugging-port, connects via CDP, and asserts the UI
 * shows the SQLite greeting.
 *
 * Works on Windows, macOS, and Linux. Fuses remain enabled because
 * --remote-debugging-port is a Chromium flag, not a Node.js flag.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { chromium } from 'playwright';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, '..');
const { productName } = JSON.parse(
  await readFile(path.join(projectRoot, 'package.json'), 'utf8'),
);
const packageRoot = path.join(
  projectRoot, 'out', `${productName}-${process.platform}-${process.arch}`,
);
const executablePath = process.platform === 'darwin'
  ? path.join(packageRoot, `${productName}.app`, 'Contents', 'MacOS', productName)
  : path.join(packageRoot, `${productName}${process.platform === 'win32' ? '.exe' : ''}`);
const testDirectory = await mkdtemp(path.join(os.tmpdir(), 'desktop-app-smoke-'));
let child;
let browser;
let logs = '';

console.log(`Launching packaged app: ${executablePath}`);

try {
  child = spawn(executablePath, [
    '--remote-debugging-address=127.0.0.1',
    '--remote-debugging-port=0',
    `--user-data-dir=${path.join(testDirectory, 'user-data')}`,
    ...(process.platform === 'linux' && process.getuid() === 0 ? ['--no-sandbox'] : []),
  ], {
    cwd: testDirectory,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const endpoint = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error('Timed out waiting for packaged app debugging endpoint.'));
    }, 30_000);
    child.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once('exit', (code, signal) => {
      clearTimeout(timer);
      reject(new Error(`Packaged app exited: code=${code}, signal=${signal}`));
    });
    child.stdout.on('data', (data) => { logs += data.toString(); });
    child.stderr.on('data', (data) => {
      logs += data.toString();
      const match = logs.match(/DevTools listening on (ws:\/\/\S+)/);
      if (match) {
        clearTimeout(timer);
        resolve(match[1]);
      }
    });
  });
  browser = await chromium.connectOverCDP(endpoint);
  const context = browser.contexts()[0];
  const window = context.pages()[0]
    ?? await context.waitForEvent('page', { timeout: 15_000 });
  await window.waitForLoadState('domcontentloaded');

  const helloMessage = window.getByTestId('hello-message');
  await helloMessage.waitFor({ timeout: 15_000 });

  const text = await helloMessage.textContent();
  assert.equal(text, 'Hello from SQLite!');

  console.log('✅ Smoke test passed — "Hello from SQLite!" rendered from DB.');
} catch (error) {
  console.error('Packaged app output:\n' + logs);
  throw error;
} finally {
  try {
    await browser?.close();
  } finally {
    if (child?.pid && child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit');
      child.kill('SIGKILL');
      await exited;
    }
    await rm(testDirectory, { recursive: true, force: true });
  }
}