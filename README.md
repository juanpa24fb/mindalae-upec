# Mindalae UPEC

Sistema de efectos de sonido y música para eventos de la Universidad Politécnica Estatal del Carchi (UPEC):
botones de sonido, música de fondo con bucle, lista de cues, texto a voz y control remoto desde el celular por WiFi.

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
