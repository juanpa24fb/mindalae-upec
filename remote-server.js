// Servidor de control remoto por red local (WiFi del auditorio o hotspot). No usa internet.
const http = require('http');
const os = require('os');
const fs = require('fs');
const path = require('path');
const QRCode = require('qrcode');
const dgram = require('dgram');

let server = null, port = 0, pin = '', state = { pads: [], banks: [], playing: [], cue: null }, onCmd = null;
const clients = new Set();

// IP de la interfaz que usa la ruta principal (la red "real": WiFi o cable). No envía datos.
function primaryIP() {
  return new Promise((resolve) => {
    const sock = dgram.createSocket('udp4');
    const done = (ip) => { try { sock.close(); } catch {} resolve(ip); };
    sock.on('error', () => done(null));
    try { sock.connect(53, '8.8.8.8', () => { try { done(sock.address().address); } catch { done(null); } }); } catch { done(null); }
    setTimeout(() => done(null), 800);
  });
}

const VIRTUAL = /vEthernet|VirtualBox|VMware|WSL|Hyper-V|Loopback|Bluetooth|Docker|TAP|Tailscale|ZeroTier|Npcap/i;
async function lanIPs() {
  const ips = [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    for (const a of list || []) {
      if (a.family === 'IPv4' && !a.internal && !a.address.startsWith('169.254')) ips.push({ name, address: a.address });
    }
  }
  const main = await primaryIP();
  const kind = (x) => {
    if (/^192\.168\.137\./.test(x.address)) return 'hotspot';                       // Zona con cobertura de Windows
    if (VIRTUAL.test(x.name) || /^192\.168\.(56|99)\./.test(x.address)) return 'virtual'; // VirtualBox, WSL, etc.
    if (/wi-?fi|wlan|inal[aá]mbric|wireless/i.test(x.name)) return 'wifi';
    return 'cable';
  };
  const score = (x) => (x.address === main ? 0 : 10) + ({ hotspot: 1, wifi: 2, cable: 3, virtual: 50 }[x.kind]);
  return ips.map((x) => ({ ...x, kind: kind(x), primary: x.address === main })).sort((a, b) => score(a) - score(b));
}

function send(res, code, type, body) {
  res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(body);
}

function authorized(url) { return url.searchParams.get('pin') === pin; }

function broadcast() {
  const data = `data: ${JSON.stringify(state)}\n\n`;
  for (const c of clients) { try { c.write(data); } catch { clients.delete(c); } }
}

function handler(req, res) {
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/' || url.pathname === '/index.html') {
    return send(res, 200, 'text/html; charset=utf-8', fs.readFileSync(path.join(__dirname, 'remote', 'phone.html')));
  }
  if (url.pathname.startsWith('/api/')) {
    if (!authorized(url)) return send(res, 401, 'application/json', '{"error":"PIN incorrecto"}');
    if (url.pathname === '/api/state') return send(res, 200, 'application/json', JSON.stringify(state));
    if (url.pathname === '/api/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
      res.write(`data: ${JSON.stringify(state)}\n\n`);
      clients.add(res);
      const ping = setInterval(() => { try { res.write(': ping\n\n'); } catch {} }, 15000);
      req.on('close', () => { clearInterval(ping); clients.delete(res); });
      return;
    }
    if (url.pathname === '/api/cmd' && req.method === 'POST') {
      let body = '';
      req.on('data', (c) => { body += c; if (body.length > 10000) req.destroy(); });
      req.on('end', () => {
        try { const cmd = JSON.parse(body || '{}'); if (onCmd) onCmd(cmd); send(res, 200, 'application/json', '{"ok":true}'); }
        catch { send(res, 400, 'application/json', '{"error":"bad json"}'); }
      });
      return;
    }
  }
  send(res, 404, 'text/plain', 'No encontrado');
}

function listen(p) {
  return new Promise((resolve, reject) => {
    const s = http.createServer(handler);
    s.once('error', reject);
    s.listen(p, '0.0.0.0', () => resolve(s));
  });
}

async function start(cb) {
  onCmd = cb;
  if (server) return info();
  pin = String(Math.floor(1000 + Math.random() * 9000));
  for (let p = 8765; p < 8785; p++) {
    try { server = await listen(p); port = p; break; } catch { /* puerto ocupado, probar el siguiente */ }
  }
  if (!server) throw new Error('No se pudo abrir un puerto para el control remoto');
  return info();
}

function stop() {
  for (const c of clients) { try { c.end(); } catch {} }
  clients.clear();
  if (server) { server.close(); server = null; }
  return { running: false };
}

async function info() {
  if (!server) return { running: false };
  const ips = await lanIPs();
  const urls = [];
  for (const ip of ips) {
    const url = `http://${ip.address}:${port}/#pin=${pin}`;
    const qr = await QRCode.toDataURL(url, { margin: 1, width: 260, color: { dark: '#0b1220', light: '#ffffff' } });
    urls.push({ iface: ip.name, kind: ip.kind, primary: ip.primary, address: ip.address, url, qr });
  }
  return { running: true, port, pin, urls, clients: clients.size };
}

function setState(s) { state = s; broadcast(); }

module.exports = { start, stop, info, setState, lanIPs, running: () => !!server };
