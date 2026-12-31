import { useMemo, useState } from "react";
import type { WireRecord, JobMeta } from "./app";

// Patch bay designation strips: one strip per patch panel device (device name starting with "PP-").
// Each channel shows the device feeding it, traced back through pass-throughs such as wall plates.

// Panel models. Dimensions come from the manufacturer's designation strip spec.
export const PANEL_MODELS = {
  '32MCKA-ST': { name: 'Canare 32MCKA-ST (1RU, 12G-SDI)', channels: 32, pitchMm: 13.05, stripLenMm: 426, stripHMm: 8.5 },
} as const;
type ModelId = keyof typeof PANEL_MODELS;
type Model = typeof PANEL_MODELS[ModelId];

const text = (v: unknown) => String(v ?? '').trim();
const key = (dev: unknown, port: unknown) => `${text(dev).toUpperCase()}|${text(port).toUpperCase()}`;
export const isPatchPanel = (dev: unknown) => /^PP-/i.test(text(dev));
// Channel number = first number in the PORT field ("3", "CH 3", "IN-03" all mean channel 3).
const channelOf = (port: unknown) => { const m = text(port).match(/\d+/); return m ? parseInt(m[0], 10) : null; };

type End = { dev: string; port: string };
const ends = (r: WireRecord): [End, End] => [
  { dev: text(r.src_dev), port: text(r.src_port) },
  { dev: text(r.dst_dev), port: text(r.dst_port) },
];

type Hop = { dev: string; port: string; wire: string; modifier: string };
type Channel = { channel: number; label: string; traced: string; custom: boolean; path: Hop[]; conflicts: string[] };
type Strip = { panel: string; channels: Map<number, Channel>; problems: string[] };

// Follow the circuit from the far end of `start` away from the panel. If another wire lands on the
// same device + port (a wall plate, floor box, etc.), continue along that wire. Stops at the first
// end with nothing else connected, or at another patch panel.
function traceFeeder(start: WireRecord, farEnd: End, byEnd: Map<string, WireRecord[]>): Hop[] {
  const path: Hop[] = [{ ...farEnd, wire: text(start.wireNumber), modifier: text(start.modifier) }];
  const seen = new Set<WireRecord>([start]);
  let at = farEnd;
  for (let i = 0; i < 20 && at.port && !isPatchPanel(at.dev); i++) {
    const next = (byEnd.get(key(at.dev, at.port)) ?? []).find(w => !seen.has(w));
    if (!next) break;
    seen.add(next);
    const [a, b] = ends(next);
    at = key(a.dev, a.port) === key(at.dev, at.port) ? b : a;
    path.push({ ...at, wire: text(next.wireNumber), modifier: text(next.modifier) });
  }
  return path;
}

export function buildStrips(rows: WireRecord[], model: Model): Strip[] {
  const byEnd = new Map<string, WireRecord[]>();
  for (const r of rows) for (const e of ends(r)) {
    if (!e.dev || !e.port) continue;
    const k = key(e.dev, e.port);
    byEnd.set(k, [...(byEnd.get(k) ?? []), r]);
  }

  const strips = new Map<string, Strip>();
  const strip = (panel: string) => {
    const k = panel.toUpperCase();
    if (!strips.has(k)) strips.set(k, { panel, channels: new Map(), problems: [] });
    return strips.get(k)!;
  };

  // The feeding side wins: a wire whose B side is the panel is fed by its A side. A wire leaving the
  // panel (panel on the A side) is used only when nothing feeds that channel.
  const passes: Array<'feed' | 'out'> = ['feed', 'out'];
  for (const pass of passes) {
    for (const r of rows) {
      const [a, b] = ends(r);
      const sides: Array<[End, End]> = pass === 'feed' ? [[b, a]] : [[a, b]];
      for (const [panelEnd, farEnd] of sides) {
        if (!isPatchPanel(panelEnd.dev)) continue;
        const s = strip(panelEnd.dev);
        const ch = channelOf(panelEnd.port);
        const wire = text(r.wireNumber) || '(no WIRE#)';
        if (ch === null) { s.problems.push(`${wire}: PORT "${panelEnd.port}" has no channel number`); continue; }
        if (ch < 1 || ch > model.channels) { s.problems.push(`${wire}: channel ${ch} is outside 1–${model.channels}`); continue; }
        if (!farEnd.dev) continue;
        const path = traceFeeder(r, farEnd, byEnd);
        // A MODIFIER on any wire in the circuit replaces the traced name; the one nearest the panel wins.
        const traced = path[path.length - 1].dev;
        const modifier = path.find(h => h.modifier)?.modifier ?? '';
        const label = modifier || traced;
        const existing = s.channels.get(ch);
        if (!existing) { s.channels.set(ch, { channel: ch, label, traced, custom: !!modifier, path, conflicts: [] }); continue; }
        if (pass === 'feed' && existing.label.toUpperCase() !== label.toUpperCase()) existing.conflicts.push(`${label} (${wire})`);
      }
    }
  }
  return [...strips.values()].sort((x, y) => x.panel.localeCompare(y.panel, undefined, { numeric: true }));
}

