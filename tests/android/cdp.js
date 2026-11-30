'use strict';
/* Chrome DevTools protocol client for the app's Android WebView. The WebView exposes its DevTools socket as
 * "webview_devtools_remote_<pid>"; device.js forwards it to a local port (adb forward) and this file speaks to it.
 *
 *   const { connect } = require('./cdp');
 *   const page = await connect(9222);              // the app's page target
 *   await page.eval('document.title');             // value of a JS expression (promises are awaited)
 *   page.on('Runtime.exceptionThrown', e => ...);  // any protocol event
 *   await page.send('Page.reload');
 *   page.close();
 *
 * CLI (expression from stdin, result printed as JSON):  echo "location.href" | node tests/android/cdp.js [port]
 * The WebView only accepts a scripted video.play() after a real touch (autoplay policy), so use adb input for that. */
const http = require('http');

const getJson = (url) =>
  new Promise((resolve, reject) => {
    const req = http.get(url, { timeout: 4000 }, (res) => {
      let body = '';
      res.on('data', (chunk) => (body += chunk));
      res.on('end', () => {
        try {
          resolve(JSON.parse(body));
        } catch (error) {
          reject(error);
        }
      });
    });
    req.on('timeout', () => req.destroy(new Error('DevTools endpoint timed out')));
    req.on('error', reject);
  });

class Session {
  constructor(ws) {
    this.ws = ws;
    this.nextId = 0;
    this.waiting = new Map();
    this.listeners = new Map();
    this.closed = false;
    ws.onmessage = (event) => {
      const message = JSON.parse(event.data);
      if (message.id && this.waiting.has(message.id)) {
        const { resolve, reject } = this.waiting.get(message.id);
        this.waiting.delete(message.id);
        if (message.error) reject(new Error(`${message.error.message} (${message.error.code})`));
        else resolve(message.result);
      } else if (message.method) {
        for (const listener of this.listeners.get(message.method) || []) listener(message.params);
      }
    };
    ws.onclose = () => {
      this.closed = true;
      for (const { reject } of this.waiting.values()) reject(new Error('DevTools connection closed'));
      this.waiting.clear();
    };
  }

  send(method, params = {}, timeoutMs = 60000) {
    return new Promise((resolve, reject) => {
      if (this.closed) return reject(new Error('DevTools connection closed'));
      const id = ++this.nextId;
      const timer = setTimeout(() => {
        this.waiting.delete(id);
        reject(new Error(`${method} timed out after ${timeoutMs} ms`));
      }, timeoutMs);
      this.waiting.set(id, {
        resolve: (value) => (clearTimeout(timer), resolve(value)),
        reject: (error) => (clearTimeout(timer), reject(error))
      });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  on(method, listener) {
    if (!this.listeners.has(method)) this.listeners.set(method, []);
    this.listeners.get(method).push(listener);
  }

  /** Value of a JS expression run in the page, as a user gesture so media and fullscreen calls are allowed. */
  async eval(expression, { timeoutMs = 60000, gesture = true } = {}) {
    const result = await this.send(
      'Runtime.evaluate',
      { expression, awaitPromise: true, returnByValue: true, userGesture: gesture },
      timeoutMs
    );
    if (result.exceptionDetails) {
      const detail = result.exceptionDetails;
      throw new Error(`page exception: ${detail.exception?.description || detail.text}`);
    }
    return result.result.value;
  }

  close() {
    try {
      this.ws.close();
    } catch {
      // already closed
    }
  }
}

const open = (url) =>
  new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    ws.onopen = () => resolve(new Session(ws));
    ws.onerror = () => reject(new Error(`cannot open ${url}`));
  });

/** The app's live page target. The WebView keeps targets of pages it has destroyed (after a renderer crash, a reload...)
 *  in its list, so each candidate has to answer a trivial evaluation before it is used. */
async function connect(port = 9222) {
  const pages = (await getJson(`http://127.0.0.1:${port}/json`)).filter((target) => target.type === 'page');
  if (!pages.length) throw new Error('no WebView page on the DevTools port');
  let last;
  for (const target of pages) {
    let session;
    try {
      session = await open(target.webSocketDebuggerUrl);
      if ((await session.eval('1', { timeoutMs: 2000, gesture: false })) === 1) return session;
    } catch (error) {
      last = error;
    }
    if (session) session.close();
  }
  throw new Error(`no WebView page answers: ${last ? last.message : 'unknown'}`);
}

/** The browser target: process-level questions (SystemInfo.getProcessInfo lists the renderer's pid). */
async function connectBrowser(port = 9222) {
  const version = await getJson(`http://127.0.0.1:${port}/json/version`);
  return open(version.webSocketDebuggerUrl);
}

module.exports = { connect, connectBrowser, getJson };

if (require.main === module) {
  (async () => {
    let expression = '';
    process.stdin.setEncoding('utf8');
    for await (const chunk of process.stdin) expression += chunk;
    const page = await connect(Number(process.argv[2]) || 9222);
    try {
      console.log(JSON.stringify(await page.eval(expression), null, 1));
    } finally {
      page.close();
    }
    process.exit(0);
  })().catch((error) => {
    console.error(`FAILED ${error.message}`);
    process.exit(1);
  });
}
