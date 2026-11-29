const { app, BrowserWindow, ipcMain, shell } = require('electron');
const http = require('node:http');
const crypto = require('node:crypto');
const path = require('node:path');

const GOOGLE_OAUTH_CLIENT_ID =
  '107223030727-tf1ealerg1d4rjimj1t88tefvltjj83c.apps.googleusercontent.com';

let mainWindow = null;

function isSafeExternalUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

function createMainWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 800,
    minHeight: 600,
    title: 'NoteNotes',
    icon: path.join(__dirname, '../build/icon.ico'),
    backgroundColor: '#09090b',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (isSafeExternalUrl(url)) {
      void shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  const devUrl = process.env.ELECTRON_START_URL || (!app.isPackaged ? 'http://localhost:3000' : '');
  if (!app.isPackaged && devUrl) {
    mainWindow.loadURL(devUrl).catch(() => {
      mainWindow.loadFile(path.join(__dirname, '../dist/index.html'));
    });
  } else {
    mainWindow.loadFile(path.join(__dirname, '../dist/index.html'));
  }

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

function buildOAuthCallbackHtml(port) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>NoteNotes Sign-In</title>
  <style>
    body {
      margin: 0;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      background: #09090b;
      color: #f4f4f5;
      display: flex;
      align-items: center;
      justify-content: center;
      min-height: 100vh;
    }
    .card {
      background: #18181b;
      border: 1px solid #27272a;
      border-radius: 14px;
      padding: 28px 32px;
      max-width: 420px;
      text-align: center;
      box-shadow: 0 20px 50px rgba(0, 0, 0, 0.5);
    }
    h2 { margin: 0 0 10px; font-size: 20px; color: #22d3ee; }
    p { margin: 0; font-size: 14px; line-height: 1.5; color: #a1a1aa; }
  </style>
</head>
<body>
  <div class="card">
    <h2 id="title">Completing Google Sign-In...</h2>
    <p id="message">Sending authentication response back to NoteNotes.</p>
  </div>
  <script>
    (function () {
      var titleEl = document.getElementById('title');
      var msgEl = document.getElementById('message');
      try {
        var hashParams = new URLSearchParams(window.location.hash ? window.location.hash.slice(1) : '');
        var queryParams = new URLSearchParams(window.location.search || '');
        var payload = {
          idToken: hashParams.get('id_token') || queryParams.get('id_token') || '',
          accessToken: hashParams.get('access_token') || queryParams.get('access_token') || '',
          error: hashParams.get('error') || queryParams.get('error') || '',
          errorDescription: hashParams.get('error_description') || queryParams.get('error_description') || ''
        };
        fetch('http://localhost:${port}/callback', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        })
          .then(function (res) {
            if (!res.ok) throw new Error('Callback rejected with HTTP ' + res.status);
            if (payload.error || !payload.idToken) {
              titleEl.textContent = 'Google Sign-In Failed';
              titleEl.style.color = '#f87171';
              msgEl.textContent = payload.errorDescription || payload.error || 'Missing ID token.';
            } else {
              titleEl.textContent = 'Signed in to NoteNotes';
              msgEl.textContent = 'You can close this browser tab and return to the app.';
            }
          })
          .catch(function (err) {
            titleEl.textContent = 'Sign-In Callback Error';
            titleEl.style.color = '#f87171';
            msgEl.textContent = err && err.message ? err.message : 'Could not communicate with NoteNotes.';
          });
      } catch (err) {
        titleEl.textContent = 'Sign-In Error';
        titleEl.style.color = '#f87171';
        msgEl.textContent = err && err.message ? err.message : 'Unexpected browser callback error.';
      }
    })();
  </script>
</body>
</html>`;
}

function runGoogleOAuthFlow(rawScopes) {
  const scopes = Array.isArray(rawScopes)
    ? rawScopes.filter((s) => typeof s === 'string' && s.trim().length > 0).map((s) => s.trim())
    : [];

  return new Promise((resolve, reject) => {
    let settled = false;
    let timeoutId = null;

    const server = http.createServer((req, res) => {
      const requestUrl = req.url || '/';

      if (req.method === 'GET' && (requestUrl === '/' || requestUrl.startsWith('/?'))) {
        const address = server.address();
        const activePort = typeof address === 'object' && address ? address.port : 0;
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        res.end(buildOAuthCallbackHtml(activePort));
        return;
      }

      if (req.method === 'POST' && requestUrl.startsWith('/callback')) {
        let body = '';
        let tooLarge = false;

        req.on('data', (chunk) => {
          body += chunk;
          if (body.length > 65536) {
            tooLarge = true;
            req.destroy();
          }
        });

        req.on('end', () => {
          if (tooLarge) {
            res.writeHead(413, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: false, error: 'Payload too large' }));
            finishWithError(new Error('Google OAuth callback payload exceeded limit.'));
            return;
          }

          let parsed = {};
          try {
            parsed = JSON.parse(body || '{}');
          } catch {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: false, error: 'Invalid JSON payload' }));
            finishWithError(new Error('Invalid JSON received from Google OAuth callback.'));
            return;
          }

          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true }));

          if (parsed.error || !parsed.idToken) {
            const msg =
              parsed.errorDescription ||
              parsed.error ||
              'Missing ID token from Google sign-in.';
            finishWithError(new Error(msg));
            return;
          }

          finishWithSuccess({
            idToken: parsed.idToken,
            accessToken: parsed.accessToken || null,
          });
        });
        return;
      }

      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('Not found');
    });

    const cleanup = () => {
      if (timeoutId) {
        clearTimeout(timeoutId);
        timeoutId = null;
      }
      try {
        server.close();
      } catch {
        // Ignore server close errors
      }
      if (mainWindow && !mainWindow.isDestroyed()) {
        if (mainWindow.isMinimized()) mainWindow.restore();
        mainWindow.focus();
      }
    };

    const finishWithSuccess = (result) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(result);
    };

    const finishWithError = (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err instanceof Error ? err : new Error(String(err)));
    };

    server.on('error', (err) => {
      finishWithError(err);
    });

    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address !== 'object') {
        finishWithError(new Error('Failed to bind temporary localhost OAuth callback server.'));
        return;
      }

      const port = address.port;
      const redirectUri = `http://localhost:${port}`;
      const nonce = crypto.randomUUID();
      const allScopes = ['openid', 'email', 'profile', ...scopes].join(' ');

      const authUrl = new URL('https://accounts.google.com/o/oauth2/v2/auth');
      authUrl.searchParams.set('client_id', GOOGLE_OAUTH_CLIENT_ID);
      authUrl.searchParams.set('redirect_uri', redirectUri);
      authUrl.searchParams.set('response_type', 'id_token token');
      authUrl.searchParams.set('scope', allScopes);
      authUrl.searchParams.set('nonce', nonce);
      authUrl.searchParams.set('prompt', 'consent');

      timeoutId = setTimeout(() => {
        finishWithError(new Error('Google sign-in timed out after 3 minutes. Please try again.'));
      }, 3 * 60 * 1000);

      shell.openExternal(authUrl.toString()).catch((err) => {
        finishWithError(err);
      });
    });
  });
}

ipcMain.handle('auth:google-sign-in', async (_event, scopes) => {
  return runGoogleOAuthFlow(scopes);
});

ipcMain.handle('shell:open-external', async (_event, url) => {
  if (!isSafeExternalUrl(url)) {
    throw new Error('Blocked unsafe external URL.');
  }
  await shell.openExternal(url);
});

ipcMain.handle('app:get-version', () => app.getVersion());

app.whenReady().then(() => {
  createMainWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createMainWindow();
    }
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
