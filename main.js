// Mindalae UPEC — proceso principal (Electron)
const { app, BrowserWindow, ipcMain, dialog, globalShortcut, shell, session } = require('electron');
const path = require('path');
const fs = require('fs');
const remote = require('./remote-server');
const os = require('os');
const { execFile } = require('child_process');
const updater = require('./updater');

// Carpeta de datos: conserva los proyectos de versiones anteriores (UPEC Sonidos)
(() => {
  const base = app.getPath('appData');
  const found = ['Mindalae UPEC', 'upec-sonidos', 'UPEC Sonidos'].map((n) => path.join(base, n))
    .find((d) => fs.existsSync(path.join(d, 'proyecto.json')));
  app.setPath('userData', found || path.join(base, 'Mindalae UPEC'));
})();
if (process.platform === 'win32') app.setAppUserModelId('ec.edu.upec.mindalae');

const DATA_DIR = () => app.getPath('userData');
const LIB_DIR = () => path.join(DATA_DIR(), 'biblioteca');
const PROJECT_FILE = () => path.join(DATA_DIR(), 'proyecto.json');
// En la app empaquetada los audios viven fuera del .asar (resources/sonidos)
const BUNDLED = app.isPackaged ? path.join(process.resourcesPath, 'sonidos') : path.join(__dirname, 'assets', 'sonidos');
const AUDIO_EXT = ['mp3', 'wav', 'ogg', 'oga', 'flac', 'm4a', 'aac', 'opus', 'webm'];

let win = null;

// Una sola copia abierta: si se abre otra vez, se trae al frente la ventana existente
if (!app.requestSingleInstanceLock()) { app.exit(0); }
app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); } });

function uid() { return Math.random().toString(36).slice(2, 10); }

const LIB_VERSION = 3;
const BUNDLED_MANIFEST = path.join(__dirname, 'assets', 'biblioteca.json');
const OLD_SYNTH = ['Aplausos.wav', 'Campana.wav', 'Cuenta regresiva.wav', 'Fanfarria.wav', 'Redoble y platillo.wav', 'Respuesta correcta.wav', 'Respuesta incorrecta.wav', 'Silbato.wav', 'Timbre de inicio.wav'];
const PAD_KEYS = '1234567890QWERTYUIOPASDFGHJKLZXCVBNM'.split('');

function shade(hex, i) {
  // Variación suave del color de la pestaña para distinguir botones vecinos
  const n = parseInt(hex.slice(1), 16); const f = [0, -0.12, 0.1, -0.06][i % 4];
  const ch = (v) => Math.max(0, Math.min(255, Math.round(f < 0 ? v * (1 + f) : v + (255 - v) * f)));
  return '#' + [n >> 16, (n >> 8) & 255, n & 255].map((v) => ch(v).toString(16).padStart(2, '0')).join('');
}

function bundledBanks() {
  const m = JSON.parse(fs.readFileSync(BUNDLED_MANIFEST, 'utf8'));
  return m.banks.map((bank) => ({
    id: uid(), name: bank,
    pads: m.sounds.filter((x) => x.bank === bank).map((x, i) => ({
      id: uid(), name: x.name, file: x.file, color: shade(m.colors[bank] || '#1e88e5', i), hotkey: PAD_KEYS[i] || '',
      volume: 1, loop: !!x.loop, mode: x.mode || 'restart', fadeIn: x.fadeIn || 0, fadeOut: x.fadeOut || 0, start: 0, end: 0,
    })),
  }));
}

// Busca un audio primero en la biblioteca del usuario y luego en los incluidos
function soundPath(file) {
  const f = path.basename(file || '');
  for (const dir of [LIB_DIR(), BUNDLED]) { const p = path.join(dir, f); if (f && fs.existsSync(p)) return p; }
  return null;
}

function copyBundledSounds() {
  try { fs.copyFileSync(path.join(__dirname, 'assets', 'CREDITOS.txt'), path.join(DATA_DIR(), 'CREDITOS de sonidos.txt')); } catch {}
}

