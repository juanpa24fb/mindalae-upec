'use strict';
/* Mindalae UPEC — interfaz institucional y motor de audio con buses de salida */
const $ = (id) => document.getElementById(id);
const COLORS = ['#ffce00', '#f5b21b', '#ffa726', '#ef5350', '#ec407a', '#ab47bc', '#7e57c2', '#5c6bc0', '#42a5f5', '#26c6da', '#26a69a', '#66bb6a', '#9ccc65', '#eceff1'];
const AUTO_KEYS = '1234567890QWERTYUIOPASDFGHJKLZXCVBNM'.split('');
const BANK_COLORS = { 'Aplausos y público': '#42a5f5', 'Concurso': '#66bb6a', 'Redobles y remates': '#ef5350', 'Ceremonia': '#ffce00', 'Transiciones radio': '#ab47bc', 'Ráfagas musicales': '#26c6da', 'Comedia': '#ffa726', 'Bocinas y alertas': '#ec407a', 'Fondos (bucle)': '#7e57c2', 'Música: Entradas': '#f5b21b', 'Música: Suspenso': '#9575cd', 'Música: Romántica': '#f06292', 'Música: Feliz': '#9ccc65', 'Música: Emotiva': '#64b5f6', 'Música: Divertida': '#ffb74d', 'Música: Ambiente': '#4db6ac' };
// Colores de la versión anterior (neón): si un botón aún los tiene, se pasa a la paleta nueva
const OLD_BANK_COLORS = { 'Aplausos y público': '#4f8cff', 'Concurso': '#22e39b', 'Redobles y remates': '#ff5e57', 'Ceremonia': '#ffcc33', 'Transiciones radio': '#a855f7', 'Ráfagas musicales': '#22d3ee', 'Comedia': '#ff9f43', 'Bocinas y alertas': '#ff3b8d', 'Fondos (bucle)': '#7c5cff', 'Música: Entradas': '#ffcc33', 'Música: Suspenso': '#9b6bff', 'Música: Romántica': '#ff4fa3', 'Música: Feliz': '#4ade80', 'Música: Emotiva': '#60a5fa', 'Música: Divertida': '#ff8a4c', 'Música: Ambiente': '#2dd4bf' };
// Buses de salida (como en vMix): Master + A–D, cada uno a un dispositivo de audio distinto
const BUS_IDS = ['M', 'A', 'B', 'C', 'D'];
const BUS_COLORS = { M: '#ffce00', A: '#4fc3f7', B: '#81c784', C: '#f48fb1', D: '#b39ddb' };
const DEFAULT_BUSES = () => BUS_IDS.map((id) => ({ id, name: id === 'M' ? 'Master' : 'Bus ' + id, device: id === 'M' ? '' : 'none', vol: 1, mute: false }));
const uid = () => Math.random().toString(36).slice(2, 10);
const fmt = (s) => { s = Math.max(0, s); const m = Math.floor(s / 60); return `${m}:${String(Math.floor(s % 60)).padStart(2, '0')}`; };
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const norm = (t) => String(t || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').trim();

let P = null, bankId = null, editing = false, cueIndex = 0, query = '';
const missing = new Set();

// ======================= Motor de audio =======================
/* Cada bus tiene SU PROPIO AudioContext que sale directo a su dispositivo con setSinkId
   (el mismo mecanismo que el Master). Un sonido enviado a varios buses se reproduce como
   varias "pistas" sincronizadas (una por bus), sin puentes intermedios entre contextos.
   Cada bus: entrada (fader/mute) → limitador → medidor → dispositivo. */
const bus = {};
function makeBusEngine(id) {
  const c = new AudioContext({ latencyHint: 'interactive' });
  const input = c.createGain();
  const limiter = c.createDynamicsCompressor();
  limiter.threshold.value = -2; limiter.knee.value = 0; limiter.ratio.value = 20; limiter.attack.value = 0.002; limiter.release.value = 0.2;
  const analyser = c.createAnalyser(); analyser.fftSize = 256; analyser.smoothingTimeConstant = 0.75;
  analyser.connect(c.destination);
  Object.assign(bus[id], { ctx: c, input, limiter, analyser });
  wireBus(bus[id], P ? P.settings.limiter !== false : true);
  if (P) applyBus(id, 0.01);
}
function wireBus(b, limit) {
  if (!b.ctx) return;
  try { b.input.disconnect(); b.limiter.disconnect(); } catch {}
  if (limit) b.input.connect(b.limiter).connect(b.analyser); else b.input.connect(b.analyser);
}
BUS_IDS.forEach((id) => { bus[id] = { id, ctx: null, peak: 0, hold: 0 }; });
makeBusEngine('M');
const ctx = bus.M.ctx;            // reloj principal (decodificación y medidor de la cabecera)
const analyser = bus.M.analyser;
function setLimiter(on) { for (const b of Object.values(bus)) wireBus(b, on); }
let duck = 1;
const buffers = new Map(), loading = new Map();
let voices = [];                  // una entrada por pista (sonido × bus); v.gid agrupa las pistas de un mismo disparo

const busCfg = (id) => P.buses.find((b) => b.id === id);
const padBuses = (pad) => { const l = (pad && Array.isArray(pad.buses) ? pad.buses : ['M']).filter((id) => bus[id]); return l.length ? l : ['M']; };
function applyBus(id, ramp = 0.05) {
  const b = bus[id]; if (!b.ctx) return;
  const c = busCfg(id), g = b.input.gain, t = b.ctx.currentTime;
  g.cancelScheduledValues(t);
  g.setValueAtTime(g.value, t);
  g.linearRampToValueAtTime(c.mute ? 0 : c.vol * duck, t + ramp);
}
function applyMaster(ramp = 0.05) { BUS_IDS.forEach((id) => applyBus(id, ramp)); }

// Asigna el dispositivo físico de un bus ('' = predeterminada del sistema, 'none' = sin salida)
async function setBusDevice(id, device, quiet) {
  const c = busCfg(id); c.device = device;
  if (id === 'M') P.settings.outputDeviceId = device;
  const b = bus[id];
  try {
    if (device === 'none' && id !== 'M') {
      // Apaga el bus: corta sus pistas y libera el dispositivo
      voices.filter((v) => v.bus === id).forEach((v) => { v.srcs.forEach((it) => { it.src.onended = null; }); v.srcs = []; removeVoice(v); });
      if (b.ctx) { const o = b.ctx; b.ctx = null; await o.close().catch(() => {}); }
    } else {
      if (!b.ctx) makeBusEngine(id);
      if (typeof b.ctx.setSinkId !== 'function') throw new Error('esta versión no permite elegir la salida');
      await b.ctx.setSinkId(device || '');
      if (b.ctx.state !== 'running') await b.ctx.resume();
      // Las pistas que ya suenan en otros buses se suman a este bus al instante
      if (id !== 'M') for (const pad of new Set(voices.map((v) => voicePad(v)))) if (pad && padBuses(pad).includes(id)) applySends(pad);
    }
    if (!quiet) setStatus(`Salida de ${c.name}: ${deviceLabel(device)}`);
    if (!quiet && id !== 'M' && device !== 'none' && !routedCount(id)) toast(`Listo. Ahora marca “${id}” en los botones (Editar o “+ Esta categoría”) para que suenen por ${c.name}`);
  } catch (e) {
    b.failed = true;
    // Un bus auxiliar que no pudo abrir su dispositivo se apaga (nunca debe sonar por la salida equivocada)
    if (id !== 'M' && b.ctx) { voices.filter((v) => v.bus === id).forEach((v) => { v.srcs.forEach((it) => { it.src.onended = null; }); v.srcs = []; removeVoice(v); }); const o = b.ctx; b.ctx = null; o.close().catch(() => {}); }
    setStatus(`⚠ No se pudo usar esa salida en ${c.name}: ${e.message}`); if (!quiet) toast(`⚠ ${c.name}: no se pudo usar esa salida (${e.message})`); return renderMixer(); }
  b.failed = false; b.sink = device;
  saveNow(); renderMixer();
}

// Tono de prueba directo por un bus (para comprobar que el dispositivo suena)
async function testBus(id) {
  const b = bus[id], c = busCfg(id);
  if (!b.ctx) return toast(`${c.name} no tiene salida: elige un dispositivo primero`);
  if (b.ctx.state !== 'running') await b.ctx.resume();
  const t = b.ctx.currentTime + 0.02, o = b.ctx.createOscillator(), g = b.ctx.createGain();
  o.frequency.value = 880; g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.35, t + 0.03); g.gain.setValueAtTime(0.35, t + 0.5); g.gain.linearRampToValueAtTime(0, t + 0.6);
  o.connect(g).connect(b.input); o.start(t); o.stop(t + 0.65);
  o.onended = () => { try { g.disconnect(); } catch {} };
  setStatus(`Tono de prueba por ${c.name} → ${deviceLabel(c.device)}${c.mute ? ' (¡está en MUTE!)' : ''}`);
}

// Cambia en vivo a qué buses envía un botón (también lo que ya está sonando)
function setPadBus(pad, id, on) {
  const cur = new Set(padBuses(pad));
  if (on) cur.add(id); else cur.delete(id);
  if (!cur.size) return toast('El botón debe enviar al menos a una salida');
  pad.buses = BUS_IDS.filter((x) => cur.has(x));
  applySends(pad); saveNow();
}
// Ajusta las pistas de lo que ya suena: abre las de los buses nuevos (en el mismo punto) y cierra las quitadas
function applySends(pad) {
  const on = padBuses(pad);
  const groups = new Map();
  for (const v of voices) if (v.padId === pad.id && !v.stopping) { if (!groups.has(v.gid)) groups.set(v.gid, []); groups.get(v.gid).push(v); }
  for (const lanes of groups.values()) {
    for (const v of lanes) if (!on.includes(v.bus)) stopVoice(v, 0.05);
    const ref = lanes.find((v) => on.includes(v.bus)) || lanes[0];
    const cur = ref && currentIt(ref);
    if (!cur) continue;
    const elapsed = Math.max(0, ref.ctx.currentTime - cur.when);
    for (const id of on) if (!lanes.some((v) => v.bus === id) && bus[id].ctx) startLane(ref.gid, pad, ref.buf, id, { rep: cur.rep, first: cur.first, skip: elapsed, fadeIn: 0.03 });
  }
  updatePadEl(pad); lastNowSig = ''; changed(); renderMixer();
}

function loadBuffer(file) {
  if (buffers.has(file)) return Promise.resolve(buffers.get(file));
  if (loading.has(file)) return loading.get(file);
  const pr = (async () => {
    const data = await window.api.readSound(file);
    if (!data) throw new Error('No se encontró ' + file);
    const buf = await ctx.decodeAudioData(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength));
    buffers.set(file, buf);
    return buf;
  })();
  loading.set(file, pr);
  pr.catch(() => {}).finally(() => loading.delete(file));
  return pr;
}

