import * as vscode from 'vscode';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

/** Extensions Reading Room can render — keep in sync with the scanner and the menu `when` clauses. */
const SUPPORTED_EXTENSIONS = new Set([
  '.md', '.markdown', '.txt',
  '.png', '.jpg', '.jpeg', '.webp', '.gif', '.avif', '.svg',
  '.pdf',
]);

const START_TIMEOUT_MS = 20_000;
const STOP_GRACE_MS = 2_000;

/** @type {{ child: import('node:child_process').ChildProcess, url: string, root: string } | null} */
let running = null;
/** @type {Promise<string> | null} */
let starting = null;
let stopping = false;

/** @type {vscode.OutputChannel} */
let output;
/** @type {vscode.StatusBarItem} */
let statusItem;
let extensionPath;

export function activate(context) {
  extensionPath = context.extensionUri.fsPath;
  output = vscode.window.createOutputChannel('Reading Room');

  statusItem = vscode.window.createStatusBarItem('readingroom', vscode.StatusBarItemAlignment.Left, 100);
  statusItem.name = 'Reading Room';
  statusItem.command = 'readingroom.openActive';
  updateStatusItem();
  context.subscriptions.push(statusItem, output);

  context.subscriptions.push(
    vscode.commands.registerCommand('readingroom.open', () => openReadingRoom()),
    vscode.commands.registerCommand('readingroom.openActive', () => openReadingRoom(activeFilePath())),
    vscode.commands.registerCommand('readingroom.openFile', (uri) => openReadingRoom(uriToPath(uri))),
    vscode.commands.registerCommand('readingroom.stop', stopServer),
    vscode.workspace.onDidChangeWorkspaceFolders(() => updateStatusItem()),
  );
}

export function deactivate() {
  killChild();
}

// ── commands ────────────────────────────────────────────────────────────────

/**
 * Start the server if needed and open Reading Room. With `fsPath` (a file
 * under the workspace), deep-links straight to that document.
 */
async function openReadingRoom(fsPath) {
  const root = workspaceRoot();
  if (!root) {
    vscode.window.showWarningMessage('Reading Room needs an open folder.');
    return;
  }

  let url;
  try {
    url = await ensureServer(root);
  } catch (err) {
    vscode.window.showErrorMessage(`Reading Room failed to start: ${err.message}`);
    return;
  }

  const target = viewUrlFor(url, root, fsPath) ?? url;
  await openUrl(target);
}

async function stopServer() {
  if (!running) {
    vscode.window.showInformationMessage('Reading Room is not running.');
    return;
  }
  killChild();
  vscode.window.showInformationMessage('Reading Room server stopped.');
}

// ── server lifecycle ────────────────────────────────────────────────────────

function ensureServer(root) {
  if (running && running.root === root && running.child.exitCode === null) {
    return Promise.resolve(running.url);
  }
  if (running && running.root !== root) killChild();
  if (starting) return starting;

  starting = startServer(root).finally(() => {
    starting = null;
    updateStatusItem();
  });
  updateStatusItem();
  return starting;
}