function defaultProject() {
  return {
    version: 1, libraryVersion: LIB_VERSION,
    settings: { master: 1, outputDeviceId: '', stopFade: 1.5, ttsVoice: '', ttsRate: 1, ttsDuck: true, globalHotkeys: false, limiter: true },
    banks: [...bundledBanks(), { id: uid(), name: 'Mis sonidos', pads: [] }],
    cueList: [],
    ttsPhrases: [
      'Bienvenidos a la Universidad Politécnica Estatal del Carchi.',
      'Por favor, tomen asiento. El evento está por comenzar.',
      'Les pedimos un fuerte aplauso.',
      'Gracias por su asistencia.',
    ],
  };
}

// Actualiza proyectos creados con la versión anterior (sonidos sintéticos)
function migrate(project) {
  const v = project.libraryVersion || 1;
  if (v >= LIB_VERSION) return project;
  if (v === 2) {
    // v2 → v3: añade las pestañas nuevas (música) sin tocar lo que el usuario ya tiene
    const have = new Set(project.banks.map((b) => b.name));
    const add = bundledBanks().filter((b) => !have.has(b.name));
    const mine = project.banks.findIndex((b) => b.name === 'Mis sonidos');
    project.banks.splice(mine >= 0 ? mine : project.banks.length, 0, ...add);
    project.libraryVersion = LIB_VERSION;
    return project;
  }
  const removed = new Set();
  for (const b of project.banks || []) {
    b.pads = (b.pads || []).filter((p) => { if (OLD_SYNTH.includes(p.file)) { removed.add(p.id); return false; } return true; });
  }
  const userBanks = (project.banks || []).filter((b) => b.pads.length);
  project.banks = [...bundledBanks(), ...(userBanks.length ? userBanks : [{ id: uid(), name: 'Mis sonidos', pads: [] }])];
  project.cueList = (project.cueList || []).filter((c) => !removed.has(c.padId));
  project.settings = Object.assign({ limiter: true }, project.settings || {});
  project.libraryVersion = LIB_VERSION;
  return project;
}

function isAudio(f) { return AUDIO_EXT.includes(path.extname(f).slice(1).toLowerCase()); }

function ensureData() {
  fs.mkdirSync(LIB_DIR(), { recursive: true });
  copyBundledSounds();
  if (!fs.existsSync(PROJECT_FILE())) fs.writeFileSync(PROJECT_FILE(), JSON.stringify(defaultProject(), null, 2));
}

function uniqueName(dir, name) {
  const p = path.parse(name);
  let candidate = name, i = 2;
  while (fs.existsSync(path.join(dir, candidate))) candidate = `${p.name} (${i++})${p.ext}`;
  return candidate;
}

function importFiles(paths) {
  const out = [];
  for (const src of paths || []) {
    try {
      if (!src || !isAudio(src) || !fs.statSync(src).isFile()) continue;
      // Si el archivo ya está en la biblioteca, no lo duplicamos
      if ([LIB_DIR(), BUNDLED].some((d) => path.dirname(path.resolve(src)) === path.resolve(d))) { out.push({ name: path.parse(src).name, file: path.basename(src) }); continue; }
      const name = uniqueName(LIB_DIR(), path.basename(src));
      fs.copyFileSync(src, path.join(LIB_DIR(), name));
      out.push({ name: path.parse(src).name, file: name });
    } catch (e) { console.error('import', src, e); }
  }
  return out;
}

function createWindow() {
  win = new BrowserWindow({
    width: 1480, height: 900, minWidth: 380, minHeight: 560,
    backgroundColor: '#07120d', title: `Mindalae UPEC ${app.getVersion()}`,
    icon: path.join(__dirname, 'assets', 'icon.png'),
    autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, backgroundThrottling: false, autoplayPolicy: 'no-user-gesture-required' },
  });
  win.removeMenu();
  win.on('page-title-updated', (e) => e.preventDefault());
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.on('close', (e) => {
    if (win.__allowClose) return;
    e.preventDefault();
    win.webContents.send('app:before-close');
    setTimeout(() => { if (win && !win.isDestroyed()) { win.__allowClose = true; win.close(); } }, 1500);
  });
}