const allPads = () => P.banks.flatMap((b) => b.pads);
const findPad = (id) => allPads().find((p) => p.id === id);
const bankOf = (pad) => P.banks.find((b) => b.pads.includes(pad));
const padVoices = (id) => voices.filter((v) => v.padId === id && !v.stopping);
const voicePad = (v) => findPad(v.padId) || v.pad;
// Un "disparo" por grupo: para la lista Sonando ahora, el contador y el control remoto
function voiceGroups() { const m = new Map(); for (const v of voices) { const g = m.get(v.gid); if (!g || (g.stopping && !v.stopping)) m.set(v.gid, v); } return [...m.values()]; }

async function playPad(pad, { forceStart = false } = {}) {
  if (!pad || !pad.file) return;
  const active = padVoices(pad.id);
  if (!forceStart && pad.mode === 'toggle' && active.length) { active.forEach((v) => stopVoice(v, pad.fadeOut || 0.2)); return; }
  if (pad.mode !== 'overlap') active.forEach((v) => stopVoice(v, 0.03));
  let buf;
  try { buf = await loadBuffer(pad.file); missing.delete(pad.id); }
  catch (e) { missing.add(pad.id); setStatus(`⚠ No se pudo cargar “${pad.name}”: ${e.message}`); renderGrid(); return; }
  const routes = padBuses(pad).filter((id) => bus[id].ctx);
  if (!routes.length) { setStatus(`⚠ “${pad.name}” envía a ${padBuses(pad).join(', ')}, pero ese bus no tiene salida asignada (Salidas)`); toast(`“${pad.name}” va a un bus sin salida: asígnale un dispositivo en Salidas`); return; }
  const gid = uid();
  for (const id of routes) startLane(gid, pad, buf, id, { first: true, rep: 1, skip: 0, fadeIn: +pad.fadeIn || 0 });
  changed();
}

// Crea la pista de un disparo en un bus (en su propio AudioContext)
function startLane(gid, pad, buf, busId, { first, rep, skip, fadeIn }) {
  const c = bus[busId].ctx;
  if (c.state === 'suspended') c.resume();
  const g = c.createGain(); g.connect(bus[busId].input);
  const v = { vid: uid(), gid, bus: busId, ctx: c, padId: pad.id, pad, buf, gain: g, rep, stopping: false, waiting: false, timer: null, srcs: [] };
  voices.push(v);
  const now = c.currentTime + 0.01, vol = +pad.volume;
  if (fadeIn > 0) { g.gain.setValueAtTime(0, now); g.gain.linearRampToValueAtTime(vol, now + fadeIn); } else g.gain.setValueAtTime(vol, now);
  playIteration(v, now, first, rep, skip);
  return v;
}

/* Detecta la parte ESTABLE del sonido (por volumen promedio, en ventanas de 10 ms):
   se salta la entrada que sube poco a poco y la cola que se apaga, para que el bucle no tenga huecos */
const boundsCache = new WeakMap();
function soundBounds(buf) {
  if (boundsCache.has(buf)) return boundsCache.get(buf);
  const w = Math.round(buf.sampleRate * 0.01), n = Math.floor(buf.length / w), rms = new Float32Array(n);
  const chs = [...Array(buf.numberOfChannels)].map((_, c) => buf.getChannelData(c));
  for (let k = 0; k < n; k++) {
    let acc = 0;
    for (const d of chs) for (let i = k * w, e = i + w; i < e; i++) acc += d[i] * d[i];
    rms[k] = Math.sqrt(acc / (w * chs.length));
  }
  const sm = new Float32Array(n); // suavizado de 50 ms
  for (let k = 0; k < n; k++) { let a = 0, c = 0; for (let j = Math.max(0, k - 2); j <= Math.min(n - 1, k + 2); j++) { a += rms[j]; c++; } sm[k] = a / c; }
  let peak = 0; for (const x of sm) if (x > peak) peak = x;
  const act = [...sm].filter((x) => x > peak * 0.01).sort((x, y) => x - y);
  const thr = (act.length ? act[act.length >> 1] : peak) * 0.5; // -6 dB bajo el nivel normal
  let f = 0, l = n - 1;
  while (f < n && sm[f] < thr) f++;
  while (l > f && sm[l] < thr) l--;
  let r = { s: f * w / buf.sampleRate, e: (l + 1) * w / buf.sampleRate };
  if (!(r.e - r.s >= 0.05)) r = { s: 0, e: buf.duration };
  boundsCache.set(buf, r);
  return r;
}

// Curvas de fundido de potencia constante (no baja el volumen en el empalme)
const FADE_IN = new Float32Array(64).map((_, i) => Math.sin((i / 63) * Math.PI / 2));
const FADE_OUT = FADE_IN.slice().reverse();
function holdAt(param, t) { if (param.cancelAndHoldAtTime) param.cancelAndHoldAtTime(t); else param.cancelScheduledValues(t); }

// Duración del fundido cruzado entre vueltas según lo largo del sonido
const xfFor = (len) => len > 20 ? 1.5 : Math.min(0.5, len * 0.15);

/* Región de una vuelta: en bucle se usa solo el sonido real (sin silencio al inicio ni cola) */
function iterRegion(pad, buf, first) {
  const b = soundBounds(buf);
  const s0 = Math.min(Math.max(0, +pad.start || 0), buf.duration);
  const e0 = (+pad.end > s0) ? Math.min(+pad.end, buf.duration) : buf.duration;
  const a = (first && !pad.loop) ? s0 : Math.max(s0, Math.min(b.s, e0 - 0.05));
  const e = Math.max(a + 0.05, Math.min(e0, b.e));
  return { a, len: e - a, fullLen: Math.max(e - a, e0 - a) };
}

/* Crea una vuelta programada en el RELOJ DE AUDIO de la pista (precisión de muestra).
   La siguiente vuelta se programa en cuanto empieza esta, con una vuelta completa
   de anticipación: el empalme no depende de temporizadores y no deja huecos.
   skip > 0: la pista entra a mitad de la vuelta (al sumar un bus mientras suena). */
function playIteration(v, when, first, rep = 1, skip = 0) {
  const pad = voicePad(v), buf = v.buf, c = v.ctx;
  const { a, len, fullLen } = iterRegion(pad, buf, first);
  if (skip >= fullLen - 0.02) skip = 0;
  const vw = when - skip;               // inicio "virtual" de la vuelta (para progreso y empalmes)
  const xf = xfFor(len);
  const env = c.createGain(); env.connect(v.gain);
  const src = c.createBufferSource(); src.buffer = buf; src.connect(env);
  if (first || skip > 0 || (+pad.loopGap || 0) > 0) env.gain.setValueAtTime(1, when);
  else env.gain.setValueCurveAtTime(FADE_IN, when, xf);
  const fo = +pad.fadeOut || 0;
  if (!pad.loop && fo > 0 && first) { const fs = Math.max(when + 0.01, vw + fullLen - fo); env.gain.setValueAtTime(1, fs); env.gain.linearRampToValueAtTime(0, vw + fullLen); }
  src.start(when, a + skip, fullLen - skip);
  const it = { src, env, when: vw, len, fullLen, xf, rep, first, next: null };
  v.srcs.push(it);
  src.onended = () => {
    v.srcs = v.srcs.filter((x) => x !== it);
    try { env.disconnect(); } catch {}
    if (!v.srcs.length) removeVoice(v);
  };
  // Al empezar esta vuelta se deja lista la siguiente
  clearTimeout(v.timer);
  v.timer = setTimeout(() => queueNext(v, it), Math.max(0, (when - c.currentTime) * 1000));
  return it;
}

function queueNext(v, it) {
  if (v.stopping || it.next || !v.srcs.includes(it)) return;
  const pad = voicePad(v), count = +pad.loopCount || 0, gap = +pad.loopGap || 0, c = v.ctx;
  if (!pad || !pad.loop || (count > 0 && it.rep >= count)) return;
  let at;
  if (gap > 0) at = it.when + it.len + gap;                // pausa elegida por el usuario
  else {
    at = Math.max(it.when + it.len - it.xf, c.currentTime + 0.02, it.when + it.xf + 0.001); // empalme con fundido cruzado
    holdAt(it.env.gain, at);
    it.env.gain.setValueCurveAtTime(FADE_OUT, at, it.xf);
  }
  at = Math.max(at, c.currentTime + 0.02);
  if (gap > 0) { it.env.gain.cancelScheduledValues(it.when + it.len); it.env.gain.setValueAtTime(0, it.when + it.len); }
  it.next = playIteration(v, at, false, it.rep + 1);
  changed();
}

// Vuelta que está sonando ahora (la última que ya empezó)
function currentIt(v, t = v.ctx.currentTime) {
  let cur = null;
  for (const it of v.srcs) if (it.when <= t + 0.001 && (!cur || it.when > cur.when)) cur = it;
  return cur || v.srcs[0];
}

function removeVoice(v) {
  clearTimeout(v.timer); try { v.gain.disconnect(); } catch {}
  voices = voices.filter((x) => x !== v);
  // Las canciones largas ocupan mucha memoria: se liberan al terminar
  const f = v.pad && v.pad.file;
  if (f && v.buf && v.buf.duration > 60 && !voices.some((x) => x.buf === v.buf)) buffers.delete(f);
  changed();
}

function stopVoice(v, fade = 0) {
  if (v.stopping) return;
  v.stopping = true;
  clearTimeout(v.timer);
  if (!v.srcs.length) return removeVoice(v);
  const t = v.ctx.currentTime;
  try {
    v.gain.gain.cancelScheduledValues(t);
    v.gain.gain.setValueAtTime(v.gain.gain.value, t);
    v.gain.gain.linearRampToValueAtTime(0, t + Math.max(0.01, fade));
    for (const it of v.srcs) it.src.stop(t + Math.max(0.01, fade) + 0.02);
  } catch { removeVoice(v); }
  changed();
}
const stopGroup = (gid, fade) => voices.filter((v) => v.gid === gid).forEach((v) => stopVoice(v, fade));

function stopAll(fade) {
  const f = fade === undefined ? +P.settings.stopFade : fade;
  voices.forEach((v) => stopVoice(v, f));
  speechSynthesis.cancel();
  setStatus(f > 0 ? `Deteniendo todo (${f} s)` : 'Todo detenido');
}

function toggleLoop(pad) {
  pad.loop = !pad.loop;
  for (const v of padVoices(pad.id)) {
    const t = v.ctx.currentTime;
    const cur = currentIt(v, t);
    if (!pad.loop) {
      // Quita las vueltas futuras ya programadas y deja terminar la actual con naturalidad
      for (const it of [...v.srcs]) if (it.when > t + 0.005) { try { it.src.onended = null; it.src.stop(); it.env.disconnect(); } catch {} v.srcs = v.srcs.filter((x) => x !== it); }
      if (cur) { cur.next = null; holdAt(cur.env.gain, t); cur.env.gain.linearRampToValueAtTime(1, t + 0.05); }
      clearTimeout(v.timer);
      if (!v.srcs.length) removeVoice(v);
    } else if (cur && !cur.next) {
      // cur.len ya es la duración del sonido real (sin la cola de silencio)
      queueNext(v, cur);
    }
  }
  toast(pad.loop ? `🔁 Bucle activado: ${pad.name}${pad.loopCount ? ` (${pad.loopCount} veces)` : ''}` : `Bucle desactivado: ${pad.name}`);
  updatePadEl(pad); save(); changed();
}

