// Actualizaciones automáticas desde GitHub Releases (repositorio público, sin token).
// Revisa al abrirse, cada 5 minutos, cada vez que vuelve el internet y cuando el usuario pulsa
// "Buscar actualizaciones". No hace falta cerrar el programa para que detecte una versión nueva.
const { app, net, shell } = require('electron');
const { autoUpdater } = require('electron-updater');

const REPO = 'juanpa24fb/mindalae-upec';
const IS_MAC = process.platform === 'darwin';
const EVERY_MIN = 5;
let getWin = () => null, installOnClose = false, online = null, busy = false;
// Estado que ve la interfaz: idle | checking | none | available | downloading | ready | error | dev
let state = { state: 'idle', version: app.getVersion(), latest: null, percent: 0, mac: IS_MAC, checkedAt: null, error: null };

autoUpdater.autoDownload = !IS_MAC;          // macOS sin firma de Apple no puede instalarse sola
autoUpdater.autoInstallOnAppQuit = !IS_MAC;  // Windows: si no se pulsa "Actualizar ahora", se instala al cerrar
autoUpdater.allowPrerelease = false;
autoUpdater.logger = null;

function set(patch) {
  state = Object.assign({}, state, patch);
  const w = getWin();
  if (w && !w.isDestroyed()) w.webContents.send('update:state', state);
}

async function check(manual = false) {
  if (!app.isPackaged) { set({ state: 'dev', checkedAt: Date.now() }); return state; }
  if (busy || state.state === 'ready' || state.state === 'downloading') return state;
  busy = true;
  if (manual || state.state !== 'available') set({ state: 'checking', error: null });
  try {
    const r = await autoUpdater.checkForUpdates();
    // Si no hay versión nueva, 'update-not-available' deja el estado en 'none'
    if (!r || !r.updateInfo) set({ state: 'none', checkedAt: Date.now() });
  } catch (e) {
    set({ state: 'error', checkedAt: Date.now(), error: isOffline() ? 'Sin internet' : 'No se pudo revisar GitHub' });
  }
  busy = false;
  return state;
}
function isOffline() { try { return !net.isOnline(); } catch { return false; } }

autoUpdater.on('update-not-available', () => set({ state: 'none', checkedAt: Date.now() }));
autoUpdater.on('update-available', (info) => set({ state: IS_MAC ? 'available' : 'downloading', latest: info.version, percent: 0, checkedAt: Date.now() }));
autoUpdater.on('download-progress', (p) => set({ state: 'downloading', percent: Math.round(p.percent) }));
autoUpdater.on('update-downloaded', (info) => set({ state: 'ready', latest: info.version, percent: 100 }));
autoUpdater.on('error', () => { if (state.state === 'downloading') set({ state: 'error', error: 'Falló la descarga, se reintentará' }); });

// Botón "Actualizar ahora": Windows reinicia e instala; Mac abre la página de descarga
function install() {
  if (IS_MAC) { shell.openExternal(`https://github.com/${REPO}/releases/latest`); return; }
  if (state.state !== 'ready') return;
  installOnClose = true;
  const w = getWin();
  if (w && !w.isDestroyed()) w.close(); // la ventana guarda el proyecto y luego llama a quit()
}

function start(winGetter) {
  getWin = winGetter;
  if (!app.isPackaged) { set({ state: 'dev' }); return; }
  setTimeout(() => check(), 4000);
  setInterval(() => check(), EVERY_MIN * 60 * 1000);
  // Detecta cuando vuelve el internet y revisa de inmediato
  setInterval(() => {
    const now = net.isOnline();
    if (now && online === false) check();
    online = now;
  }, 15000);
}

// Se llama cuando la ventana ya se cerró (después de guardar el proyecto)
function quit() {
  if (installOnClose) { setImmediate(() => autoUpdater.quitAndInstall(true, true)); return; }
  app.quit();
}

module.exports = { start, quit, check, install, getState: () => state };