// ---------- IPC ----------
ipcMain.handle('project:load', () => {
  ensureData();
  let project;
  try { project = JSON.parse(fs.readFileSync(PROJECT_FILE(), 'utf8')); } catch { project = defaultProject(); }
  const before = project.libraryVersion || 1;
  project = migrate(project);
  if (before !== project.libraryVersion) fs.writeFileSync(PROJECT_FILE(), JSON.stringify(project, null, 2));
  return { project, libraryDir: LIB_DIR(), migrated: before !== project.libraryVersion };
});
ipcMain.handle('project:save', (_e, project) => {
  const tmp = PROJECT_FILE() + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(project, null, 2));
  fs.renameSync(tmp, PROJECT_FILE());
  return true;
});
ipcMain.handle('files:import', (_e, paths) => importFiles(paths));
ipcMain.handle('files:pick', async () => {
  const r = await dialog.showOpenDialog(win, {
    title: 'Elegir sonidos', properties: ['openFile', 'multiSelections'],
    filters: [{ name: 'Audio', extensions: AUDIO_EXT }],
  });
  return r.canceled ? [] : importFiles(r.filePaths);
});
ipcMain.handle('files:read', (_e, file) => { const p = soundPath(file); return p ? fs.readFileSync(p) : null; });
ipcMain.handle('files:exists', (_e, file) => !!soundPath(file));
ipcMain.handle('library:open', () => shell.openPath(LIB_DIR()));
ipcMain.handle('credits:open', () => shell.openPath(path.join(DATA_DIR(), 'CREDITOS de sonidos.txt')));
ipcMain.handle('library:restore', () => bundledBanks());

ipcMain.handle('project:export', async (_e, project) => {
  const r = await dialog.showOpenDialog(win, { title: 'Elige dónde guardar la copia del proyecto', properties: ['openDirectory', 'createDirectory'] });
  if (r.canceled || !r.filePaths[0]) return null;
  const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
  const dest = path.join(r.filePaths[0], `Mindalae UPEC - proyecto ${stamp}`);
  fs.mkdirSync(path.join(dest, 'sonidos'), { recursive: true });
  const used = new Set();
  for (const b of project.banks) for (const p of b.pads) if (p.file) used.add(p.file);
  for (const f of used) {
    const src = soundPath(f);
    if (src) fs.copyFileSync(src, path.join(dest, 'sonidos', f));
  }
  fs.writeFileSync(path.join(dest, 'proyecto.json'), JSON.stringify(project, null, 2));
  shell.showItemInFolder(path.join(dest, 'proyecto.json'));
  return dest;
});
ipcMain.handle('project:import', async () => {
  const r = await dialog.showOpenDialog(win, {
    title: 'Abrir proyecto (archivo proyecto.json de una copia exportada)', properties: ['openFile'],
    filters: [{ name: 'Proyecto Mindalae UPEC', extensions: ['json'] }],
  });
  if (r.canceled || !r.filePaths[0]) return null;
  const file = r.filePaths[0];
  const project = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!project.banks) throw new Error('El archivo no es un proyecto válido');
  const sdir = path.join(path.dirname(file), 'sonidos');
  if (fs.existsSync(sdir)) {
    for (const f of fs.readdirSync(sdir)) {
      const dst = path.join(LIB_DIR(), f);
      if (!soundPath(f)) fs.copyFileSync(path.join(sdir, f), dst);
    }
  }
  return project;
});