// ======================= Mezclador de salidas (buses) =======================
let outDevs = [];
const deviceLabel = (d) => d === 'none' ? 'Sin salida' : d === '' ? 'Predeterminada del sistema' : ((outDevs.find((x) => x.deviceId === d) || {}).label || 'Dispositivo no conectado');
const pct = (v) => Math.round(v * 100) + '%';
function fillRange(el) { const min = +el.min || 0, max = +el.max || 1; el.style.setProperty('--p', ((+el.value - min) / (max - min) * 100) + '%'); }
document.addEventListener('input', (e) => { if (e.target.type === 'range') fillRange(e.target); });

function renderMixer() {
  const box = $('strips'); if (!box || !P) return;
  const sig = JSON.stringify([P.buses, outDevs.map((d) => d.deviceId + d.label), BUS_IDS.map(routedCount), BUS_IDS.map((id) => !!bus[id].failed), curBank().id]);
  if (box.dataset.sig === sig) return;
  box.dataset.sig = sig;
  box.innerHTML = '';
  for (const c of P.buses) {
    const s = document.createElement('div');
    s.className = 'strip' + (c.device === 'none' || c.mute ? ' off' : '') + (bus[c.id].failed ? ' lost' : ''); s.dataset.bus = c.id;
    s.style.setProperty('--bus', BUS_COLORS[c.id]);
    const opts = (c.id === 'M' ? [] : [['none', 'Sin salida (apagado)']]).concat([['', 'Predeterminada del sistema']], outDevs.map((d, i) => [d.deviceId, d.label || 'Salida ' + (i + 1)]));
    const known = opts.some(([v]) => v === c.device);
    s.innerHTML = `<div class="strip-head"><span class="bus-tag" aria-hidden="true">${c.id}</span><input class="bus-name" aria-label="Nombre del bus ${c.id}"></div>
      <select class="bus-out" aria-label="Dispositivo de salida de ${esc(c.name)}">${opts.map(([v, l]) => `<option value="${esc(v)}">${esc(l)}</option>`).join('')}${known ? '' : `<option value="${esc(c.device)}">⚠ Guardado: dispositivo no conectado</option>`}</select>
      <div class="strip-ctl"><button class="mute${c.mute ? ' on' : ''}" aria-pressed="${!!c.mute}" title="Silenciar ${esc(c.name)}">MUTE</button><button class="test" title="Suena un tono corto por esta salida">Probar</button><input type="range" min="0" max="1.5" step="0.01" aria-label="Volumen de ${esc(c.name)}"><span class="bus-val">${pct(c.vol)}</span></div>
      <div class="meter" aria-hidden="true"><i></i><b></b></div>
      ${c.id === 'M' ? '' : `<div class="strip-foot"><span class="routed${routedCount(c.id) ? '' : ' warn'}">${routedCount(c.id) ? `${routedCount(c.id)} botón(es)` : 'Sin botones'}</span><button class="link send-cat" title="Envía a este bus todos los botones de la categoría abierta (otro clic lo quita)">+ Esta categoría</button></div>`}`;
    const name = s.querySelector('.bus-name'); name.value = c.name;
    name.onchange = () => { c.name = name.value.trim() || (c.id === 'M' ? 'Master' : 'Bus ' + c.id); saveNow(); renderMixer(); lastNowSig = ''; };
    name.onkeydown = (e) => { e.stopPropagation(); if (e.key === 'Enter') name.blur(); };
    const sel = s.querySelector('.bus-out'); sel.value = c.device;
    sel.onchange = () => setBusDevice(c.id, sel.value);
    const r = s.querySelector('input[type=range]'); r.value = c.vol; fillRange(r);
    r.oninput = () => { c.vol = +r.value; s.querySelector('.bus-val').textContent = pct(c.vol); applyBus(c.id); if (c.id === 'M') syncMasterUI(); save(); };
    r.onchange = () => { box.dataset.sig = ''; saveNow(); };
    s.querySelector('.mute').onclick = () => { c.mute = !c.mute; applyBus(c.id); saveNow(); renderMixer(); };
    s.querySelector('.test').onclick = () => testBus(c.id);
    const sc = s.querySelector('.send-cat');
    if (sc) sc.onclick = () => {
      const bk = curBank(); const on = bk.pads.every((p) => padBuses(p).includes(c.id));
      for (const p of bk.pads) { const l = new Set(padBuses(p)); if (on) { l.delete(c.id); if (!l.size) l.add('M'); } else l.add(c.id); p.buses = BUS_IDS.filter((x) => l.has(x)); applySends(p); }
      save(); box.dataset.sig = ''; renderMixer();
      toast(on ? `“${bankLabel(bk)}” ya no envía a ${c.name}` : `“${bankLabel(bk)}” ahora envía también a ${c.name}`);
    };
    box.appendChild(s);
  }
}
const routedCount = (id) => allPads().filter((p) => padBuses(p).includes(id)).length;
function syncMasterUI() {
  const m = busCfg('M'); P.settings.master = m.vol;
  $('master').value = m.vol; fillRange($('master')); $('masterVal').textContent = pct(m.vol);
  const r = document.querySelector('.strip[data-bus="M"] input[type=range]');
  if (r && document.activeElement !== r) { r.value = m.vol; fillRange(r); r.parentNode.querySelector('.bus-val').textContent = pct(m.vol); }
}
// Medidores de cada bus (pico con caída lenta, escala en dB de -60 a 0)
const tdata = new Float32Array(256);
function drawMeters() {
  if ($('mixer').hidden) return;
  const now = performance.now();
  for (const id of BUS_IDS) {
    const b = bus[id], el = document.querySelector(`.strip[data-bus="${id}"] .meter`); if (!el) continue;
    let pk = 0;
    if (b.ctx) { b.analyser.getFloatTimeDomainData(tdata); for (let i = 0; i < tdata.length; i++) { const a = Math.abs(tdata[i]); if (a > pk) pk = a; } }
    const lvl = pk > 0 ? Math.max(0, Math.min(1, (20 * Math.log10(pk) + 60) / 60)) : 0;
    b.peak = Math.max(lvl, b.peak - 0.02);
    if (lvl >= b.hold) { b.hold = lvl; b.holdT = now; } else if (now - (b.holdT || 0) > 1200) b.hold = Math.max(lvl, b.hold - 0.01);
    el.style.setProperty('--mw', el.clientWidth + 'px');
    el.querySelector('i').style.width = (b.peak * 100).toFixed(1) + '%';
    el.querySelector('b').style.left = `calc(${(b.hold * 100).toFixed(1)}% - 2px)`;
  }
}
function renderRouting() {
  const t = $('routeTable');
  const state = (pads, id) => { const n = pads.filter((p) => padBuses(p).includes(id)).length; return !pads.length || !n ? '' : n === pads.length ? 'on' : 'some'; };
  const cell = (key, id, st) => `<td><button class="cell ${st}" data-k="${key}" data-bus="${id}" style="--bus:${BUS_COLORS[id]}" aria-pressed="${st === 'on'}" title="${esc(busCfg(id).name)}">${id}</button></td>`;
  const all = allPads();
  t.innerHTML = `<thead><tr><th>Categoría</th>${BUS_IDS.map((id) => `<th><span class="bus-tag" style="--bus:${BUS_COLORS[id]}">${id}</span><small>${esc(busCfg(id).name)}</small></th>`).join('')}</tr></thead><tbody>
    <tr class="all"><td>Todas las categorías <small class="muted">(${all.length})</small></td>${BUS_IDS.map((id) => cell('*', id, state(all, id))).join('')}</tr>
    ${P.banks.map((b) => `<tr><td><span class="cname" style="--c:${bankColor(b)}">${svgIcon(bankIcon(b))}${esc(bankLabel(b))} <small>${b.pads.length}</small></span></td>${BUS_IDS.map((id) => cell(b.id, id, state(b.pads, id))).join('')}</tr>`).join('')}</tbody>`;
  t.querySelectorAll('.cell').forEach((el) => el.onclick = () => {
    const pads = el.dataset.k === '*' ? allPads() : (P.banks.find((b) => b.id === el.dataset.k) || { pads: [] }).pads;
    const id = el.dataset.bus, turnOn = !el.classList.contains('on');
    let kept = 0;
    for (const p of pads) {
      const l = new Set(padBuses(p));
      if (turnOn) l.add(id); else { l.delete(id); if (!l.size) { l.add(id); kept++; } }
      p.buses = BUS_IDS.filter((x) => l.has(x)); applySends(p);
    }
    if (kept) toast(`${kept} botón(es) siguen en ${id}: cada botón necesita al menos una salida`);
    else if (turnOn && id !== 'M' && !bus[id].ctx) toast(`Ojo: ${busCfg(id).name} aún no tiene dispositivo. Elígelo en Salidas.`);
    saveNow(); renderRouting(); renderGrid(); renderMixer();
  });
}
$('btnRouting').onclick = () => { renderRouting(); $('dlgRoute').showModal(); };
$('routeClose').onclick = () => $('dlgRoute').close();

function toggleMixer(force) {
  const show = force === undefined ? $('mixer').hidden : force;
  $('mixer').hidden = !show;
  $('btnMixer').setAttribute('aria-pressed', String(show));
  P.settings.mixerOpen = show; save();
  if (show) renderMixer();
}

// ======================= Lista de cues =======================
function go() {
  if (!P.cueList.length) return setStatus('La lista de cues está vacía: arrastra botones a ella');
  if (cueIndex >= P.cueList.length) return setStatus('Fin de la lista de cues. Haz clic en un cue para volver a empezar.');
  const pad = findPad(P.cueList[cueIndex].padId);
  cueIndex++;
  if (pad) { playPad(pad, { forceStart: true }); setStatus(`GO → ${pad.name}`); }
  renderCues(); changed();
}

// ======================= Texto a voz =======================
let voicesTTS = [];
function loadVoices() {
  voicesTTS = speechSynthesis.getVoices();
  const sorted = [...voicesTTS].sort((a, b) => (b.lang.startsWith('es') - a.lang.startsWith('es')) || a.name.localeCompare(b.name));
  $('ttsVoice').innerHTML = sorted.map((v) => `<option value="${esc(v.name)}">${esc(v.name)} (${esc(v.lang)})${v.localService ? '' : ' · en línea'}</option>`).join('') || '<option>No hay voces instaladas</option>';
  const pref = P.settings.ttsVoice || (sorted.find((v) => v.lang.startsWith('es') && v.localService) || {}).name;
  if (pref) $('ttsVoice').value = pref;
}
function speak(text) {
  if (!text) return;
  speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text);
  const v = voicesTTS.find((x) => x.name === $('ttsVoice').value);
  if (v) { u.voice = v; u.lang = v.lang; } else u.lang = 'es-ES';
  u.rate = +P.settings.ttsRate || 1;
  u.onstart = () => { if (P.settings.ttsDuck) { duck = 0.25; applyMaster(0.4); } setStatus('🗣 Hablando…'); };
  u.onend = u.onerror = () => { duck = 1; applyMaster(0.8); setStatus('Listo'); };
  speechSynthesis.speak(u);
}

