// Combines one video's screen recording, narration and captions into out/<video>/conneks-<video>.mp4.
// Also writes captions.srt (for YouTube) and out/chapters.txt (paste into the video description).
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const DEMO = import.meta.dirname;
const VIDEO = process.argv[2];
if (!VIDEO) throw new Error('usage: node build.mjs <video>');
const OUT = path.join(DEMO, 'out', VIDEO);
const OUTPUT_FILE = `conneks-${VIDEO}.mp4`;
const scenes = JSON.parse(fs.readFileSync(path.join(DEMO, 'videos', VIDEO, 'scenes.json'), 'utf8'));
const recorded = JSON.parse(fs.readFileSync(path.join(OUT, 'timeline.json'), 'utf8'));

// Playwright's recorder runs slightly slower than the wall clock when the machine is busy, so the
// video ends up a few percent longer than the session. Stretch scene start times to match.
const videoSeconds = parseFloat(String(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', path.join(OUT, 'recording.webm')])));
const stretch = videoSeconds / recorded.totalSeconds;
const timeline = recorded.scenes.map(s => ({ ...s, start: s.start * stretch }));
console.log(`video ${videoSeconds.toFixed(1)}s vs session ${recorded.totalSeconds.toFixed(1)}s -> timing x${stretch.toFixed(3)}`);

// --- captions: split each narration into short lines, timed by length across its audio ---
const srtTime = s => {
  const ms = Math.max(0, Math.round(s * 1000));
  const pad = (n, w = 2) => String(n).padStart(w, '0');
  return `${pad(Math.floor(ms / 3600000))}:${pad(Math.floor(ms / 60000) % 60)}:${pad(Math.floor(ms / 1000) % 60)},${pad(ms % 1000, 3)}`;
};

const splitCaption = text => {
  const sentences = text.match(/[^.!?:]+[.!?:]*/g)?.map(s => s.trim()).filter(Boolean) ?? [text];
  const lines = [];
  for (const sentence of sentences) {
    if (sentence.length <= 80) { lines.push(sentence); continue; }
    // Break long sentences at commas, keeping pieces under ~80 characters.
    let current = '';
    for (const part of sentence.split(/(?<=,)\s+/)) {
      if (current && (current + ' ' + part).length > 80) { lines.push(current); current = part; }
      else current = current ? `${current} ${part}` : part;
    }
    if (current) lines.push(current);
  }
  return lines;
};

let srt = '';
let index = 1;
for (const t of timeline) {
  const scene = scenes.find(s => s.id === t.id);
  const lines = splitCaption(scene.narration);
  const totalChars = lines.reduce((n, l) => n + l.length, 0);
  let at = t.start;
  for (const line of lines) {
    const dur = (line.length / totalChars) * t.audio;
    srt += `${index++}\n${srtTime(at)} --> ${srtTime(at + dur)}\n${line}\n\n`;
    at += dur;
  }
}
fs.writeFileSync(path.join(OUT, 'captions.srt'), srt);

// --- chapters for the video description ---
const mmss = s => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const chapters = timeline.map((t, i) => `${i === 0 ? '0:00' : mmss(t.start)} ${t.title}`).join('\n');
fs.writeFileSync(path.join(OUT, 'chapters.txt'), chapters + '\n');

// --- ffmpeg: delay each scene's narration to its start time, mix, burn in captions ---
const args = ['-y', '-i', 'recording.webm'];
timeline.forEach(t => args.push('-i', path.join('voice', `${t.id}.wav`)));
const delays = timeline.map((t, i) => {
  const ms = Math.round(t.start * 1000);
  return `[${i + 1}:a]adelay=${ms}|${ms}[a${i}]`;
});
const mix = `${timeline.map((_, i) => `[a${i}]`).join('')}amix=inputs=${timeline.length}:normalize=0:duration=longest[aout]`;
const captionStyle = "FontName=Segoe UI,FontSize=11,PrimaryColour=&H00FFFFFF,OutlineColour=&H90000000,BorderStyle=3,Outline=1,Shadow=0,MarginV=14";
const video = `[0:v]subtitles=captions.srt:force_style='${captionStyle}'[vout]`;

args.push(
  '-filter_complex', [...delays, mix, video].join(';'),
  '-map', '[vout]', '-map', '[aout]',
  '-r', '30', '-c:v', 'libx264', '-preset', 'medium', '-crf', '20', '-pix_fmt', 'yuv420p',
  '-c:a', 'aac', '-b:a', '160k',
  OUTPUT_FILE,
);

execFileSync('ffmpeg', args, { cwd: OUT, stdio: ['ignore', 'ignore', 'inherit'] });
console.log(`built ${path.join(OUT, OUTPUT_FILE)}`);
console.log(`chapters:\n${chapters}`);