// Control remoto (celular/tablet por la red local, sin internet)
// Nombre de la red WiFi a la que está conectada la PC (sin permisos de administrador)
function wifiName() {
  return new Promise((resolve) => {
    if (process.platform !== 'win32') return resolve(null);
    execFile('cmd.exe', ['/d', '/c', 'chcp 65001>nul & netsh wlan show interfaces'], { timeout: 4000, windowsHide: true }, (err, out) => {
      if (err) return resolve(null);
      const m = String(out).match(/^\s*SSID\s*:\s*(.+?)\s*$/m);
      resolve(m ? m[1] : null);
    });
  });
}
async function fullInfo() {
  const i = await remote.info();
  if (i.running) i.ssid = await wifiName();
  return i;
}

// Vigila la red: si la PC se conecta a otro WiFi u hotspot, el QR se actualiza solo
let netSig = '', netTimer = null;
async function netSignature() { return (await remote.lanIPs()).map((x) => x.address + (x.primary ? '*' : '')).join(',') + '|' + (await wifiName()); }
function watchNetwork(on) {
  clearInterval(netTimer); netTimer = null;
  if (!on) return;
  netSignature().then((sig) => { netSig = sig; });
  netTimer = setInterval(async () => {
    if (!remote.running()) return;
    const sig = await netSignature();
    if (sig !== netSig) { netSig = sig; const i = await fullInfo(); if (win && !win.isDestroyed()) win.webContents.send('remote:netchange', i); }
  }, 3000);
}

ipcMain.handle('remote:start', async () => { const r = await remote.start((cmd) => win && win.webContents.send('remote:cmd', cmd)); watchNetwork(true); return r; });
ipcMain.handle('remote:stop', () => { watchNetwork(false); return remote.stop(); });
ipcMain.handle('remote:info', () => fullInfo());
ipcMain.on('remote:state', (_e, state) => remote.setState(state));
ipcMain.handle('remote:hotspot', () => shell.openExternal('ms-settings:network-mobilehotspot'));