// ======================= Categorías =======================
const curBank = () => P.banks.find((b) => b.id === bankId) || P.banks[0];
const bankColor = (b) => b.color || BANK_COLORS[b.name] || (b.pads[0] && b.pads[0].color) || '#ffce00';
const bankIcon = (b) => b.icon || BANK_ICONS[b.name] || 'star';
const bankLabel = (b) => b.name.replace(/^Música:\s*/, '');
function bankGroup(b) {
  if (/^Música/.test(b.name)) return 'MÚSICA DE FONDO';
  if (BANK_ICONS[b.name] && b.name !== 'Mis sonidos') return 'EFECTOS';
  return 'MIS CATEGORÍAS';
}

function selectBank(id) { bankId = id; clearSearch(); renderCats(); renderGrid(true); renderMixer(); }

function renderCats() {
  const nav = $('cats');
  nav.innerHTML = '';
  const playingBanks = new Set(voices.map((v) => { const p = findPad(v.padId); return p && bankOf(p) && bankOf(p).id; }));
  for (const grp of ['EFECTOS', 'MÚSICA DE FONDO', 'MIS CATEGORÍAS']) {
    const list = P.banks.filter((b) => bankGroup(b) === grp);
    if (!list.length && grp !== 'MIS CATEGORÍAS') continue;
    const h = document.createElement('h4'); h.textContent = grp; nav.appendChild(h);
    for (const b of list) {
      const el = document.createElement('button');
      el.className = 'cat' + (b.id === curBank().id && !query ? ' act' : '') + (playingBanks.has(b.id) ? ' playing' : '');
      el.style.setProperty('--c', bankColor(b));
      el.dataset.id = b.id;
      el.title = 'Doble clic para renombrar · clic derecho para eliminar';
      el.innerHTML = `${svgIcon(bankIcon(b))}<span class="nm">${esc(bankLabel(b))}</span><span class="live"></span><span class="ct">${b.pads.length}</span>`;
      el.onclick = () => selectBank(b.id);
      el.ondblclick = () => renameBank(el, b);
      el.oncontextmenu = (e) => { e.preventDefault(); deleteBank(b); };
      el.ondragover = (e) => { if (e.dataTransfer.types.includes('text/pad')) { e.preventDefault(); el.classList.add('drop-ok'); } };
      el.ondragleave = () => el.classList.remove('drop-ok');
      el.ondrop = (e) => { e.preventDefault(); el.classList.remove('drop-ok'); movePadToBank(e.dataTransfer.getData('text/pad'), b.id); };
      nav.appendChild(el);
    }
  }
  const add = document.createElement('button');
  add.className = 'cat add'; add.innerHTML = '＋ Nueva categoría';
  add.onclick = () => {
    const b = { id: uid(), name: 'Nueva categoría', pads: [] };
    P.banks.push(b); bankId = b.id; renderAll(); save();
    const el = $('cats').querySelector(`[data-id="${b.id}"]`); if (el) renameBank(el, b);
  };
  nav.appendChild(add);
}

function renameBank(el, b) {
  const inp = document.createElement('input');
  inp.value = b.name; inp.style.margin = '2px 0';
  el.replaceWith(inp); inp.focus(); inp.select();
  const done = () => { b.name = inp.value.trim() || b.name; renderCats(); renderHead(); sendRemote(); save(); };
  inp.onblur = done;
  inp.onkeydown = (e) => { e.stopPropagation(); if (e.key === 'Enter') inp.blur(); if (e.key === 'Escape') { inp.value = b.name; inp.blur(); } };
}
function deleteBank(b) {
  if (P.banks.length < 2) return setStatus('Debe existir al menos una categoría');
  if (!confirm(`¿Eliminar la categoría “${bankLabel(b)}” y sus ${b.pads.length} botones?\n(Los archivos de audio no se borran.)`)) return;
  const ids = new Set(b.pads.map((p) => p.id));
  voices.filter((v) => ids.has(v.padId)).forEach((v) => stopVoice(v, 0.2));
  P.banks = P.banks.filter((x) => x !== b);
  P.cueList = P.cueList.filter((c) => !ids.has(c.padId));
  if (bankId === b.id) bankId = P.banks[0].id;
  renderAll(); save();
}
function movePadToBank(padId, targetId) {
  const pad = findPad(padId); const src = pad && bankOf(pad); const dst = P.banks.find((b) => b.id === targetId);
  if (!pad || !dst || src === dst) return;
  src.pads = src.pads.filter((p) => p !== pad);
  dst.pads.push(pad);
  renderAll(); save(); toast(`“${pad.name}” movido a ${bankLabel(dst)}`);
}

// ======================= Botones =======================
function renderHead() {
  const b = curBank();
  const music = /^Música/.test(b.name);
  $('bankTitle').textContent = query ? 'Resultados' : bankLabel(b);
  $('bankSub').textContent = query ? `Búsqueda: “${query}”` : `${b.pads.length} ${music ? 'canciones · se repiten en bucle y se detienen con otro clic' : 'sonidos · teclas 1–0 y Q–M'}`;
  const c = query ? '#ffce00' : bankColor(b);
  document.documentElement.style.setProperty('--bc', c);
}

let lastView = '';
function renderGrid(animate) {
  renderHead();
  const grid = $('grid');
  const view = (query ? 'q:' + query : curBank().id);
  grid.classList.toggle('still', !animate && view === lastView);
  lastView = view;
  grid.innerHTML = '';
  const q = norm(query);
  const list = q ? P.banks.flatMap((bk) => bk.pads.filter((p) => norm(p.name + ' ' + bk.name).includes(q)).map((p) => [p, bk])) : curBank().pads.map((p) => [p, curBank()]);
  if (q && !list.length) grid.innerHTML = '<p class="empty">No hay sonidos que coincidan con la búsqueda.</p>';
  list.forEach(([pad, bk], i) => grid.appendChild(padEl(pad, bk, i, !!q)));
  if (!q) {
    const add = document.createElement('button');
    add.className = 'pad new'; add.style.setProperty('--i', list.length);
    add.innerHTML = `${svgIcon('plus')}<span class="nm">Añadir audio</span>`;
    add.onclick = addSoundsDialog;
    grid.appendChild(add);
  }
  tickPads();
}

function padEl(pad, bk, i, showBank) {
  const el = document.createElement('button');
  el.className = 'pad'; el.dataset.id = pad.id; el.draggable = true;
  el.style.setProperty('--c', pad.color || bankColor(bk));
  el.style.setProperty('--i', i);
  if (missing.has(pad.id)) el.classList.add('missing');
  el.innerHTML = `${pad.hotkey ? `<span class="key">${esc(pad.hotkey)}</span>` : ''}
    <span class="lp" title="Bucle (clic para activar/desactivar)">${svgIcon('loop')}</span>
    ${svgIcon(pad.icon || guessIcon(pad.name, bk.name))}
    <span class="nm">${esc(pad.name)}${showBank ? `<span class="bk">${esc(bankLabel(bk))}</span>` : ''}</span>
    <span class="busy"></span><span class="eq"><b></b><b></b><b></b></span><span class="prog"><i></i></span>`;
  updateLoopBadge(el, pad);
  updateBusBadge(el, pad);
  el.querySelector('.lp').addEventListener('click', (e) => { e.stopPropagation(); toggleLoop(pad); });
  el.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || e.target.closest('.lp') || !P.settings.animations) return;
    const r = el.getBoundingClientRect(); const s = document.createElement('span');
    s.className = 'ripple'; s.style.left = (e.clientX - r.left) + 'px'; s.style.top = (e.clientY - r.top) + 'px';
    el.appendChild(s); setTimeout(() => s.remove(), 650);
  });
  el.onclick = () => { if (editing) openEditor(pad); else playPad(pad); };
  el.oncontextmenu = (e) => { e.preventDefault(); openEditor(pad); };
  el.ondragstart = (e) => { e.dataTransfer.setData('text/pad', pad.id); e.dataTransfer.effectAllowed = 'copyMove'; };
  el.ondragover = (e) => { if (e.dataTransfer.types.includes('text/pad')) { e.preventDefault(); el.classList.add('dragover'); } };
  el.ondragleave = () => el.classList.remove('dragover');
  el.ondrop = (e) => {
    el.classList.remove('dragover');
    const id = e.dataTransfer.getData('text/pad');
    if (!id || id === pad.id || query) return;
    e.preventDefault(); e.stopPropagation();
    const b = curBank(); const from = b.pads.findIndex((p) => p.id === id);
    if (from < 0) return movePadToBank(id, b.id);
    const [m] = b.pads.splice(from, 1);
    b.pads.splice(b.pads.findIndex((p) => p.id === pad.id), 0, m);
    renderGrid(); save();
  };
  return el;
}
function updateLoopBadge(el, pad) {
  const lp = el.querySelector('.lp');
  lp.classList.toggle('on', !!pad.loop);
  lp.innerHTML = svgIcon('loop') + (pad.loop && pad.loopCount ? `<span class="n">${pad.loopCount}</span>` : '');
}
// Muestra a qué buses va el botón solo si no es el envío normal (solo Master)
function updateBusBadge(el, pad) {
  const l = padBuses(pad), box = el.querySelector('.busy');
  box.innerHTML = l.map((id) => `<b style="--bus:${BUS_COLORS[id]}">${id}</b>`).join('');
  box.title = 'Sale por: ' + l.map((id) => busCfg(id).name).join(', ');
}
function updatePadEl(pad) { const el = document.querySelector(`.pad[data-id="${pad.id}"]`); if (el) { updateLoopBadge(el, pad); updateBusBadge(el, pad); } }
const busToggles = (pad) => BUS_IDS.map((id) => `<button class="bt${padBuses(pad).includes(id) ? ' on' : ''}" data-bus="${id}" style="--bus:${BUS_COLORS[id]}" aria-pressed="${padBuses(pad).includes(id)}" title="${esc(busCfg(id).name)}">${id}</button>`).join('');

function flash(id) {
  const el = document.querySelector(`.pad[data-id="${id}"]`);
  if (el && !P.settings.animations) { el.style.filter = 'brightness(1.6)'; setTimeout(() => (el.style.filter = ''), 120); }
}

