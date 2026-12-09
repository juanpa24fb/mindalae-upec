# Mindalae UPEC

Sistema de efectos de sonido y música para eventos de la Universidad Politécnica Estatal del Carchi (UPEC):
botones de sonido, música de fondo con bucle, lista de cues, texto a voz y control remoto desde el celular por WiFi.

## Salidas de audio (buses)

Como en vMix: un **Master** y cuatro buses **A–D**, cada uno a un dispositivo distinto (parlantes, HDMI, consola, interfaz o cable virtual como VB-Cable).

1. Pulsa **Salidas** (Ctrl+M) y elige el dispositivo de cada bus.
2. Marca a qué buses envía cada botón: en **Editar**, con **+ Esta categoría** en el bus, o en vivo con las letras **M A B C D** en *Sonando ahora*.
3. Por defecto los botones salen solo por el Master; un bus sin botones muestra "Sin botones".

## Descargar

Ve a **[Releases](https://github.com/juanpa24fb/mindalae-upec/releases/latest)**:

- **Windows:** `Mindalae-UPEC-x.y.z-win-x64.exe` → instálalo. Si aparece "Windows protegió su PC": *Más información → Ejecutar de todas formas*.
- **Mac:** `Mindalae-UPEC-x.y.z-mac-universal.dmg` → arrastra la app a Aplicaciones. La primera vez: clic derecho sobre la app → *Abrir*.

## Actualizaciones automáticas

La app revisa GitHub al abrirse, cada 30 minutos y cada vez que vuelve a tener internet.

- **Windows:** descarga la versión nueva sola y la instala al cerrar el programa (o al pulsar *Reiniciar y actualizar*).
- **Mac:** avisa que hay versión nueva y abre la página de descarga (macOS solo permite instalar sola una app firmada con Apple Developer).

## Publicar una versión nueva

1. Cambia `"version"` en `package.json` (por ejemplo `2.3.1`).
2. Sube el cambio a `main` (commit + push, o *Push origin* en GitHub Desktop).
3. GitHub Actions compila el `.exe` y el `.dmg` y los publica en Releases (~10 min). Las apps instaladas se actualizan solas.

Si subes cambios sin cambiar la versión, no se publica nada nuevo.

## Desarrollo

```
npm install
npm start
```

Los sonidos incluidos están en `assets/sonidos` (créditos y licencias en `assets/CREDITOS.txt`).
