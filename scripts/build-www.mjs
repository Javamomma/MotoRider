// Copies the web app into www/, the folder the native apps (Capacitor) and the website both ship.
import fs from 'node:fs';

const FILES = ['index.html', 'hud.html', 'manifest.webmanifest', 'sw.js', 'css', 'js', 'fonts', 'icons', 'sounds', 'vendor'];
fs.rmSync('www', { recursive: true, force: true });
fs.mkdirSync('www');
for (const f of FILES) fs.cpSync(f, `www/${f}`, { recursive: true });
console.log(`www/ built from ${FILES.join(', ')}`);