function renderCues() {
  const ol = $('cueList');
  ol.innerHTML = '';
  if (!P.cueList.length) ol.innerHTML = '<p class="muted small">Sin cues todavía.</p>';
  P.cueList.forEach((c, i) => {
    const pad = findPad(c.padId); const bk = pad && bankOf(pad);
    const li = document.createElement('li');
    li.draggable = true;
    li.style.setProperty('--c', pad ? (pad.color || bankColor(bk)) : '#555');
    if (i === cueIndex) li.classList.add('next');
    if (i < cueIndex) li.classList.add('done');
    li.innerHTML = `<span class="num">${i + 1}</span>${svgIcon(pad ? (pad.icon || guessIcon(pad.name, bk.name)) : 'question')}<span class="nm">${esc(pad ? pad.name : '(botón eliminado)')}</span><button title="Subir">▲</button><button title="Bajar">▼</button><button title="Quitar">✕</button>`;
    li.onclick = (e) => { if (e.target.tagName !== 'BUTTON') { cueIndex = i; renderCues(); changed(); } };
    const [up, down, del] = li.querySelectorAll('button');
    up.onclick = () => { if (i > 0) { [P.cueList[i - 1], P.cueList[i]] = [P.cueList[i], P.cueList[i - 1]]; renderCues(); save(); } };
    down.onclick = () => { if (i < P.cueList.length - 1) { [P.cueList[i + 1], P.cueList[i]] = [P.cueList[i], P.cueList[i + 1]]; renderCues(); save(); } };
    del.onclick = () => { P.cueList.splice(i, 1); if (cueIndex > i) cueIndex--; renderCues(); save(); changed(); };
    li.ondragstart = (e) => e.dataTransfer.setData('text/cue', String(i));
    li.ondragover = (e) => e.preventDefault();
    li.ondrop = (e) => {
      e.preventDefault(); e.stopPropagation();
      const from = e.dataTransfer.getData('text/cue'), padId = e.dataTransfer.getData('text/pad');
      if (from !== '') { const [m] = P.cueList.splice(+from, 1); P.cueList.splice(i, 0, m); }
      else if (padId) P.cueList.splice(i, 0, { id: uid(), padId });
      ol.classList.remove('over'); renderCues(); save();
    };
    ol.appendChild(li);
  });
}

function renderPhrases() {
  const ul = $('ttsPhrases');
  ul.innerHTML = '';
  P.ttsPhrases.forEach((t, i) => {
    const li = document.createElement('li');
    li.innerHTML = `<span title="Clic para leer"></span><button title="Editar">✎</button><button title="Quitar">✕</button>`;
    li.firstChild.textContent = '🗣 ' + t;
    li.firstChild.onclick = () => speak(t);
    li.children[1].onclick = () => { $('ttsText').value = t; $('ttsText').focus(); };
    li.children[2].onclick = () => { P.ttsPhrases.splice(i, 1); renderPhrases(); save(); };
    ul.appendChild(li);
  });
}

// ======================= Animación por cuadro =======================
function voiceProgress(v) {
  const t = v.ctx.currentTime;
  const pad = voicePad(v) || {};
  const cur = currentIt(v, t);
  if (!cur) return { prog: 0, label: '' };
  const el = Math.max(0, t - cur.when), d = pad.loop ? cur.len : cur.fullLen;
  const nxt = cur.next;
  if (pad.loop && nxt && t > cur.when + cur.len && t < nxt.when) return { prog: 1, label: `pausa ${(nxt.when - t).toFixed(1)} s`, waiting: true };
  const reps = pad.loop ? (pad.loopCount ? ` · ${cur.rep}/${pad.loopCount}` : ` · ∞ ${cur.rep}`) : '';
  return { prog: Math.min(1, el / d), label: '-' + fmt(Math.max(0, d - el)) + reps };
}
function tickPads() {
  const byPad = new Map();
  for (const v of voices) if (!byPad.has(v.padId) || !v.stopping) byPad.set(v.padId, v);
  document.querySelectorAll('.pad[data-id]').forEach((el) => {
    const v = byPad.get(el.dataset.id);
    const pr = v ? voiceProgress(v) : null;
    el.classList.toggle('playing', !!v && !pr.waiting);
    el.classList.toggle('waiting', !!v && !!pr.waiting);
    el.querySelector('.prog i').style.width = v ? (pr.prog * 100).toFixed(1) + '%' : '0';
  });
}
let lastNowSig = '', lastPlayingBanks = '';
function tick() {
  tickPads();
  const groups = voiceGroups();
  document.body.classList.toggle('has-playing', groups.length > 0);
  const sig = groups.map((v) => v.gid + v.stopping).join();
  const list = $('nowList');
  if (sig !== lastNowSig) {
    lastNowSig = sig;
    $('nowCount').textContent = groups.length ? `(${groups.length})` : '';
    list.innerHTML = groups.length ? '' : '<div class="empty-now">Nada en reproducción</div>';
    for (const v of groups) {
      const pad = voicePad(v) || { name: '?' }; const bk = findPad(v.padId) && bankOf(pad);
      const d = document.createElement('div');
      d.className = 'it'; d.dataset.gid = v.gid;
      d.style.setProperty('--c', pad.color || (bk ? bankColor(bk) : '#ffce00'));
      d.innerHTML = `${svgIcon(pad.icon || guessIcon(pad.name, bk ? bk.name : ''))}<span class="n">${esc(pad.name)}${v.stopping ? ' <small class="muted">· desvaneciendo</small>' : ''}</span><span class="t"></span><button class="stop" title="Detener con desvanecido" aria-label="Detener ${esc(pad.name)}"><svg viewBox="0 0 24 24"><rect x="5" y="5" width="14" height="14" rx="2"/></svg></button><div class="bar"><i></i></div>${findPad(v.padId) ? `<div class="routes"><span>Salidas</span>${busToggles(pad)}</div>` : ''}`;
      d.querySelector('.stop').onclick = () => stopGroup(v.gid, Math.max(0.4, +pad.fadeOut || 0));
      d.querySelectorAll('.bt').forEach((b) => b.onclick = () => setPadBus(pad, b.dataset.bus, !b.classList.contains('on')));
      list.appendChild(d);
    }
    const pb = voices.map((v) => { const p = findPad(v.padId); return p && bankOf(p) ? bankOf(p).id : ''; }).sort().join();
    if (pb !== lastPlayingBanks) { lastPlayingBanks = pb; document.querySelectorAll('.cat[data-id]').forEach((c) => c.classList.toggle('playing', pb.includes(c.dataset.id))); }
  }
  for (const v of groups) {
    const d = list.querySelector(`[data-gid="${v.gid}"]`); if (!d) continue;
    const p = voiceProgress(v);
    d.querySelector('.t').textContent = p.label;
    d.querySelector('.bar i').style.width = (p.prog * 100) + '%';
  }
  drawVU();
  drawMeters();
  if (voices.length) sendRemoteThrottled();
  requestAnimationFrame(tick);
}

const vu = $('vu'), vctx = vu.getContext('2d'), freq = new Uint8Array(analyser.frequencyBinCount), peaks = new Array(22).fill(0);
function drawVU() {
  analyser.getByteFrequencyData(freq);
  const W = vu.width, H = vu.height, n = 22, bw = W / n;
  vctx.clearRect(0, 0, W, H);
  if (vu.offsetParent === null) return; // oculto en pantallas pequeñas
  const g = vctx.createLinearGradient(0, H, 0, 0);
  g.addColorStop(0, '#3dd68c'); g.addColorStop(0.6, '#ffce00'); g.addColorStop(1, '#e5484d');
  vctx.fillStyle = g;
  for (let i = 0; i < n; i++) {
    const idx = Math.floor(Math.pow(i / n, 1.6) * (freq.length * 0.7));
    const val = freq[idx] / 255;
    peaks[i] = Math.max(val, peaks[i] - 0.03);
    const h = Math.max(2, peaks[i] * (H - 6));
    vctx.globalAlpha = 0.35 + 0.65 * peaks[i];
    vctx.fillRect(i * bw + 2, H - 3 - h, bw - 3, h);
  }
  vctx.globalAlpha = 1;
}

function renderAll() { renderCats(); renderGrid(true); renderCues(); renderPhrases(); sendRemote(); syncGlobalHotkeys(); }

// ======================= Guardado y avisos =======================
let saveTimer = null;
function save() { clearTimeout(saveTimer); saveTimer = setTimeout(saveNow, 400); }
async function saveNow() { clearTimeout(saveTimer); try { await window.api.saveProject(P); } catch (e) { setStatus('⚠ Error al guardar: ' + e.message); } }
function setStatus(s) { $('status').textContent = s; }
function toast(s) { document.querySelectorAll('.toast').forEach((t) => t.remove()); const d = document.createElement('div'); d.className = 'toast'; d.textContent = s; (document.querySelector('dialog[open]') || document.body).appendChild(d); setTimeout(() => d.remove(), 2400); }

// ======================= Añadir audios =======================
function nextFreeKey(b) { const used = new Set(b.pads.map((p) => p.hotkey)); return AUTO_KEYS.find((k) => !used.has(k)) || ''; }
function addPads(items) {
  const b = curBank();
  for (const it of items) {
    b.pads.push(defaults({ id: uid(), name: it.name, file: it.file, color: COLORS[b.pads.length % COLORS.length], hotkey: nextFreeKey(b) }));
    loadBuffer(it.file).catch(() => {});
  }
  if (items.length) { renderAll(); save(); toast(`${items.length} audio(s) añadido(s) a “${bankLabel(b)}”`); }
}
async function addSoundsDialog() { addPads(await window.api.pickAudio()); }

let dragDepth = 0;
document.addEventListener('dragenter', (e) => { if (e.dataTransfer.types.includes('Files')) { dragDepth++; $('drop').classList.add('show'); } });
document.addEventListener('dragleave', (e) => { if (e.dataTransfer.types.includes('Files') && --dragDepth <= 0) { dragDepth = 0; $('drop').classList.remove('show'); } });
document.addEventListener('dragover', (e) => e.preventDefault());
document.addEventListener('drop', async (e) => {
  e.preventDefault(); dragDepth = 0; $('drop').classList.remove('show');
  if (!e.dataTransfer.files.length) return;
  const paths = [...e.dataTransfer.files].map((f) => window.api.pathForFile(f)).filter(Boolean);
  const items = await window.api.importFiles(paths);
  if (!items.length) setStatus('Ningún archivo de audio válido (mp3, wav, ogg, flac, m4a…)');
  addPads(items);
});
const cueOl = $('cueList');
cueOl.addEventListener('dragover', (e) => { if (e.dataTransfer.types.includes('text/pad')) { e.preventDefault(); cueOl.classList.add('over'); } });
cueOl.addEventListener('dragleave', () => cueOl.classList.remove('over'));
cueOl.addEventListener('drop', (e) => {
  const id = e.dataTransfer.getData('text/pad'); cueOl.classList.remove('over');
  if (!id) return; e.preventDefault();
  P.cueList.push({ id: uid(), padId: id }); renderCues(); save(); changed();
});

