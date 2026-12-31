// Drives the app through every scene of one video with Playwright and records the screen.
// Each scene lasts at least as long as its narration, so voice and actions line up.
//   node demo/record.mjs <video>     (video = folder name under demo/videos)
// Output: out/<video>/recording.webm and out/<video>/timeline.json (scene start times, seconds).
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';

const DEMO = import.meta.dirname;
const ROOT = path.resolve(DEMO, '..');
const VIDEO = process.argv[2];
if (!VIDEO) throw new Error('usage: node record.mjs <video>');
const VIDEO_DIR = path.join(DEMO, 'videos', VIDEO);
const OUT = path.join(DEMO, 'out', VIDEO);
const DATA = path.join(DEMO, 'out', 'data');
const PORT = 5199; // separate port = separate browser storage, so demo data never mixes with real projects
const APP_URL = `http://localhost:${PORT}/`;
const SIZE = { width: 1600, height: 900 };
const SCENE_PAD_MS = 700; // breathing room after each narration

const scenes = JSON.parse(fs.readFileSync(path.join(VIDEO_DIR, 'scenes.json'), 'utf8'));
const durations = JSON.parse(fs.readFileSync(path.join(OUT, 'durations.json'), 'utf8'));
const projects = JSON.parse(fs.readFileSync(path.join(DATA, 'projects.json'), 'utf8'));
const makeActions = (await import(pathToFileURL(path.join(VIDEO_DIR, 'actions.mjs')).href)).default;

