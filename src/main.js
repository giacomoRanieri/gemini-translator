import { app, BrowserWindow, ipcMain, screen, session, systemPreferences } from 'electron';
import dotenv from 'dotenv';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { LiveTranslateSession } from './gemini-session.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = path.resolve(__dirname, '..');

// Load .env and .env.local without overriding existing environment variables.
dotenv.config({ path: path.join(PROJECT_ROOT, '.env'), quiet: true });
dotenv.config({ path: path.join(PROJECT_ROOT, '.env.local'), quiet: true });

let mainWindow = null;
let liveSession = null;
let isQuitting = false;

function sendToRenderer(channel, payload) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, payload);
  }
}

function applyFullscreenOverlay(win) {
  win.setFullScreenable(false);
  win.setVisibleOnAllWorkspaces(true, {
    visibleOnFullScreen: true,
    skipTransformProcessType: true,
  });
  win.setAlwaysOnTop(true, 'screen-saver', 1);
}

function createWindow() {
  const width = 720;
  const height = 148;
  const { bounds } = screen.getPrimaryDisplay();
  const x = bounds.x + Math.round((bounds.width - width) / 2);
  const y = bounds.y + bounds.height - height - 28;

  mainWindow = new BrowserWindow({
    width,
    height,
    minWidth: 420,
    minHeight: 84,
    x,
    y,
    skipTaskbar: true,
    show: false,
    transparent: true,
    frame: false,
    hasShadow: false,
    backgroundColor: '#00000000',
    alwaysOnTop: true,
    resizable: true,
    maximizable: false,
    fullscreenable: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  applyFullscreenOverlay(mainWindow);

  mainWindow.once('ready-to-show', () => {
    if (!mainWindow || mainWindow.isDestroyed()) {
      return;
    }
    applyFullscreenOverlay(mainWindow);
    mainWindow.showInactive();
    mainWindow.moveTop();
  });

  const smokeExitMs = Number(process.env.SMOKE_TEST_EXIT_MS || '0');
  if (smokeExitMs > 0) {
    let sawFailure = false;
    mainWindow.webContents.on('did-fail-load', (_e, code, desc) => {
      console.error(`did-fail-load: ${code} ${desc}`);
      sawFailure = true;
    });
    mainWindow.webContents.on('console-message', (details) => {
      if (details.level >= 3 || details.level === 'error') {
        console.error(`renderer console error: ${details.message}`);
        sawFailure = true;
      }
    });
    mainWindow.webContents.once('did-finish-load', () => {
      setTimeout(() => {
        app.exit(sawFailure ? 1 : 0);
      }, smokeExitMs);
    });
  }

  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));

  mainWindow.on('close', async (event) => {
    if (!isQuitting && liveSession?.isActive) {
      event.preventDefault();
      isQuitting = true;
      try {
        await liveSession.stop();
      } catch {
        // Ignore cleanup errors on close.
      }
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.destroy();
      }
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

async function ensureMicrophoneAccess() {
  if (process.platform !== 'darwin') {
    return true;
  }
  const status = systemPreferences.getMediaAccessStatus('microphone');
  if (status === 'granted') {
    return true;
  }
  return systemPreferences.askForMediaAccess('microphone');
}

function setupPermissions() {
  session.defaultSession.setPermissionCheckHandler((webContents, permission) => {
    const url = webContents?.getURL() || '';
    return permission === 'media' && url.startsWith('file://');
  });

  session.defaultSession.setPermissionRequestHandler((webContents, permission, callback) => {
    const url = webContents?.getURL() || '';
    callback(permission === 'media' && url.startsWith('file://'));
  });
}

function setupIpc() {
  ipcMain.handle('translator:start', async () => {
    try {
      const hasMic = await ensureMicrophoneAccess();
      if (!hasMic) {
        const msg = 'Permesso microfono negato. Abilitalo in Impostazioni di Sistema > Privacy e sicurezza > Microfono.';
        sendToRenderer('translator:status', { status: 'error', detail: 'Microfono negato' });
        sendToRenderer('translator:error', msg);
        return { ok: false, error: msg };
      }

      if (liveSession?.isActive) {
        return { ok: true };
      }

      liveSession = new LiveTranslateSession({
        apiKey: process.env.GEMINI_API_KEY || '',
        targetLanguageCode: 'en',
        echoTargetLanguage: true,
        onStatus: (status, detail) => sendToRenderer('translator:status', { status, detail }),
        onSubtitle: (state) => sendToRenderer('translator:subtitle', state),
        onError: (message) => sendToRenderer('translator:error', message),
      });

      await liveSession.start();
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err?.message || 'Errore avvio traduzione' };
    }
  });

  ipcMain.handle('translator:stop', async () => {
    if (liveSession) {
      await liveSession.stop();
    } else {
      sendToRenderer('translator:status', { status: 'idle', detail: 'Pronto' });
    }
    return { ok: true };
  });

  ipcMain.on('translator:audio-chunk', (_event, pcmBytes) => {
    if (liveSession && pcmBytes) {
      liveSession.sendAudioChunk(pcmBytes);
    }
  });

  ipcMain.on('window:close', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.close();
    }
  });
}

app.whenReady().then(() => {
  if (process.platform === 'darwin') {
    if (typeof app.setActivationPolicy === 'function') {
      app.setActivationPolicy('accessory');
    } else {
      app.dock?.hide();
    }
  }
  setupPermissions();
  setupIpc();
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on('before-quit', async (event) => {
  if (!isQuitting && liveSession?.isActive) {
    event.preventDefault();
    isQuitting = true;
    try {
      await liveSession.stop();
    } catch {
      // Ignore cleanup errors on quit.
    }
    app.quit();
  }
});

app.on('window-all-closed', () => {
  app.quit();
});