// ======================= Editor de botón =======================
let edPad = null, edColor = null, edKey = '', edFile = null, edIcon = null, edBuses = [];
function openEditor(pad) {
  edPad = pad; const bk = bankOf(pad);
  edColor = pad.color || bankColor(bk); edKey = pad.hotkey || ''; edFile = pad.file; edIcon = pad.icon || guessIcon(pad.name, bk.name);
  $('pName').value = pad.name;
  $('pFile').textContent = pad.file + (missing.has(pad.id) ? '  ⚠ no encontrado' : '');
  $('pKey').value = edKey; $('pKey').classList.remove('listening');
  $('pMode').value = pad.mode || 'restart';
  $('pVol').value = pad.volume; $('pVolVal').textContent = Math.round(pad.volume * 100) + '%';
  $('pLoop').checked = !!pad.loop; $('pLoopCount').value = String(pad.loopCount || 0); $('pLoopGap').value = pad.loopGap || 0;
  $('pFadeIn').value = pad.fadeIn || 0; $('pFadeOut').value = pad.fadeOut || 0;
  $('pStart').value = pad.start || 0; $('pEnd').value = pad.end || 0;
  $('pBank').innerHTML = P.banks.map((b) => `<option value="${b.id}">${esc(b.name)}</option>`).join('');
  $('pBank').value = bk.id;
  $('pColors').innerHTML = '';
  [...new Set([edColor, ...COLORS])].forEach((c) => {
    const s = document.createElement('span'); s.style.background = c; s.style.color = c; if (c === edColor) s.className = 'sel';
    s.onclick = () => { edColor = c; [...$('pColors').children].forEach((x) => x.classList.toggle('sel', x === s)); $('pIcons').style.setProperty('--sel', c); };
    $('pColors').appendChild(s);
  });
  $('pIcons').innerHTML = ''; $('pIcons').style.setProperty('--sel', edColor);
  Object.keys(ICONS).filter((k) => !['plus', 'loop'].includes(k)).forEach((k) => {
    const s = document.createElement('span'); s.innerHTML = svgIcon(k); s.title = k; if (k === edIcon) s.className = 'sel';
    s.onclick = () => { edIcon = k; [...$('pIcons').children].forEach((x) => x.classList.toggle('sel', x === s)); };
    $('pIcons').appendChild(s);
  });
  edBuses = padBuses(pad); renderEdBuses();
  fillRange($('pVol'));
  syncLoopBox();
  $('dlgPad').showModal();
}
function renderEdBuses() {
  $('pBuses').innerHTML = BUS_IDS.map((id) => { const on = edBuses.includes(id), c = busCfg(id); return `<button type="button" class="bt${on ? ' on' : ''}" data-bus="${id}" style="--bus:${BUS_COLORS[id]}" aria-pressed="${on}" title="${esc(deviceLabel(c.device))}"><b>${id}</b>${esc(c.name)}</button>`; }).join('');
  $('pBuses').querySelectorAll('.bt').forEach((b) => b.onclick = () => {
    const id = b.dataset.bus, on = edBuses.includes(id);
    if (on && edBuses.length === 1) return toast('El botón debe enviar al menos a una salida');
    edBuses = on ? edBuses.filter((x) => x !== id) : BUS_IDS.filter((x) => x === id || edBuses.includes(x));
    renderEdBuses();
  });
}
$('pBusAll').onclick = () => {
  const b = bankOf(edPad); if (!b) return;
  for (const p of b.pads) if (p !== edPad) { p.buses = [...edBuses]; applySends(p); }
  renderGrid(); save(); toast(`Salidas ${edBuses.join(' ')} aplicadas a toda la categoría “${bankLabel(b)}”`);
};
function syncLoopBox() { $('pLoopCount').disabled = $('pLoopGap').disabled = !$('pLoop').checked; }
$('pLoop').onchange = syncLoopBox;
$('pVol').oninput = () => { $('pVolVal').textContent = Math.round($('pVol').value * 100) + '%'; };
$('pKey').onclick = () => { $('pKey').classList.add('listening'); $('pKey').value = 'Pulsa una tecla… (Supr = quitar)'; };
$('pKey').onkeydown = (e) => {
  e.preventDefault(); e.stopPropagation();
  if (!$('pKey').classList.contains('listening')) return;
  if (['Delete', 'Backspace'].includes(e.key)) edKey = '';
  else { const k = keyName(e); if (!k) return; if (['Space', 'Escape'].includes(k)) return setStatus('Espacio y Esc están reservados'); edKey = k; }
  $('pKey').value = edKey; $('pKey').classList.remove('listening');
};
$('pReplace').onclick = async () => { const r = await window.api.pickAudio(); if (r[0]) { edFile = r[0].file; $('pFile').textContent = edFile; } };
function readEditor(target) {
  target.name = $('pName').value.trim() || 'Sin nombre';
  target.color = edColor; target.file = edFile; target.icon = edIcon;
  target.mode = $('pMode').value; target.volume = +$('pVol').value;
  target.loop = $('pLoop').checked; target.loopCount = +$('pLoopCount').value || 0; target.loopGap = Math.max(0, +$('pLoopGap').value || 0);
  target.fadeIn = +$('pFadeIn').value || 0; target.fadeOut = +$('pFadeOut').value || 0;
  target.start = +$('pStart').value || 0; target.end = +$('pEnd').value || 0;
  target.buses = [...edBuses];
}
$('pPreview').onclick = () => { const tmp = { ...edPad, id: 'preview' }; readEditor(tmp); voices.filter((v) => v.padId === 'preview').forEach((v) => stopVoice(v, 0.05)); playPad(tmp, { forceStart: true }); };
$('pCue').onclick = () => { P.cueList.push({ id: uid(), padId: edPad.id }); renderCues(); save(); toast('Añadido a la lista de cues'); };
$('pDup').onclick = () => {
  const b = bankOf(edPad); const c = { ...edPad, id: uid() }; readEditor(c); c.name += ' (copia)'; c.hotkey = '';
  b.pads.splice(b.pads.indexOf(edPad) + 1, 0, c);
  $('dlgPad').close(); renderAll(); save();
};
$('pDelete').onclick = () => {
  if (!confirm(`¿Eliminar el botón “${edPad.name}”?`)) return;
  for (const b of P.banks) b.pads = b.pads.filter((p) => p !== edPad);
  P.cueList = P.cueList.filter((c) => c.padId !== edPad.id);
  voices.filter((v) => v.padId === edPad.id).forEach((v) => stopVoice(v, 0.1));
  $('dlgPad').close(); renderAll(); save();
};
$('dlgPad').addEventListener('close', () => {
  voices.filter((v) => v.padId === 'preview').forEach((v) => stopVoice(v, 0.1));
  if ($('dlgPad').returnValue !== 'ok' || !edPad) return;
  readEditor(edPad);
  applySends(edPad);
  if (edKey) { const other = bankOf(edPad).pads.find((p) => p !== edPad && p.hotkey === edKey); if (other) { other.hotkey = ''; toast(`La tecla ${edKey} se quitó de “${other.name}”`); } }
  edPad.hotkey = edKey;
  missing.delete(edPad.id);
  const target = $('pBank').value;
  if (bankOf(edPad).id !== target) movePadToBank(edPad.id, target);
  renderAll(); save();
});

// ======================= Teclado =======================
function keyName(e) {
  let k = null; const c = e.code;
  if (/^Key[A-Z]$/.test(c)) k = c.slice(3);
  else if (/^Digit\d$/.test(c)) k = c.slice(5);
  else if (/^Numpad\d$/.test(c)) k = 'Num' + c.slice(6);
  else if (/^F\d{1,2}$/.test(c)) k = c;
  else if (c === 'Space') k = 'Space';
  else if (c === 'Escape') k = 'Escape';
  else if (['Minus', 'Equal', 'BracketLeft', 'BracketRight', 'Semicolon', 'Quote', 'Comma', 'Period', 'Slash', 'Backslash', 'Insert', 'Home', 'End', 'PageUp', 'PageDown', 'ArrowLeft', 'ArrowRight', 'NumpadAdd', 'NumpadSubtract', 'NumpadMultiply', 'NumpadDivide', 'NumpadDecimal'].includes(c)) {
    k = { ArrowLeft: 'Left', ArrowRight: 'Right', NumpadAdd: 'numadd', NumpadSubtract: 'numsub', NumpadMultiply: 'nummult', NumpadDivide: 'numdiv', NumpadDecimal: 'numdec' }[c] || c;
  }
  if (!k) return null;
  const mods = [e.ctrlKey && 'Ctrl', e.altKey && 'Alt', e.shiftKey && 'Shift'].filter(Boolean);
  return [...mods, k].join('+');
}
const lastFire = new Map();
function triggerKey(k) {
  const now = performance.now();
  if (now - (lastFire.get(k) || 0) < 80) return;
  lastFire.set(k, now);
  if (k === '__GO__') return go();
  if (k === '__STOP__') return stopAll();
  const pad = curBank().pads.find((p) => p.hotkey === k) || allPads().find((p) => p.hotkey === k);
  if (pad) playPad(pad);
}
document.addEventListener('keydown', (e) => {
  if (document.querySelector('dialog[open]')) return;
  const tag = (e.target.tagName || '').toLowerCase();
  if (['input', 'textarea', 'select'].includes(tag) && !['range', 'checkbox'].includes(e.target.type)) return;
  if (e.repeat) { if (e.code === 'Space') e.preventDefault(); return; }
  if (e.code === 'Escape' && document.body.classList.contains('panel-open')) { e.preventDefault(); setPanel(false); return; }
  if (e.code === 'Escape') { e.preventDefault(); stopAll(e.shiftKey ? 0 : undefined); return; }
  if (e.ctrlKey && e.code === 'KeyM') { e.preventDefault(); toggleMixer(); return; }
  if (e.code === 'Space' && !e.ctrlKey && !e.altKey) { e.preventDefault(); if (document.activeElement) document.activeElement.blur(); go(); return; }
  if (e.ctrlKey && e.code === 'KeyE') { e.preventDefault(); toggleEdit(); return; }
  if (e.ctrlKey && e.code === 'KeyF') { e.preventDefault(); $('search').focus(); $('search').select(); return; }
  if (e.ctrlKey && (e.code === 'ArrowDown' || e.code === 'ArrowUp')) {
    e.preventDefault(); const i = P.banks.indexOf(curBank()) + (e.code === 'ArrowDown' ? 1 : -1);
    if (P.banks[i]) selectBank(P.banks[i].id); return;
  }
  if (e.ctrlKey && /^Digit[1-9]$/.test(e.code)) { e.preventDefault(); const b = P.banks[+e.code.slice(5) - 1]; if (b) selectBank(b.id); return; }
  const k = keyName(e);
  if (k && allPads().some((p) => p.hotkey === k)) { e.preventDefault(); triggerKey(k); }
});

function toggleEdit() {
  editing = !editing;
  document.body.classList.toggle('editing', editing);
  $('btnEdit').setAttribute('aria-pressed', String(editing));
  $('hint').textContent = editing ? 'MODO EDICIÓN · clic = editar · arrastrar = reordenar o mover a otra categoría · Ctrl+E para salir'
    : 'Ctrl+E editar · Espacio GO · Esc detener todo · ∞ bucle en cada botón';
}

const isGlobalSafe = (k) => /(^|\+)(F\d{1,2}|Num\d|num\w+)$/.test(k) || /^(Ctrl|Alt)\+/.test(k);
async function syncGlobalHotkeys() {
  const keys = [...new Set(allPads().map((p) => p.hotkey).filter((k) => k && isGlobalSafe(k)))];
  const r = await window.api.setGlobalHotkeys(!!P.settings.globalHotkeys, keys);
  if (P.settings.globalHotkeys && r.failed.length) setStatus('⚠ Atajos globales en uso por otra app: ' + r.failed.join(', '));
}