// Long names break at the hyphen nearest the middle (PLAYBACK-SERVER-01 -> PLAYBACK- / SERVER-01).
const splitLabel = (label: string): string[] => {
  if (label.length <= 7) return [label];
  const cuts = [...label.matchAll(/[-_ /]/g)].map(m => m.index! + 1).filter(i => i > 0 && i < label.length);
  if (!cuts.length) return [label];
  const at = cuts.reduce((best, i) => Math.abs(i - label.length / 2) < Math.abs(best - label.length / 2) ? i : best);
  return [label.slice(0, at).trim(), label.slice(at).trim()];
};

// Largest font (in mm) that fits the lines in a cell; bold Arial caps run about 0.72em wide.
const fitMm = (lines: string[], widthMm: number, heightMm: number) => {
  const longest = Math.max(1, ...lines.map(l => l.length));
  return Math.max(1.3, Math.min((heightMm * 0.8) / (lines.length * 1.1), heightMm * 0.5, (widthMm - 0.8) / (longest * 0.72)));
};

// Full strip on the smallest standard sheet with room for printer margins (426 mm strip needs 18 in),
// or two pieces on letter for an ordinary office printer.
type Paper = 'arch-b' | 'letter-split';
const PAPER: Record<Paper, { label: string; wIn: number; hIn: number }> = {
  'arch-b': { label: 'Full strip · 12×18 in (Arch B)', wIn: 18, hIn: 12 },
  'letter-split': { label: 'Two pieces · Letter (standard printer)', wIn: 11, hIn: 8.5 },
};

function StripView({ strip, model, from, to, showNumbers, part }: { strip: Strip; model: Model; from: number; to: number; showNumbers: boolean; part?: string }) {
  const count = to - from + 1;
  const full = from === 1 && to === model.channels;
  const endMm = (model.stripLenMm - model.channels * model.pitchMm) / 2;
  // A full strip keeps its end margins. A split piece keeps only the outer margin, so the two pieces butt at a channel line.
  const leftMm = from === 1 ? endMm : 0;
  const rightMm = to === model.channels ? endMm : 0;
  const lenMm = leftMm + count * model.pitchMm + rightMm;
  return (
    <div className="pb-strip-row">
      <div className="pb-strip-name">{strip.panel}{part && <span> · {part}</span>}</div>
      <div className="pb-strip" style={{ width: `${lenMm}mm`, height: `${model.stripHMm}mm`, paddingLeft: `${leftMm}mm`, paddingRight: `${rightMm}mm` }}>
        {Array.from({ length: count }, (_, i) => {
          const ch = from + i;
          const c = strip.channels.get(ch);
          const lines = splitLabel(c?.label ?? '');
          return (
            <div key={ch} className={`pb-cell${c?.conflicts.length ? ' pb-conflict' : ''}`} style={{ width: `${model.pitchMm}mm` }}>
              {showNumbers && <span className="pb-num">{ch}</span>}
              <span className="pb-label" style={{ fontSize: `${fitMm(lines, model.pitchMm, model.stripHMm)}mm` }}>{lines.map((l, i) => <span key={i}>{l}</span>)}</span>
            </div>
          );
        })}
      </div>
      {!full && <div className="pb-strip-note">{from === 1 ? 'butt right end to next piece' : 'butt left end to previous piece'}</div>}
    </div>
  );
}