// --- dev server ---
const vite = spawn(process.execPath, [path.join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js'), '--port', String(PORT), '--strictPort'], { cwd: ROOT, stdio: 'ignore' });
const stopVite = () => { try { vite.kill(); } catch { /* already stopped */ } };
process.on('exit', stopVite);

async function waitForServer(url, timeoutMs = 30000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    try { if ((await fetch(url)).ok) return; } catch { /* not up yet */ }
    await new Promise(r => setTimeout(r, 300));
  }
  throw new Error(`Dev server did not start at ${url}`);
}
await waitForServer(APP_URL);

// --- browser ---
const browser = await chromium.launch();
const context = await browser.newContext({
  viewport: SIZE,
  recordVideo: { dir: path.join(OUT, 'video'), size: SIZE },
});

await context.addInitScript(({ projects }) => {
  // Seed demo projects once per session, starting from a clean slate.
  if (!sessionStorage.getItem('demo-seeded')) {
    localStorage.clear();
    for (const p of projects) localStorage.setItem(`conneks.data.${p.meta.jobName}`, JSON.stringify(p));
    sessionStorage.setItem('demo-seeded', '1');
  }
  // Printing would open a native dialog; the demo stops at the preview.
  window.print = () => {};

  // Visible cursor + click ripple (headless recordings have no cursor).
  const install = () => {
    const cursor = document.createElement('div');
    cursor.innerHTML = '<svg width="24" height="24" viewBox="0 0 24 24"><path d="M4 2l7 19 2.6-7.4L21 11z" fill="#fff" stroke="#111" stroke-width="1.6" stroke-linejoin="round"/></svg>';
    Object.assign(cursor.style, { position: 'fixed', left: '0', top: '0', zIndex: '2147483647', pointerEvents: 'none', transform: 'translate(-100px,-100px)', filter: 'drop-shadow(0 1px 2px rgba(0,0,0,.4))' });
    document.documentElement.appendChild(cursor);
    addEventListener('mousemove', e => { cursor.style.transform = `translate(${e.clientX - 4}px, ${e.clientY - 2}px)`; }, true);
    addEventListener('mousedown', e => {
      const ring = document.createElement('div');
      Object.assign(ring.style, { position: 'fixed', left: `${e.clientX - 18}px`, top: `${e.clientY - 18}px`, width: '36px', height: '36px', borderRadius: '50%', border: '3px solid #f39c12', zIndex: '2147483646', pointerEvents: 'none', transition: 'transform .45s ease-out, opacity .45s ease-out' });
      document.documentElement.appendChild(ring);
      requestAnimationFrame(() => { ring.style.transform = 'scale(1.8)'; ring.style.opacity = '0'; });
      setTimeout(() => ring.remove(), 500);
    }, true);
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', install); else install();
}, { projects });

const page = await context.newPage();
const t0 = Date.now();
page.on('dialog', d => d.accept());
await page.goto(APP_URL);
await page.waitForLoadState('networkidle');

// --- helpers shared with every video's actions ---
const wait = ms => page.waitForTimeout(ms);

async function moveTo(locator, pause = 250) {
  await locator.scrollIntoViewIfNeeded({ timeout: 3000 }).catch(() => {});
  const box = await locator.boundingBox({ timeout: 3000 }).catch(() => null);
  if (!box) return false;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 22 });
  await wait(pause);
  return true;
}
async function click(locator, pause = 450) {
  await moveTo(locator);
  await locator.click({ timeout: 5000 });
  await wait(pause);
}
async function hoverMenu(buttonName, itemName) {
  await moveTo(page.getByRole('button', { name: buttonName }), 600);
  await click(page.getByRole('button', { name: itemName }), 900);
}
async function scrollBy(selector, top, ms = 1400) {
  await page.evaluate(([s, t]) => document.querySelector(s)?.scrollBy({ top: t, behavior: 'smooth' }), [selector, top]);
  await wait(ms);
}
async function scrollGridX(left, ms = 1200) {
  await page.evaluate(l => document.querySelector('.ag-body-horizontal-scroll-viewport')?.scrollTo({ left: l, behavior: 'smooth' }), left);
  await wait(ms);
}
// Draw a pulsing outline around an element for a moment, to point something out.
async function highlight(locator, ms = 2200, color = '#f39c12') {
  const box = await locator.boundingBox({ timeout: 3000 }).catch(() => null);
  if (!box) return;
  await page.evaluate(([b, ms, color]) => {
    const h = document.createElement('div');
    Object.assign(h.style, { position: 'fixed', left: `${b.x - 4}px`, top: `${b.y - 4}px`, width: `${b.width + 8}px`, height: `${b.height + 8}px`, border: `3px solid ${color}`, borderRadius: '6px', boxShadow: `0 0 0 4px ${color}33`, zIndex: '2147483644', pointerEvents: 'none', transition: 'opacity .4s', opacity: '0' });
    document.documentElement.appendChild(h);
    requestAnimationFrame(() => { h.style.opacity = '1'; });
    setTimeout(() => { h.style.opacity = '0'; }, ms);
    setTimeout(() => h.remove(), ms + 500);
  }, [box, ms, color]);
}
async function banner(title) {
  await page.evaluate(t => {
    document.getElementById('demo-banner')?.remove();
    const b = document.createElement('div');
    b.id = 'demo-banner';
    b.textContent = t;
    Object.assign(b.style, { position: 'fixed', top: '86px', left: '50%', transform: 'translateX(-50%)', zIndex: '2147483645', pointerEvents: 'none', background: 'rgba(20,24,28,.88)', color: '#fff', font: '600 20px "Segoe UI", sans-serif', padding: '8px 22px', borderRadius: '22px', boxShadow: '0 4px 14px rgba(0,0,0,.35)', transition: 'opacity .5s', opacity: '0' });
    document.documentElement.appendChild(b);
    requestAnimationFrame(() => { b.style.opacity = '1'; });
    setTimeout(() => { b.style.opacity = '0'; }, 2600);
    setTimeout(() => b.remove(), 3200);
  }, title);
}

const actions = makeActions({
  page, wait, moveTo, click, hoverMenu, scrollBy, scrollGridX, highlight,
  data: { importFile: path.join(DATA, 'Lobby_AV_Phase2.xlsx') },
});

// --- run scenes ---
const timeline = [];
for (const [i, scene] of scenes.entries()) {
  const start = Date.now();
  timeline.push({ id: scene.id, title: scene.title, start: (start - t0) / 1000, audio: durations[scene.id] });
  console.log(`scene ${scene.id}`);
  if (i > 0) await banner(scene.title);
  try {
    await actions[scene.id]?.();
  } catch (error) {
    console.warn(`  scene ${scene.id}: action failed, continuing (${error.message.split('\n')[0]})`);
  }
  const remaining = durations[scene.id] * 1000 + SCENE_PAD_MS - (Date.now() - start);
  if (remaining > 0) await wait(remaining);
}
await wait(1500);
const totalSeconds = (Date.now() - t0) / 1000;

const video = page.video();
await context.close();
await browser.close();
stopVite();

const recording = path.join(OUT, 'recording.webm');
fs.rmSync(recording, { force: true });
fs.renameSync(await video.path(), recording);
fs.writeFileSync(path.join(OUT, 'timeline.json'), JSON.stringify({ totalSeconds, scenes: timeline }, null, 2));
console.log(`recorded ${totalSeconds.toFixed(1)}s -> ${recording}`);
process.exit(0);
