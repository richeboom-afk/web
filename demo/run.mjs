// One command per demo video:
//   npm run demo -- <video> [step]
//   video: a folder under demo/videos (e.g. tour, whats-new)
//   step:  start from data | voice | record | build (default: data, i.e. everything)
// Voice: OpenAI when OPENAI_API_KEY is set (override with DEMO_VOICE=windows), otherwise Windows.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const DEMO = import.meta.dirname;
const videos = fs.readdirSync(path.join(DEMO, 'videos'));
const [video, from = 'data'] = process.argv.slice(2);
if (!videos.includes(video)) throw new Error(`Choose a video: ${videos.join(', ')}  (npm run demo -- <video> [step])`);

const steps = ['data', 'voice', 'record', 'build'];
if (!steps.includes(from)) throw new Error(`Unknown step "${from}". Use one of: ${steps.join(', ')}`);

const SCENES = path.join(DEMO, 'videos', video, 'scenes.json');
const OUT = path.join(DEMO, 'out', video);
const VOICE_DIR = path.join(OUT, 'voice');
fs.mkdirSync(OUT, { recursive: true });

const run = (cmd, args) => execFileSync(cmd, args, { stdio: 'inherit' });
const shouldRun = step => steps.indexOf(step) >= steps.indexOf(from);

if (shouldRun('data')) run(process.execPath, [path.join(DEMO, 'make-data.mjs')]);

if (shouldRun('voice')) {
  const useOpenAI = process.env.DEMO_VOICE ? process.env.DEMO_VOICE === 'openai' : Boolean(process.env.OPENAI_API_KEY);
  fs.rmSync(VOICE_DIR, { recursive: true, force: true });
  if (useOpenAI) {
    run(process.execPath, [path.join(DEMO, 'tts-openai.mjs'), SCENES, VOICE_DIR]);
  } else {
    run('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(DEMO, 'tts.ps1'), '-ScenesJson', SCENES, '-OutDir', VOICE_DIR]);
  }
  // Measure each clip so the recorder can hold every scene for its full narration.
  const scenes = JSON.parse(fs.readFileSync(SCENES, 'utf8'));
  const durations = Object.fromEntries(scenes.map(s => {
    const out = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', path.join(VOICE_DIR, `${s.id}.wav`)]);
    return [s.id, parseFloat(String(out))];
  }));
  fs.writeFileSync(path.join(OUT, 'durations.json'), JSON.stringify(durations, null, 2));
  const total = Object.values(durations).reduce((a, b) => a + b, 0);
  console.log(`narration: ${total.toFixed(0)}s across ${scenes.length} scenes (${useOpenAI ? 'OpenAI' : 'Windows'} voice)`);
}

if (shouldRun('record')) run(process.execPath, [path.join(DEMO, 'record.mjs'), video]);
if (shouldRun('build')) run(process.execPath, [path.join(DEMO, 'build.mjs'), video]);