// The browser's print dialog writes the PDF; the page size comes from @page, and the document title
// becomes the suggested file name.
function savePdf(meta: JobMeta, paper: Paper) {
  const before = document.title;
  const job = (meta.jobName || 'Job').replace(/[^\w-]+/g, '_');
  document.title = `${job}_PatchStrips_${paper === 'arch-b' ? '12x18' : 'Letter'}`;
  window.addEventListener('afterprint', () => { document.title = before; }, { once: true });
  window.print();
}

export function PatchStripViewer({ rows, meta, onClose }: { rows: WireRecord[]; meta: JobMeta; onClose: () => void }) {
  const [modelId, setModelId] = useState<ModelId>('32MCKA-ST');
  const [paper, setPaper] = useState<Paper>('arch-b');
  const [showNumbers, setShowNumbers] = useState(false);
  const model = PANEL_MODELS[modelId];
  const strips = useMemo(() => buildStrips(rows, model), [rows, model]);
  const half = Math.ceil(model.channels / 2);

  return (
    <div className="patch-overlay">
      <style>{PATCH_CSS(paper)}</style>
      <div className="report-toolbar pb-toolbar">
        <strong>Patch Bay Strips</strong>
        <label className="pb-setting">Panel
          <select value={modelId} onChange={e => setModelId(e.target.value as ModelId)}>
            {Object.entries(PANEL_MODELS).map(([id, m]) => <option key={id} value={id}>{m.name}</option>)}
          </select>
        </label>
        <label className="pb-setting">Paper
          <select value={paper} onChange={e => setPaper(e.target.value as Paper)}>
            {Object.entries(PAPER).map(([id, p]) => <option key={id} value={id}>{p.label}</option>)}
          </select>
        </label>
        <label className="pb-setting"><input type="checkbox" checked={showNumbers} onChange={e => setShowNumbers(e.target.checked)} /> Channel #</label>
        <button className="btn btn-success" disabled={!strips.length} onClick={() => savePdf(meta, paper)}>Save PDF</button>
        <button className="btn btn-dark" onClick={onClose}>Close</button>
      </div>

      <div className="pb-scroll">
        <div className="pb-paper">
          <div className="pb-title">{meta.jobName || 'Untitled job'}{meta.jobNumber ? ` · #${meta.jobNumber}` : ''} · {model.name} · {PAPER[paper].label} · print at 100% (Actual size)</div>
          {strips.length === 0 && <p className="pb-empty">No devices starting with "PP-" in this wire list.</p>}
          {strips.map(s => paper === 'arch-b'
            ? <StripView key={s.panel} strip={s} model={model} from={1} to={model.channels} showNumbers={showNumbers} />
            : <div key={s.panel} className="pb-pair">
                <StripView strip={s} model={model} from={1} to={half} showNumbers={showNumbers} part={`1–${half}`} />
                <StripView strip={s} model={model} from={half + 1} to={model.channels} showNumbers={showNumbers} part={`${half + 1}–${model.channels}`} />
              </div>)}
        </div>

        {strips.length > 0 && (
          <div className="pb-check pb-screen-only">
            <h3>Channel check</h3>
            <p>Each label is the device at the end of the circuit, unless a wire in the circuit has a MODIFIER. Arrows show the path traced back from the panel.</p>
            {strips.map(s => (
              <div key={s.panel} className="pb-check-panel">
                <h4>{s.panel} <span>{s.channels.size} of {model.channels} channels used</span></h4>
                {s.problems.map(p => <div key={p} className="pb-warn">⚠ {p}</div>)}
                <table>
                  <thead><tr><th>CH</th><th>LABEL</th><th>PATH</th></tr></thead>
                  <tbody>
                    {[...s.channels.values()].sort((a, b) => a.channel - b.channel).map(c => (
                      <tr key={c.channel}>
                        <td>{c.channel}</td>
                        <td><strong>{c.label}</strong>{c.custom && <div className="pb-custom">MODIFIER · traced: {c.traced}</div>}{c.conflicts.length > 0 && <div className="pb-warn">⚠ also fed by {c.conflicts.join(', ')}</div>}</td>
                        <td>{s.panel} {c.channel} {c.path.map(h => <span key={h.wire + h.dev}> ← <em>{h.wire}</em> ← {h.dev}{h.port ? ` ${h.port}` : ''}</span>)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

const PATCH_CSS = (paper: Paper) => `
  .patch-overlay { position: fixed; inset: 0; z-index: 2500; display: flex; flex-direction: column; background: #525659; }
  .pb-toolbar { display: flex; align-items: center; gap: 14px; padding: 10px 24px; background: #2b2e31; color: #fff; flex: none; }
  .pb-toolbar strong { margin-right: auto; }
  .pb-setting { display: flex; align-items: center; gap: 6px; font-size: 0.8rem; color: #ccc; }
  .pb-setting select { padding: 4px 6px; border-radius: 3px; }
  .pb-scroll { flex: 1; overflow: auto; padding: 30px 16px; }
  .pb-paper {
    width: ${PAPER[paper].wIn}in; min-height: ${PAPER[paper].hIn}in;
    margin: 0 auto; padding: ${paper === 'arch-b' ? '0.5in' : '0.25in'}; box-sizing: border-box; background: #fff; color: #000;
    box-shadow: 0 4px 24px rgba(0,0,0,0.45); font-family: Arial, sans-serif;
  }
  .pb-title { font-size: 8pt; color: #666; margin-bottom: 4mm; }
  .pb-empty { color: #777; font-style: italic; }
  .pb-pair { break-inside: avoid; margin-bottom: 2mm; }
  .pb-strip-row { margin-bottom: 4mm; break-inside: avoid; }
  .pb-strip-name { font-size: 7pt; font-weight: 700; color: #333; margin-bottom: 0.8mm; }
  .pb-strip-name span { font-weight: 400; color: #777; }
  .pb-strip-note { font-size: 6pt; color: #999; margin-top: 0.5mm; }
  .pb-strip { display: flex; box-sizing: border-box; outline: 0.2mm dashed #888; outline-offset: 0; }
  .pb-cell { position: relative; flex: none; height: 100%; box-sizing: border-box; border-left: 0.15mm solid #000;
    display: flex; align-items: center; justify-content: center; overflow: hidden; }
  .pb-cell:last-child { border-right: 0.15mm solid #000; }
  .pb-conflict { background: #ffe3e3; }
  .pb-label { display: flex; flex-direction: column; align-items: center; font-weight: 700; white-space: nowrap; line-height: 1.1; }
  .pb-num { position: absolute; top: 0.3mm; left: 0.5mm; font-size: 1.6mm; color: #555; line-height: 1; }

  .pb-check { width: min(${PAPER[paper].wIn}in, 100%); margin: 24px auto 0; padding: 16px 20px; box-sizing: border-box; background: #fff; font-family: "Segoe UI", Arial, sans-serif; font-size: 12px; }
  .pb-check h3 { margin: 0 0 4px; }
  .pb-check p { margin: 0 0 10px; color: #666; }
  .pb-check h4 { margin: 14px 0 4px; } .pb-check h4 span { font-weight: 400; color: #777; font-size: 11px; }
  .pb-check table { width: 100%; border-collapse: collapse; }
  .pb-check th { text-align: left; background: #343a40; color: #fff; padding: 3px 6px; font-size: 11px; }
  .pb-check td { padding: 3px 6px; border-bottom: 1px solid #e5e5e5; vertical-align: top; }
  .pb-check em { color: #1864ab; font-style: normal; font-size: 11px; }
  .pb-warn { color: #c92a2a; font-size: 11px; }
  .pb-custom { color: #1864ab; font-size: 11px; }

  @media print {
    @page { size: ${PAPER[paper].wIn}in ${PAPER[paper].hIn}in; margin: 0; }
    #root > *:not(.patch-overlay) { display: none !important; }
    .patch-overlay, .patch-overlay * { visibility: visible !important; }
    .patch-overlay { position: static !important; display: block !important; background: none !important; }
    .pb-toolbar, .pb-screen-only { display: none !important; }
    .pb-scroll { overflow: visible !important; padding: 0 !important; }
    .pb-paper { box-shadow: none !important; margin: 0 !important; min-height: 0 !important; }
    .pb-conflict { background: none !important; }
    .pb-strip, .pb-cell { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  }
`;