// ---- Firewall de Windows: diagnóstico (sin permisos) y reparación (pide administrador) ----
function ps(script, timeout = 20000) {
  return new Promise((resolve) => {
    if (process.platform !== 'win32') return resolve({ ok: false, out: '', err: 'no-windows' });
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
      { timeout, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (err, out, errOut) => resolve({ ok: !err, out: String(out || ''), err: String(errOut || (err && err.message) || '') }));
  });
}
const psq = (s) => "'" + String(s).replace(/'/g, "''") + "'";
ipcMain.handle('remote:diagnose', async () => {
  if (process.platform !== 'win32') return { supported: false };
  const exe = process.execPath;
  const r = await ps(`$ErrorActionPreference='SilentlyContinue'
$exe=${psq(exe)}
$rules=@(Get-NetFirewallApplicationFilter | Where-Object { $_.Program -ieq $exe } | Get-NetFirewallRule | Where-Object { $_.Direction -eq 'Inbound' -and $_.Enabled -eq 'True' } | ForEach-Object { @{name=$_.DisplayName; action=$_.Action.ToString(); profile=$_.Profile.ToString()} })
$ports=@(Get-NetFirewallRule -DisplayName 'Mindalae UPEC (control remoto)' | Where-Object { $_.Enabled -eq 'True' } | ForEach-Object { @{action=$_.Action.ToString(); profile=$_.Profile.ToString()} })
$prof=@(Get-NetConnectionProfile | ForEach-Object { @{alias=$_.InterfaceAlias; category=$_.NetworkCategory.ToString(); name=$_.Name} })
@{rules=$rules; ports=$ports; profiles=$prof} | ConvertTo-Json -Depth 4 -Compress`, 30000);
  try {
    const j = JSON.parse(r.out.trim() || '{}');
    const arr = (x) => (Array.isArray(x) ? x : x ? [x] : []);
    const rules = arr(j.rules), ports = arr(j.ports), profiles = arr(j.profiles);
    // Un permiso solo sirve si cubre el TIPO de red actual (Pública / Privada / Dominio)
    const cats = [...new Set(profiles.map((x) => (x.category === 'DomainAuthenticated' ? 'Domain' : x.category)))];
    const covers = (rule) => /Any/i.test(rule.profile) || cats.every((c) => new RegExp(c, 'i').test(rule.profile));
    const all = rules.concat(ports.map((x) => ({ ...x, name: 'Mindalae UPEC (control remoto)' })));
    const blocked = all.some((x) => x.action === 'Block' && covers(x));
    const allowed = all.some((x) => x.action === 'Allow' && covers(x));
    const partial = !allowed && all.some((x) => x.action === 'Allow');
    return { supported: true, blocked, allowed, partial, rules: all, profiles, cats };
  } catch { return { supported: true, error: r.err || 'No se pudo leer el firewall' }; }
});
ipcMain.handle('remote:fixFirewall', async () => {
  if (process.platform !== 'win32') return { ok: false, error: 'Solo en Windows' };
  const exe = process.execPath;
  const script = path.join(os.tmpdir(), 'upec-sonidos-firewall.ps1');
  fs.writeFileSync(script, '﻿' + `$ErrorActionPreference='SilentlyContinue'
$exe=${psq(exe)}
# Quita reglas antiguas de esta app (incluidas las de BLOQUEO que crea Windows al pulsar "Cancelar")
Get-NetFirewallApplicationFilter | Where-Object { $_.Program -ieq $exe } | Get-NetFirewallRule | Remove-NetFirewallRule
Remove-NetFirewallRule -DisplayName 'Mindalae UPEC (control remoto)'
New-NetFirewallRule -DisplayName 'Mindalae UPEC' -Direction Inbound -Program $exe -Action Allow -Profile Any | Out-Null
New-NetFirewallRule -DisplayName 'Mindalae UPEC (control remoto)' -Direction Inbound -Protocol TCP -LocalPort 8765-8784 -Action Allow -Profile Any | Out-Null
`, 'utf8');
  const r = await ps(`try { $p = Start-Process powershell.exe -Verb RunAs -Wait -PassThru -WindowStyle Hidden -ArgumentList @('-NoProfile','-ExecutionPolicy','Bypass','-File',${psq('"' + script + '"')}); exit $p.ExitCode } catch { exit 5 }`, 120000);
  return r.ok ? { ok: true } : { ok: false, error: /exit code 5|code 5/.test(r.err) || r.err.includes('5') ? 'Se canceló el permiso de administrador' : r.err };
});

// Atajos globales (funcionan aunque la ventana no tenga el foco)
function toAccelerator(k) {
  if (!k) return null;
  return k.replace(/\bNum(\d)\b/, 'num$1');
}
ipcMain.handle('hotkeys:global', (_e, { enabled, keys }) => {
  globalShortcut.unregisterAll();
  if (!enabled) return { ok: [], failed: [] };
  const ok = [], failed = [];
  const reg = (acc, payload) => {
    try {
      if (globalShortcut.register(acc, () => win && win.webContents.send('hotkey:global', payload))) ok.push(acc); else failed.push(acc);
    } catch { failed.push(acc); }
  };
  for (const k of keys) { const acc = toAccelerator(k); if (acc) reg(acc, k); }
  reg('Ctrl+Alt+Space', '__GO__');
  reg('Ctrl+Alt+S', '__STOP__');
  return { ok, failed };
});

ipcMain.handle('update:check', () => updater.check(true));
ipcMain.handle('update:state', () => updater.getState());
ipcMain.handle('update:install', () => updater.install());
ipcMain.on('app:close-ready', () => { if (win) { win.__allowClose = true; win.close(); } });

app.whenReady().then(() => {
  // Permite leer los nombres de las salidas de audio (parlantes, interfaz, HDMI)
  session.defaultSession.setPermissionCheckHandler((_wc, perm) => ['media', 'speaker-selection'].includes(perm));
  session.defaultSession.setPermissionRequestHandler((_wc, perm, cb) => cb(['media', 'speaker-selection'].includes(perm)));
  createWindow();
  updater.start(() => win);
});
app.on('will-quit', () => { if (app.isReady()) globalShortcut.unregisterAll(); remote.stop(); });
app.on('window-all-closed', () => updater.quit());


