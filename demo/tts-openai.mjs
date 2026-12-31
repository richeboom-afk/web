// Speaks each scene's narration with OpenAI text-to-speech and saves one WAV per scene.
// Needs OPENAI_API_KEY in the environment (API billing, separate from a ChatGPT subscription).
// Optional: OPENAI_TTS_MODEL (default gpt-4o-mini-tts), OPENAI_TTS_VOICE (default coral),
//           OPENAI_TTS_INSTRUCTIONS (speaking style; only used by models that support it).
import fs from 'node:fs';
import path from 'node:path';

const [scenesJson, outDir] = process.argv.slice(2);
if (!scenesJson || !outDir) throw new Error('usage: node tts-openai.mjs <scenes.json> <outDir>');

const apiKey = process.env.OPENAI_API_KEY;
if (!apiKey) throw new Error('OPENAI_API_KEY is not set.');

const model = process.env.OPENAI_TTS_MODEL ?? 'gpt-4o-mini-tts';
const voice = process.env.OPENAI_TTS_VOICE ?? 'coral';
const instructions = process.env.OPENAI_TTS_INSTRUCTIONS
  ?? 'You are narrating a software product demo video. Speak clearly and warmly, at a relaxed, steady pace, like a friendly product specialist. Pronounce "A V" as the letters A and V, and "PREM" as "prem".';

fs.mkdirSync(outDir, { recursive: true });
const scenes = JSON.parse(fs.readFileSync(scenesJson, 'utf8'));

for (const scene of scenes) {
  const body = { model, voice, input: scene.narration, response_format: 'wav' };
  if (!model.startsWith('tts-1')) body.instructions = instructions; // older tts-1 models don't take instructions

  const response = await fetch('https://api.openai.com/v1/audio/speech', {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    const detail = await response.text().catch(() => '');
    throw new Error(`OpenAI TTS failed for scene "${scene.id}": ${response.status} ${response.statusText} ${detail.slice(0, 300)}`);
  }
  fs.writeFileSync(path.join(outDir, `${scene.id}.wav`), Buffer.from(await response.arrayBuffer()));
  console.log(`spoke ${scene.id} (openai ${model}/${voice})`);
}
