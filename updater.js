// Actualizaciones automáticas desde GitHub Releases (repositorio público, sin token).
// La app revisa al abrirse, cada 30 minutos y cada vez que vuelve a tener internet.
const { app, dialog, net, shell } = require('electron');
const { autoUpdater } = require('electron-updater');

const REPO = 'juanpa24fb/mindalae-upec';
const IS_MAC = process.platform === 'darwin';
let getWin = () => null, installOnClose = false, notified = '', online = null, busy = false;

autoUpdater.autoDownload = !IS_MAC;          // macOS sin firma de Apple no puede instalarse sola
autoUpdater.autoInstallOnAppQuit = !IS_MAC;  // Windows: se instala al cerrar la app
autoUpdater.allowPrerelease = false;
autoUpdater.logger = null;

function status(text) {
  const w = getWin();
  if (w && !w.isDestroyed()) w.webContents.send('update:status', text);
}

async function check() {
  if (busy || !app.isPackaged) return;
  busy = true;
  try { await autoUpdater.checkForUpdates(); } catch { /* sin internet o GitHub no responde: se reintenta luego */ }
  busy = false;
}

autoUpdater.on('update-available', async (info) => {
  status(`Nueva versión ${info.version} disponible`);
  if (!IS_MAC || notified === info.version) return;
  notified = info.version;
  const w = getWin();
  const r = await dialog.showMessageBox(w, {
    type: 'info', buttons: ['Descargar', 'Más tarde'], defaultId: 0, cancelId: 1,
    title: 'Actualización disponible',
    message: `Mindalae UPEC ${info.version} está disponible (tienes la ${app.getVersion()}).`,
    detail: 'Se abrirá la página de descarga. Abre el .dmg y arrastra la app a Aplicaciones para reemplazar la anterior.',
  });
  if (r.response === 0) shell.openExternal(`https://github.com/${REPO}/releases/latest`);
});

autoUpdater.on('download-progress', (p) => status(`Descargando actualización… ${Math.round(p.percent)} %`));

autoUpdater.on('update-downloaded', async (info) => {
  status(`Actualización ${info.version} lista: se instalará al cerrar`);
  if (notified === info.version) return;
  notified = info.version;
  const w = getWin();
  const r = await dialog.showMessageBox(w, {
    type: 'info', buttons: ['Reiniciar y actualizar', 'Al cerrar la app'], defaultId: 0, cancelId: 1,
    title: 'Actualización lista',
    message: `Mindalae UPEC ${info.version} ya se descargó.`,
    detail: 'Si estás en pleno evento elige "Al cerrar la app": se instalará sola la próxima vez que cierres el programa.',
  });
  if (r.response === 0) { installOnClose = true; if (w && !w.isDestroyed()) w.close(); }
});

function start(winGetter) {
  getWin = winGetter;
  if (!app.isPackaged) return;
  setTimeout(check, 5000);
  setInterval(check, 30 * 60 * 1000);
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

module.exports = { start, quit, check };