function startServer(root) {
  return new Promise((resolve, reject) => {
    const entry = resolveServerEntry();
    if (!entry) {
      reject(new Error('could not find the readingroom server (bin/readingroom.js)'));
      return;
    }

    const args = ['--no-open', '-d', root];
    const port = vscode.workspace.getConfiguration('readingroom').get('port');
    if (Number.isInteger(port) && port >= 0 && port <= 65535) {
      args.push('-p', String(port));
    }

    output.appendLine(`starting: ${entry} ${args.join(' ')}`);
    // Run the server on VS Code's own Electron as plain Node. node-pty ships
    // N-API prebuilds, so the native terminal module loads fine under it and
    // users do not need a separate Node install.
    const child = spawn(process.execPath, [entry, ...args], {
      cwd: root,
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stderrTail = '';
    let settled = false;

    const timer = setTimeout(() => {
      if (!settled) fail(new Error(`server did not report a URL within ${START_TIMEOUT_MS / 1000}s (see Output → Reading Room)`));
    }, START_TIMEOUT_MS);

    function fail(err) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (child.exitCode === null) child.kill('SIGTERM');
      reject(err);
    }

    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      output.append(chunk);
      if (settled) return;
      const match = chunk.match(/url:\s+(http:\/\/\S+)/);
      if (match) {
        settled = true;
        clearTimeout(timer);
        running = { child, url: match[1], root };
        output.appendLine(`ready at ${match[1]} (pid ${child.pid})`);
        resolve(match[1]);
      }
    });

    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk) => {
      stderrTail = (stderrTail + chunk).slice(-2000);
      output.append(chunk);
    });

    child.on('error', (err) => fail(err));
    child.on('exit', (code, signal) => {
      output.appendLine(`server exited (code ${code}, signal ${signal})`);
      if (!settled) {
        fail(new Error(`server exited early (code ${code})${stderrTail ? `: ${stderrTail.trim().split('\n').pop()}` : ''}`));
        return;
      }
      if (running && running.child === child) {
        running = null;
        updateStatusItem();
        if (!stopping) {
          vscode.window.showWarningMessage('The Reading Room server stopped unexpectedly. Run "Reading Room: Open" to restart it.');
        }
      }
    });
  });
}

/**
 * Locate `bin/readingroom.js`. In repo development the extension folder sits
 * next to the sources; when packaged, the server is a bundled dependency.
 */
function resolveServerEntry() {
  const candidates = [
    path.join(extensionPath, '..', 'bin', 'readingroom.js'),
    path.join(extensionPath, 'node_modules', 'readingroom', 'bin', 'readingroom.js'),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

function killChild() {
  if (!running) return;
  const { child } = running;
  running = null;
  stopping = true;
  updateStatusItem();
  // SIGINT lets the CLI close the server (and any pty sessions) gracefully;
  // escalate if it ignores us. On Windows signals are termination anyway.
  child.kill('SIGINT');
  const escalate = setTimeout(() => {
    if (child.exitCode === null) child.kill('SIGTERM');
  }, STOP_GRACE_MS);
  child.once('exit', () => {
    clearTimeout(escalate);
    stopping = false;
  });
}

// ── opening the UI ──────────────────────────────────────────────────────────

async function openUrl(url) {
  const uri = vscode.Uri.parse(url);
  const openIn = vscode.workspace.getConfiguration('readingroom').get('openIn');
  if (openIn === 'externalBrowser') {
    await vscode.env.openExternal(uri);
    return;
  }
  try {
    await vscode.commands.executeCommand('simpleBrowser.show', uri);
  } catch {
    // Simple Browser is missing in some forks — fall back to the OS browser.
    await vscode.env.openExternal(uri);
  }
}

/**
 * Build a `/view/<path>` deep link for a file under the served root,
 * matching the web app's URL scheme (percent-encoded per segment).
 */
function viewUrlFor(baseUrl, root, fsPath) {
  if (!fsPath) return null;
  if (!SUPPORTED_EXTENSIONS.has(path.extname(fsPath).toLowerCase())) return null;
  const rel = path.relative(root, fsPath);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null;
  const encoded = rel.split(path.sep).map(encodeURIComponent).join('/');
  return baseUrl.replace(/\/+$/, '') + '/view/' + encoded;
}

// ── helpers ─────────────────────────────────────────────────────────────────

function workspaceRoot() {
  return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? null;
}

function activeFilePath() {
  return vscode.window.activeTextEditor?.document.uri.scheme === 'file'
    ? vscode.window.activeTextEditor.document.uri.fsPath
    : null;
}

function uriToPath(uri) {
  if (uri instanceof vscode.Uri && uri.scheme === 'file') return uri.fsPath;
  if (typeof uri === 'string') return vscode.Uri.parse(uri).fsPath;
  return activeFilePath();
}

function updateStatusItem() {
  if (!workspaceRoot()) {
    statusItem.hide();
    return;
  }
  statusItem.text = starting ? '$(sync~spin) Reading Room…' : '$(book) Reading Room';
  statusItem.tooltip = running
    ? `Open Reading Room (${running.url})`
    : 'Open Reading Room — doc browser for this workspace';
  statusItem.show();
}