// ======================= Control remoto =======================
let remoteOn = false, lastRemote = 0, remoteTimer = null;
function remoteState() {
  const playing = voiceGroups().filter((v) => !v.stopping && findPad(v.padId)).map((v) => ({ padId: v.padId, progress: voiceProgress(v).prog }));
  const next = P.cueList[cueIndex] && findPad(P.cueList[cueIndex].padId);
  return { banks: P.banks.map((b) => ({ id: b.id, name: bankLabel(b), pads: b.pads.map((p) => ({ id: p.id, name: p.name, color: p.color || bankColor(b), hotkey: p.hotkey, loop: !!p.loop, loopCount: +p.loopCount || 0 })) })), playing, cue: next ? `${cueIndex + 1}. ${next.name}` : null };
}
function sendRemote() { if (remoteOn) { lastRemote = performance.now(); window.api.sendRemoteState(remoteState()); } }
function sendRemoteThrottled() { if (remoteOn && performance.now() - lastRemote > 300) sendRemote(); }
function changed() { clearTimeout(remoteTimer); remoteTimer = setTimeout(sendRemote, 30); }
window.api.onRemoteCmd((c) => {
  if (c.type === 'play') { const p = findPad(c.id); if (p) playPad(p); }
  else if (c.type === 'loop') { const p = findPad(c.id); if (p) toggleLoop(p); }
  else if (c.type === 'stopAll') stopAll();
  else if (c.type === 'go') go();
  else if (c.type === 'tts' && typeof c.text === 'string') speak(c.text.slice(0, 500));
});
let remoteSel = 0, diag = null, diagBusy = false;
const KIND = { wifi: 'WiFi', cable: 'Cable', hotspot: 'Zona con cobertura (hotspot de esta PC)', virtual: 'Red virtual · no sirve para el celular' };
async function renderRemote(given) {
  const i = given || await window.api.remoteInfo();
  remoteOn = !!i.running;
  $('btnRemote').classList.toggle('on', remoteOn);
  $('rToggle').textContent = remoteOn ? 'Desactivar' : 'Activar control remoto';
  $('rToggle').className = remoteOn ? 'danger' : 'primary';
  if (!remoteOn) {
    $('rBody').innerHTML = `<p>Controla los sonidos desde un celular o tablet, solo con el navegador (sin instalar nada y sin internet).</p>
      <ol><li>Celular y computadora en la <b>misma red</b>: el mismo WiFi, el hotspot del celular, o la <b>Zona con cobertura</b> de esta PC.</li>
      <li>Pulsa <b>Activar</b> y escanea el código QR con la cámara.</li></ol>`;
    return;
  }
  const urls = i.urls.filter((u) => u.kind !== 'virtual').concat(i.urls.filter((u) => u.kind === 'virtual'));
  if (remoteSel >= urls.length) remoteSel = 0;
  const u = urls[remoteSel];
  const netName = u ? (u.kind === 'hotspot' ? 'Zona con cobertura de esta PC' : u.kind === 'wifi' && i.ssid ? i.ssid : (u.kind === 'cable' ? 'Red por cable' : u.iface)) : '';
  $('rBody').innerHTML = !u ? '<div class="netnow off"><span class="pulse"></span>Esperando una red… conecta la PC a un WiFi o activa la Zona con cobertura. El código QR aparecerá aquí automáticamente.</div>' : `
    <div class="netnow"><span class="pulse"></span>Conectado a <b>${esc(netName)}</b> · el QR se actualiza solo si cambias de red</div>
    <div class="remote-grid"><img src="${u.qr}" width="220" height="220" alt="QR">
    <div><div class="muted">PIN</div><div class="pin">${i.pin}</div>
      <div class="muted" style="margin:8px 0 4px">Red del código QR (elige la misma a la que está conectado el celular):</div>
      <div class="nets">${urls.map((x, k) => `<button class="net ${k === remoteSel ? 'sel' : ''} ${x.kind}" data-k="${k}"><b>${esc(x.url.split('#')[0])}</b><small>${esc(x.iface)} · ${KIND[x.kind]}${x.primary ? ' · recomendada' : ''}</small></button>`).join('')}</div>
    </div></div>
    <div class="diag" id="diag">${diagHTML()}</div>`;
  $('rBody').querySelectorAll('.net').forEach((b) => b.onclick = () => { remoteSel = +b.dataset.k; renderRemote(); });
  bindDiag();
  sendRemote();
  if (!diag && !diagBusy) runDiag();
}
function diagHTML() {
  if (diagBusy) return '<p class="muted">🔎 Revisando el firewall de Windows…</p>';
  if (!diag) return '';
  if (!diag.supported) return '';
  const lines = [];
  if (diag.error) lines.push(`<p>⚠ No se pudo revisar el firewall (${esc(diag.error)}).</p>`);
  else if (diag.blocked) lines.push('<p class="bad">⛔ <b>El firewall de Windows está BLOQUEANDO</b> el control remoto (hay una regla de bloqueo para esta app). Por eso el celular dice “tardó demasiado en responder”.</p>');
  else if (diag.partial) lines.push(`<p class="bad">⛔ <b>El firewall bloquea el control remoto en esta red.</b> El permiso actual solo vale para redes ${esc([...new Set(diag.rules.filter((x) => x.action === 'Allow').map((x) => trProfile(x.profile)))].join(' / '))}, y tu red es <b>${esc((diag.cats || []).map(trProfile).join(', '))}</b>. Por eso el celular dice “tardó demasiado en responder”.</p>`);
  else if (!diag.allowed) lines.push('<p class="bad">⛔ <b>El firewall de Windows no tiene permiso</b> para el control remoto: el celular no podrá conectarse (“tardó demasiado en responder”).</p>');
  else lines.push(`<p class="good">✅ Firewall de Windows: permitido para tu red (${esc((diag.cats || []).map(trProfile).join(', '))}).</p>`);
  const pub = (diag.profiles || []).filter((x) => x.category === 'Public');
  if (pub.length) lines.push(`<p class="muted small">Red “${esc(pub.map((x) => x.name || x.alias).join(', '))}” marcada como <b>pública</b>${diag.allowed && !diag.blocked ? ' (ya está cubierta por el permiso)' : ''}.</p>`);
  const fix = diag.blocked || !diag.allowed || diag.error;
  if (fix) lines.push('<p>👉 Pulsa <b>“Permitir en el firewall”</b> y luego <b>Sí</b> en el aviso de Windows. Después vuelve a escanear el QR.</p>');
  return lines.join('') + `<div class="row2">${fix ? '<button class="primary" id="btnFixFw">🛡 Permitir en el firewall (pide administrador)</button>' : ''}<button class="chip" id="btnRediag">↻ Volver a revisar</button><button class="chip" id="btnHotspot">📶 Zona con cobertura de Windows</button></div>
    <details class="tips"><summary>¿Sigue sin conectar?</summary>
      <p>Muchas redes WiFi de universidades e instituciones tienen <b>aislamiento de clientes</b>: los equipos conectados no pueden verse entre sí, aunque estén en la misma red. Solución (no necesita internet):</p>
      <ol><li><b>Opción A:</b> activa el <b>hotspot del celular</b>, conecta esta PC a ese hotspot y vuelve a abrir esta ventana.</li>
      <li><b>Opción B:</b> pulsa <b>“Zona con cobertura de Windows”</b>, actívala, conecta el celular a la red que crea la PC y elige aquí la red <i>192.168.137.1</i>.</li>
      <li>En el celular, desactiva los <b>datos móviles</b> mientras lo usas y escribe la dirección con <b>http://</b> (no https).</li></ol></details>`;
}
function trProfile(p) { return String(p || '').replace(/Public/g, 'pública').replace(/Private/g, 'privada').replace(/Domain/g, 'de dominio').replace(/Any/g, 'todas'); }
function bindDiag() {
  const f = $('btnFixFw'), r = $('btnRediag'), h = $('btnHotspot');
  if (f) f.onclick = async () => {
    f.disabled = true; f.textContent = 'Acepta el aviso de Windows (Sí)…';
    const res = await window.api.remoteFixFirewall();
    toast(res.ok ? '✅ Permiso del firewall agregado' : '⚠ ' + (res.error || 'No se pudo cambiar el firewall'));
    runDiag();
  };
  if (r) r.onclick = runDiag;
  if (h) h.onclick = () => window.api.openHotspot();
}
async function runDiag() {
  diagBusy = true; if ($('diag')) { $('diag').innerHTML = diagHTML(); }
  diag = await window.api.remoteDiagnose().catch(() => null);
  diagBusy = false;
  if ($('diag')) { $('diag').innerHTML = diagHTML(); bindDiag(); }
}
$('btnRemote').onclick = () => { diag = null; renderRemote(); $('dlgRemote').showModal(); };
$('rToggle').onclick = async () => { try { if (remoteOn) await window.api.remoteStop(); else { await window.api.remoteStart(); diag = null; } } catch (e) { setStatus('⚠ ' + e.message); } renderRemote(); };
$('rClose').onclick = () => $('dlgRemote').close();
// Cambio de red detectado: se elige la red nueva y se regenera el QR automáticamente
window.api.onNetChange((i) => {
  remoteSel = 0;
  const u = (i.urls || []).find((x) => x.kind !== 'virtual');
  const name = !u ? null : u.kind === 'hotspot' ? 'Zona con cobertura de esta PC' : (i.ssid || u.iface);
  toast(u ? `📶 Red detectada: ${name} — QR actualizado (${u.address})` : '📶 Sin red: conecta la PC a un WiFi u hotspot');
  if ($('dlgRemote').open) renderRemote(i); else sendRemote();
});

// ======================= Controles generales =======================
$('master').oninput = () => { busCfg('M').vol = +$('master').value; syncMasterUI(); applyBus('M'); save(); };
$('btnStopAll').onclick = (e) => stopAll(e.shiftKey ? 0 : undefined);
$('btnGo').onclick = go;
$('btnCuePrev').onclick = () => { cueIndex = Math.max(0, cueIndex - 1); renderCues(); changed(); };
$('btnCueNext').onclick = () => { cueIndex = Math.min(P.cueList.length, cueIndex + 1); renderCues(); changed(); };
$('btnEdit').onclick = toggleEdit;
$('btnMixer').onclick = () => toggleMixer();
$('btnMixerClose').onclick = () => toggleMixer(false);
const setPanel = (on) => { document.body.classList.toggle('panel-open', on); if (on) $('btnPanelClose').focus(); };
$('btnPanel').onclick = () => setPanel(true);
$('btnPanelClose').onclick = () => setPanel(false);
$('scrim').onclick = () => setPanel(false);
document.querySelectorAll('.tabs2 button').forEach((b) => b.onclick = () => {
  document.querySelectorAll('.tabs2 button').forEach((x) => x.classList.toggle('act', x === b));
  document.querySelectorAll('.tab').forEach((t) => t.hidden = t.id !== 'tab-' + b.dataset.tab);
});
$('ttsSpeak').onclick = () => speak($('ttsText').value.trim());
$('ttsStop').onclick = () => speechSynthesis.cancel();
$('ttsSave').onclick = () => { const t = $('ttsText').value.trim(); if (t && !P.ttsPhrases.includes(t)) { P.ttsPhrases.push(t); renderPhrases(); save(); } };
$('ttsText').onkeydown = (e) => { if (e.key === 'Enter' && e.ctrlKey) { e.preventDefault(); $('ttsSpeak').click(); } };
$('ttsVoice').onchange = () => { P.settings.ttsVoice = $('ttsVoice').value; save(); };
$('ttsRate').oninput = () => { P.settings.ttsRate = +$('ttsRate').value; save(); };
$('ttsDuck').onchange = () => { P.settings.ttsDuck = $('ttsDuck').checked; save(); };
$('search').addEventListener('input', () => { query = $('search').value; $('btnClearSearch').hidden = !query; renderCats(); renderGrid(true); });
$('search').addEventListener('keydown', (e) => {
  e.stopPropagation();
  if (e.key === 'Escape') { clearSearch(); $('search').blur(); renderCats(); renderGrid(true); }
  if (e.key === 'Enter') { const first = document.querySelector('.pad[data-id]'); if (first) first.click(); }
});
$('btnClearSearch').onclick = () => { clearSearch(); renderCats(); renderGrid(true); };
function clearSearch() { query = ''; $('search').value = ''; $('btnClearSearch').hidden = true; }

$('btnMenu').onclick = (e) => { e.stopPropagation(); $('menu').hidden = !$('menu').hidden; };
document.addEventListener('click', (e) => { if (!$('menu').hidden && !$('menu').contains(e.target)) $('menu').hidden = true; });
$('menu').addEventListener('click', async (e) => {
  const btn = e.target.closest && e.target.closest('[data-act]'); const act = btn && btn.dataset.act;
  if (!act) return;
  $('menu').hidden = true;
  if (act === 'add') addSoundsDialog();
  if (act === 'library') window.api.openLibrary();
  if (act === 'credits') window.api.openCredits();
  if (act === 'help') $('dlgHelp').showModal();
  if (act === 'update') checkUpdates();
  if (act === 'restore') {
    if (!confirm('Se añadirán de nuevo todas las categorías incluidas (tus botones no se borran). ¿Continuar?')) return;
    const banks = (await window.api.restoreLibrary()).map((b) => ({ ...b, pads: b.pads.map(defaults) }));
    P.banks.splice(0, 0, ...banks); bankId = banks[0].id; renderAll(); save(); preloadAll(); toast('Biblioteca restaurada');
  }
  if (act === 'export') { await saveNow(); const d = await window.api.exportProject(P); if (d) toast('Proyecto exportado'); }
  if (act === 'import') {
    try {
      const np = await window.api.importProject();
      if (!np) return;
      if (!confirm('Esto reemplazará los botones actuales por los del proyecto abierto. ¿Continuar?')) return;
      stopAll(0); P = normalize(np); bankId = P.banks[0].id; cueIndex = 0; missing.clear();
      initSettingsUI(); renderAll(); await saveNow(); preloadAll(); toast('Proyecto cargado');
    } catch (err) { setStatus('⚠ ' + err.message); }
  }
});
$('optLimiter').onchange = () => { P.settings.limiter = $('optLimiter').checked; setLimiter(P.settings.limiter); save(); };
$('optGlobal').onchange = () => { P.settings.globalHotkeys = $('optGlobal').checked; syncGlobalHotkeys(); save(); };
$('optAnim').onchange = () => { P.settings.animations = $('optAnim').checked; document.body.classList.toggle('noanim', !P.settings.animations); save(); };
$('optFade').onchange = () => { P.settings.stopFade = Math.max(0, +$('optFade').value || 0); save(); };
$('hClose').onclick = () => $('dlgHelp').close();
window.api.onGlobalHotkey(triggerKey);
window.api.onBeforeClose(async () => { await saveNow(); window.api.closeReady(); });

async function listOutputs() {
  try {
    outDevs = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audiooutput' && d.deviceId !== 'default' && d.deviceId !== 'communications');
  } catch { outDevs = []; }
  renderMixer();
}
// Al conectar/desconectar un dispositivo: si la salida guardada de un bus vuelve a existir, se reconecta sola
async function restoreBusDevices(quiet = true) {
  for (const c of P.buses) {
    const b = bus[c.id], dflt = c.id === 'M' ? '' : 'none';
    if (c.device === dflt && !(c.id === 'M' && b.sink && b.sink !== '')) continue;
    const present = c.device === '' || c.device === 'none' || outDevs.some((d) => d.deviceId === c.device);
    if (!present) { b.failed = true; continue; }
    if (b.sink === c.device && b.ctx && !b.failed) continue;
    await setBusDevice(c.id, c.device, quiet);
  }
  renderMixer();
}
navigator.mediaDevices && navigator.mediaDevices.addEventListener('devicechange', async () => { await listOutputs(); restoreBusDevices(); });

function defaults(x) { return Object.assign({ id: uid(), name: 'Sonido', file: '', color: '', icon: '', hotkey: '', volume: 1, loop: false, loopCount: 0, loopGap: 0, mode: 'restart', fadeIn: 0, fadeOut: 0, start: 0, end: 0, buses: ['M'] }, x); }
function normalize(p) {
  p.settings = Object.assign({ master: 1, outputDeviceId: '', stopFade: 1.5, ttsVoice: '', ttsRate: 1, ttsDuck: true, globalHotkeys: false, limiter: true, animations: true }, p.settings || {});
  p.banks = (p.banks && p.banks.length) ? p.banks : [{ id: uid(), name: 'Mis sonidos', pads: [] }];
  for (const b of p.banks) {
    b.id = b.id || uid();
    b.pads = (b.pads || []).map(defaults);
    // Colores unificados por categoría para la biblioteca incluida
    if (BANK_COLORS[b.name] && !b.neon) { b.pads.forEach((x) => { x.color = BANK_COLORS[b.name]; }); b.neon = true; }
    // Paleta institucional: solo se cambian los botones que conservan el color neón original
    if (BANK_COLORS[b.name] && !b.upec) { b.pads.forEach((x) => { if ((x.color || '').toLowerCase() === OLD_BANK_COLORS[b.name]) x.color = BANK_COLORS[b.name]; }); b.upec = true; }
    b.pads.forEach((x) => { x.buses = padBuses(x); });
  }
  // Buses: los proyectos anteriores pasan su salida y volumen general al Master
  const had = Array.isArray(p.buses);
  p.buses = DEFAULT_BUSES().map((d) => Object.assign(d, (had && p.buses.find((x) => x.id === d.id)) || {}));
  if (!had) Object.assign(p.buses[0], { device: p.settings.outputDeviceId || '', vol: +p.settings.master || 1 });
  p.cueList = p.cueList || []; p.ttsPhrases = p.ttsPhrases || [];
  return p;
}
function initSettingsUI() {
  syncMasterUI();
  $('optGlobal').checked = !!P.settings.globalHotkeys; $('optFade').value = P.settings.stopFade;
  $('optLimiter').checked = P.settings.limiter !== false; setLimiter(P.settings.limiter !== false);
  $('optAnim').checked = P.settings.animations !== false; document.body.classList.toggle('noanim', P.settings.animations === false);
  $('ttsRate').value = P.settings.ttsRate; fillRange($('ttsRate')); $('ttsDuck').checked = !!P.settings.ttsDuck;
  applyMaster(0.01);
  listOutputs().then(() => restoreBusDevices());
  $('mixer').hidden = !P.settings.mixerOpen; $('btnMixer').setAttribute('aria-pressed', String(!!P.settings.mixerOpen));
  loadVoices();
  toggleEdit(); toggleEdit();
}
async function preloadAll() {
  // Primero los efectos cortos (respuesta inmediata); la música se decodifica al primer uso
  const effects = allPads().filter((p) => !/^Música/.test(bankOf(p).name));
  for (const p of effects) { if (!p.file) continue; try { await loadBuffer(p.file); missing.delete(p.id); } catch { missing.add(p.id); } }
  for (const p of allPads().filter((x) => !effects.includes(x))) { if (!(await window.api.soundExists(p.file))) missing.add(p.id); }
  renderGrid();
  setStatus(missing.size ? `⚠ ${missing.size} botón(es) sin archivo de audio` : `Listo · ${allPads().length} sonidos y canciones disponibles`);
}

(async function init() {
  const { project, migrated } = await window.api.loadProject();
  P = normalize(project);
  bankId = P.banks[0].id;
  initSettingsUI();
  speechSynthesis.onvoiceschanged = loadVoices;
  renderAll();
  requestAnimationFrame(tick);
  preloadAll();
  save();
  if (migrated || !P.settings.seenBuses) { P.settings.seenBuses = true; setTimeout(() => toast('¡Nueva versión! Nuevo diseño UPEC y salidas de audio independientes (botón Salidas)'), 700); }
  window.__upec = { get P() { return P; }, playPad, stopAll, go, toggleLoop, get voices() { return voices; }, selectBank }; // para pruebas
})();

// ======================= Actualizaciones (GitHub) =======================
let upd = { state: 'idle' }, updAnnounced = '', updManual = false;
function renderUpdate(st) {
  upd = st || upd;
  const b = $('btnUpdate'), tx = $('btnUpdateTx'), v = $('verTag');
  v.textContent = 'v' + (upd.version || '');
  $('menuVersion').textContent = `Versión instalada ${upd.version || ''}` + ({ checking: ' · revisando…', none: ' · está al día', error: ` · ${upd.error || 'error'}`, dev: ' · modo desarrollo' }[upd.state] || '');
  const show = ['available', 'downloading', 'ready'].includes(upd.state);
  b.hidden = !show; v.classList.toggle('new', show);
  b.classList.toggle('busy', upd.state === 'downloading');
  b.disabled = upd.state === 'downloading';
  if (upd.state === 'downloading') tx.textContent = `Descargando ${upd.latest || ''}… ${upd.percent || 0}%`;
  else if (upd.state === 'ready') tx.textContent = `Actualizar ahora a ${upd.latest}`;
  else if (upd.state === 'available') tx.textContent = `Descargar versión ${upd.latest}`;
  b.title = upd.state === 'ready' ? 'Se guarda todo, se cierra, se instala y se vuelve a abrir solo' : upd.state === 'available' ? 'Abre la página de descarga (Mac)' : '';
  v.title = show ? `Hay una versión nueva: ${upd.latest}` : 'Buscar actualizaciones';
  if ((upd.state === 'ready' || upd.state === 'available') && updAnnounced !== upd.latest) { updAnnounced = upd.latest; toast(`⬆ Mindalae UPEC ${upd.latest} lista: pulsa el botón amarillo “${tx.textContent}” cuando quieras`); }
  if (updManual && ['none', 'error', 'dev'].includes(upd.state)) { updManual = false; toast(upd.state === 'none' ? `✅ Tienes la última versión (${upd.version})` : upd.state === 'dev' ? 'Las actualizaciones solo funcionan en la app instalada' : `⚠ ${upd.error}`); }
}
async function checkUpdates() { updManual = true; renderUpdate(Object.assign({}, upd, { state: 'checking' })); renderUpdate(await window.api.updateCheck()); }
$('btnUpdate').onclick = async () => {
  if (upd.state === 'ready') {
    if (voiceGroups().length && !confirm('Hay sonidos reproduciéndose. ¿Actualizar ahora de todos modos? (se detendrán)')) return;
    await saveNow(); setStatus('Instalando la actualización… el programa se volverá a abrir solo'); window.api.updateInstall();
  } else if (upd.state === 'available') window.api.updateInstall();
};
$('verTag').onclick = checkUpdates;
window.api.onUpdateState(renderUpdate);
window.api.updateState().then(renderUpdate);
