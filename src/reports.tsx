import { useMemo, useState } from "react";
import type { WireRecord, JobMeta, SkippedDuplicate } from "./app";

// Report viewer: renders a letter-size report on screen and prints it (Print -> Save as PDF).
// While open, its print rules replace the label print stage.

export type ReportKind = 'pull' | 'procurement' | 'duplicates';

const REPORTS: Record<ReportKind, { title: string; kicker: string; subtitle: string }> = {
  pull: {
    title: 'Cable Pull Report',
    kicker: 'Field',
    subtitle: 'Field-pulled cable (CBL CAT = PULL), grouped by route',
  },
  procurement: {
    title: 'Cable Procurement Report',
    kicker: 'Purchasing',
    subtitle: 'Pre-molded cable to order and bulk cable footage',
  },
  duplicates: {
    title: 'Skipped Duplicates Report',
    kicker: 'Data cleanup',
    subtitle: 'Imported rows skipped because their WIRE# was already in use',
  },
};

// --- helpers ---
const text = (v: unknown) => String(v ?? '').trim();
const upper = (v: unknown) => text(v).toUpperCase();
const dash = (v: unknown) => text(v) || '—';
const byWire = (a: WireRecord, b: WireRecord) =>
  text(a.wireNumber).localeCompare(text(b.wireNumber), undefined, { numeric: true });
const ft = (n: number) => `${Math.round(n).toLocaleString()} ft`;
const location = (a: unknown, b: unknown) => [text(a), text(b)].filter(Boolean).join(' / ');
const endpoint = (dev: unknown, port: unknown) => [text(dev), text(port)].filter(Boolean).join(' : ') || '—';

// Accepts "6FT", "6 ft", "6'", "25", "2M", "18in". Bare numbers are feet. Returns feet, or null if unreadable.
const parseLengthFt =(v: unknown): number | null => {
  const s = upper(v).replace(/\s+/g, '');
  if (!s) return null;
  const m = s.match(/^(\d+(?:\.\d+)?)(FT|FEET|FOOT|'|M|MTR|METER|METERS|METRE|METRES|IN|INCH|INCHES|")?$/);
  if (!m) return null;
  const n = parseFloat(m[1]);
  const unit = m[2] ?? 'FT';
  if (unit.startsWith('M')) return n * 3.28084;
  if (unit.startsWith('IN') || unit === '"') return n / 12;
  return n;
};

function Stat({ label, value, warn }: { label: string; value: string | number; warn?: boolean }) {
  return (
    <div className={`rpt-stat${warn ? ' warn' : ''}`}>
      <div className="rpt-stat-value">{value}</div>
      <div className="rpt-stat-label">{label}</div>
    </div>
  );
}

const Empty = ({ message }: { message: string }) => <p className="rpt-empty">{message}</p>;

// --- Cable Pull Report ---
function PullReport({ rows, slackPct }: { rows: WireRecord[]; slackPct: number }) {
  const pulls = rows.filter(r => upper(r.cableCat) === 'PULL').sort(byWire);
  if (pulls.length === 0) return <Empty message="No records have CBL CAT set to PULL." />;

  const slack = 1 + slackPct / 100;
  const lenOf = (r: WireRecord) => parseLengthFt(r.len);
  const measured = pulls.reduce((s, r) => s + (lenOf(r) ?? 0), 0);
  const missing = pulls.filter(r => lenOf(r) === null).length;

  const types = new Map<string, { runs: number; ft: number; missing: number }>();
  pulls.forEach(r => {
    const key = upper(r.wireType) || '(no cable type)';
    const t = types.get(key) ?? { runs: 0, ft: 0, missing: 0 };
    const l = lenOf(r);
    t.runs++;
    if (l === null) t.missing++; else t.ft += l;
    types.set(key, t);
  });
  const typeList = [...types.entries()].sort((a, b) => b[1].ft - a[1].ft);

  // Group by route (A location -> B location) so a crew can pull each bundle together.
  const routes = new Map<string, WireRecord[]>();
  pulls.forEach(r => {
    const from = location(r.src_loc1, r.src_loc2) || 'Unspecified';
    const to = location(r.dst_loc1, r.dst_loc2) || 'Unspecified';
    const key = `${from}  →  ${to}`;
    routes.set(key, [...(routes.get(key) ?? []), r]);
  });
  const routeList = [...routes.entries()].sort((a, b) => a[0].localeCompare(b[0], undefined, { numeric: true }));

  return (
    <>
      <div className="rpt-stats">
        <Stat label="Pulls" value={pulls.length} />
        <Stat label="Measured footage" value={ft(measured)} />
        <Stat label={`With ${slackPct}% slack`} value={ft(measured * slack)} />
        <Stat label="Routes" value={routes.size} />
        <Stat label="Missing length" value={missing} warn={missing > 0} />
      </div>

      <h2>Footage by cable type</h2>
      <table className="rpt-table">
        <thead>
          <tr><th>Cable type</th><th className="num">Runs</th><th className="num">Measured</th><th className="num">With {slackPct}% slack</th><th className="num">Missing length</th></tr>
        </thead>
        <tbody>
          {typeList.map(([type, t]) => (
            <tr key={type}>
              <td><b>{type}</b></td><td className="num">{t.runs}</td><td className="num">{ft(t.ft)}</td>
              <td className="num">{ft(t.ft * slack)}</td><td className={`num${t.missing ? ' rpt-warn' : ''}`}>{t.missing || '—'}</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr><td>Total</td><td className="num">{pulls.length}</td><td className="num">{ft(measured)}</td><td className="num">{ft(measured * slack)}</td><td className="num">{missing || '—'}</td></tr>
        </tfoot>
      </table>

      <h2>Pull schedule by route</h2>
      {routeList.map(([route, list]) => {
        const routeFt = list.reduce((s, r) => s + (lenOf(r) ?? 0), 0);
        return (
          <section className="rpt-group" key={route}>
            <div className="rpt-group-head">
              <span>{route}</span>
              <span>{list.length} pull{list.length === 1 ? '' : 's'} · {ft(routeFt)}</span>
            </div>
            <table className="rpt-table">
              <thead>
                <tr>
                  <th className="rpt-check">Pulled</th><th className="rpt-check">Labeled</th>
                  <th>Wire #</th><th>Sig</th><th>Cable type</th><th className="num">Len</th>
                  <th>From (device : port)</th><th>To (device : port)</th><th>Notes</th>
                </tr>
              </thead>
              <tbody>
                {list.map((r, i) => (
                  <tr key={i}>
                    <td className="rpt-check">☐</td><td className="rpt-check">☐</td>
                    <td><b>{dash(r.wireNumber)}</b></td><td>{dash(r.signalType)}</td><td>{dash(r.wireType)}</td>
                    <td className={`num${lenOf(r) === null ? ' rpt-warn' : ''}`}>{dash(r.len)}</td>
                    <td>{endpoint(r.src_dev, r.src_port)}</td><td>{endpoint(r.dst_dev, r.dst_port)}</td>
                    <td className="rpt-notes">{text(r.remarks)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        );
      })}

      <div className="rpt-signoff">
        <div><span>Pulled by</span></div><div><span>Date</span></div>
        <div><span>Verified by</span></div><div><span>Date</span></div>
      </div>
    </>
  );
}

// --- Cable Procurement Report ---
function ProcurementReport({ rows, sparePct, slackPct, spoolFt }: { rows: WireRecord[]; sparePct: number; slackPct: number; spoolFt: number }) {
  const prem = rows.filter(r => upper(r.cableCat) === 'PREM');
  const pull = rows.filter(r => upper(r.cableCat) === 'PULL');
  const slack = 1 + slackPct / 100;
  const spares = (q: number) => Math.ceil((q * sparePct) / 100);

  // Pre-molded: one line item per cable type + length.
  const items = new Map<string, { type: string; len: string; lenFt: number | null; wires: string[] }>();
  prem.forEach(r => {
    const type = upper(r.wireType) || '(no cable type)';
    const len = upper(r.len).replace(/\s+/g, '') || '—';
    const key = `${type}|${len}`;
    const item = items.get(key) ?? { type, len, lenFt: parseLengthFt(r.len), wires: [] };
    item.wires.push(text(r.wireNumber) || '?');
    items.set(key, item);
  });
  const itemList = [...items.values()].sort((a, b) =>
    a.type.localeCompare(b.type) || (a.lenFt ?? 1e9) - (b.lenFt ?? 1e9));
  const premQty = prem.length;
  const premOrder = itemList.reduce((s, it) => s + it.wires.length + spares(it.wires.length), 0);

  // Bulk: footage per cable type.
  const bulk = new Map<string, { runs: number; ft: number; longest: number; missing: number }>();
  pull.forEach(r => {
    const type = upper(r.wireType) || '(no cable type)';
    const b = bulk.get(type) ?? { runs: 0, ft: 0, longest: 0, missing: 0 };
    const l = parseLengthFt(r.len);
    b.runs++;
    if (l === null) b.missing++; else { b.ft += l; b.longest = Math.max(b.longest, l); }
    bulk.set(type, b);
  });
  const bulkList = [...bulk.entries()].sort((a, b) => b[1].ft - a[1].ft);
  const spoolsFor = (feet: number) => (spoolFt > 0 ? Math.ceil((feet * slack) / spoolFt) : 0);
  const bulkFt = bulkList.reduce((s, [, b]) => s + b.ft, 0);
  const bulkSpools = bulkList.reduce((s, [, b]) => s + spoolsFor(b.ft), 0);

  // Anything that can't be ordered accurately.
  const issues = rows
    .map(r => {
      const list: string[] = [];
      const cat = upper(r.cableCat);
      if (cat !== 'PREM' && cat !== 'PULL') list.push('No CBL CAT');
      if (!text(r.wireType)) list.push('No cable type');
      if (parseLengthFt(r.len) === null) list.push(text(r.len) ? `Unreadable length "${text(r.len)}"` : 'No length');
      return { r, list };
    })
    .filter(x => x.list.length > 0)
    .sort((a, b) => byWire(a.r, b.r));

  if (rows.length === 0) return <Empty message="This project has no records." />;

  return (
    <>
      <div className="rpt-stats">
        <Stat label="Pre-molded cables needed" value={premQty} />
        <Stat label={`To order (+${sparePct}% spares)`} value={premOrder} />
        <Stat label={`Bulk footage (+${slackPct}% slack)`} value={ft(bulkFt * slack)} />
        <Stat label={`${spoolFt.toLocaleString()} ft spools`} value={bulkSpools} />
        <Stat label="Need attention" value={issues.length} warn={issues.length > 0} />
      </div>

      <h2>1. Pre-molded cables (PREM)</h2>
      <p className="rpt-note">One line per cable type and length. Order quantity adds {sparePct}% spares, rounded up per line.</p>
      {itemList.length === 0 ? <Empty message="No records have CBL CAT set to PREM." /> : (
        <table className="rpt-table">
          <thead>
            <tr><th className="rpt-check">Ordered</th><th>Cable type</th><th>Length</th><th className="num">Needed</th><th className="num">Spares</th><th className="num">Order qty</th><th>Wire #s</th></tr>
          </thead>
          <tbody>
            {itemList.map(it => (
              <tr key={`${it.type}|${it.len}`}>
                <td className="rpt-check">☐</td>
                <td><b>{it.type}</b></td>
                <td className={it.lenFt === null ? 'rpt-warn' : undefined}>{it.len}</td>
                <td className="num">{it.wires.length}</td>
                <td className="num">{spares(it.wires.length) || '—'}</td>
                <td className="num"><b>{it.wires.length + spares(it.wires.length)}</b></td>
                <td className="rpt-wires">{[...it.wires].sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).join(', ')}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr><td></td><td>Total</td><td>{itemList.length} line items</td><td className="num">{premQty}</td><td className="num">{premOrder - premQty || '—'}</td><td className="num">{premOrder}</td><td></td></tr>
          </tfoot>
        </table>
      )}

      <h2>2. Bulk cable (PULL)</h2>
      <p className="rpt-note">Required footage = measured × {slack.toFixed(2)} ({slackPct}% slack). Spools assume {spoolFt.toLocaleString()} ft each; check that the longest run fits on one spool.</p>
      {bulkList.length === 0 ? <Empty message="No records have CBL CAT set to PULL." /> : (
        <table className="rpt-table">
          <thead>
            <tr><th className="rpt-check">Ordered</th><th>Cable type</th><th className="num">Runs</th><th className="num">Measured</th><th className="num">Required</th><th className="num">Longest run</th><th className="num">Spools</th><th className="num">Missing length</th></tr>
          </thead>
          <tbody>
            {bulkList.map(([type, b]) => (
              <tr key={type}>
                <td className="rpt-check">☐</td>
                <td><b>{type}</b></td>
                <td className="num">{b.runs}</td>
                <td className="num">{ft(b.ft)}</td>
                <td className="num"><b>{ft(b.ft * slack)}</b></td>
                <td className={`num${b.longest > spoolFt ? ' rpt-warn' : ''}`}>{b.longest ? ft(b.longest) : '—'}</td>
                <td className="num"><b>{spoolsFor(b.ft)}</b></td>
                <td className={`num${b.missing ? ' rpt-warn' : ''}`}>{b.missing || '—'}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr><td></td><td>Total</td><td className="num">{pull.length}</td><td className="num">{ft(bulkFt)}</td><td className="num">{ft(bulkFt * slack)}</td><td></td><td className="num">{bulkSpools}</td><td></td></tr>
          </tfoot>
        </table>
      )}

      <h2>3. Needs attention before ordering</h2>
      <p className="rpt-note">These records are missing information, so the totals above leave them out or count them without a length.</p>
      {issues.length === 0 ? <Empty message="Nothing to fix. Every record has a CBL CAT, a cable type and a readable length." /> : (
        <table className="rpt-table">
          <thead>
            <tr><th>Wire #</th><th>Issue</th><th>CBL CAT</th><th>Cable type</th><th>Len</th><th>From → To</th></tr>
          </thead>
          <tbody>
            {issues.map(({ r, list }, i) => (
              <tr key={i}>
                <td><b>{dash(r.wireNumber)}</b></td>
                <td className="rpt-warn">{list.join('; ')}</td>
                <td>{dash(r.cableCat)}</td><td>{dash(r.wireType)}</td><td>{dash(r.len)}</td>
                <td>{text(r.src_dev) || '?'} → {text(r.dst_dev) || '?'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}

// --- Skipped Duplicates Report ---
function DuplicatesReport({ skipped, onRemove }: { skipped: SkippedDuplicate[]; onRemove: (id: string) => void }) {
  if (skipped.length === 0) {
    return <Empty message='No skipped duplicates. During an import, choose "Skip and add to duplicates report" on a duplicate WIRE# to list it here.' />;
  }

  const list = [...skipped].sort((a, b) =>
    text(a.imported.wireNumber).localeCompare(text(b.imported.wireNumber), undefined, { numeric: true })
    || a.fileName.localeCompare(b.fileName) || a.sheetRow - b.sheetRow);
  const wires = new Set(skipped.map(s => upper(s.imported.wireNumber))).size;
  const files = new Set(skipped.map(s => s.fileName)).size;

  return (
    <>
      <div className="rpt-stats" style={{ gridTemplateColumns: 'repeat(3, 1fr)' }}>
        <Stat label="Skipped rows" value={skipped.length} warn />
        <Stat label="Wire #s affected" value={wires} />
        <Stat label="Source files" value={files} />
      </div>

      <h2>Rows to correct</h2>
      <p className="rpt-note">
        None of these rows were imported, because each one's WIRE# was already in use. Give each row a unique wire number
        in the source spreadsheet (the file and sheet row are listed) and import it again. Then tick it off here or remove it from the list.
      </p>
      <table className="rpt-table">
        <thead>
          <tr>
            <th className="rpt-check">Fixed</th><th>Wire #</th><th>Found in</th><th>Skipped row</th>
            <th>Conflicts with</th><th>Differences (existing → skipped)</th><th className="rpt-screen-only"></th>
          </tr>
        </thead>
        <tbody>
          {list.map(s => (
            <tr key={s.id}>
              <td className="rpt-check">☐</td>
              <td><b>{dash(s.imported.wireNumber)}</b></td>
              <td>
                <div><b>{s.fileName}</b></div>
                <div>Sheet row {s.sheetRow}</div>
                <div className="rpt-wires">Imported {new Date(s.loggedAt).toLocaleDateString()}</div>
              </td>
              <td>{endpoint(s.imported.src_dev, s.imported.src_port)} → {endpoint(s.imported.dst_dev, s.imported.dst_port)}</td>
              <td>
                <div>{endpoint(s.existing.src_dev, s.existing.src_port)} → {endpoint(s.existing.dst_dev, s.existing.dst_port)}</div>
                <div className="rpt-wires">{s.existingWhere}</div>
              </td>
              <td className="rpt-diff">
                {s.differences.length === 0 ? '—' : s.differences.map(d => (
                  <div key={d.field}><b>{d.field}:</b> {d.existing || '—'} → <span className="rpt-warn">{d.imported || '—'}</span></div>
                ))}
              </td>
              <td className="rpt-screen-only">
                <button className="rpt-remove" onClick={() => onRemove(s.id)} title="Remove from list (corrected)">Remove</button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}

// --- Viewer ---
type ViewerProps = {
  kind: ReportKind;
  rows: WireRecord[];
  meta: JobMeta;
  onClose: () => void;
  skipped: SkippedDuplicate[];
  onRemoveSkipped: (id: string) => void;
  onClearSkipped: () => void;
};

export function ReportViewer({ kind, rows, meta, onClose, skipped, onRemoveSkipped, onClearSkipped }: ViewerProps) {
  const [sparePct, setSparePct] = useState(10);
  const [slackPct, setSlackPct] = useState(15);
  const [spoolFt, setSpoolFt] = useState(1000);
  const generated = useMemo(() => new Date(), []);
  const info = REPORTS[kind];

  const numberInput = (label: string, value: number, set: (n: number) => void, step = 1) => (
    <label className="report-setting">
      {label}
      <input type="number" min={0} step={step} value={value} onChange={e => { const n = parseFloat(e.target.value); if (!Number.isNaN(n) && n >= 0) set(n); }} />
    </label>
  );

  return (
    <div className="report-overlay">
      <style>{REPORT_CSS}</style>
      <div className="report-toolbar">
        <strong>{info.title}</strong>
        <div className="report-settings">
          {kind !== 'duplicates' && numberInput('Slack %', slackPct, setSlackPct)}
          {kind === 'procurement' && numberInput('Spares %', sparePct, setSparePct)}
          {kind === 'procurement' && numberInput('Spool ft', spoolFt, setSpoolFt, 100)}
        </div>
        {kind === 'duplicates' && skipped.length > 0 && (
          <button
            className="btn btn-danger"
            onClick={() => { if (window.confirm(`Remove all ${skipped.length} skipped rows from this list?`)) onClearSkipped(); }}
          >
            Clear list
          </button>
        )}
        <button className="btn btn-success" onClick={() => window.print()}>Print / Save as PDF</button>
        <button className="btn btn-dark" onClick={onClose}>Close</button>
      </div>

      <div className="report-scroll">
        <div className={`report-paper report-${kind}`}>
          <header className="rpt-header">
            <div>
              <div className="rpt-kicker">CONNEKS · {info.kicker}</div>
              <h1>{info.title}</h1>
              <p>{info.subtitle}</p>
            </div>
            <dl className="rpt-meta">
              <dt>Job</dt><dd>{dash(meta.jobName)}</dd>
              <dt>Job #</dt><dd>{dash(meta.jobNumber)}</dd>
              <dt>PM</dt><dd>{dash(meta.pm)}</dd>
              <dt>PE</dt><dd>{dash(meta.pe)}</dd>
              <dt>Date</dt><dd>{generated.toLocaleDateString()}</dd>
            </dl>
          </header>

          {kind === 'pull' && <PullReport rows={rows} slackPct={slackPct} />}
          {kind === 'procurement' && <ProcurementReport rows={rows} sparePct={sparePct} slackPct={slackPct} spoolFt={spoolFt} />}
          {kind === 'duplicates' && <DuplicatesReport skipped={skipped} onRemove={onRemoveSkipped} />}

          <footer className="rpt-footer">
            Generated {generated.toLocaleString()} from {kind === 'duplicates' ? `${skipped.length} skipped rows` : `${rows.length} records`} · CONNEKS Utility
          </footer>
        </div>
      </div>
    </div>
  );
}

const REPORT_CSS = `
  .report-overlay { position: fixed; inset: 0; z-index: 2500; display: flex; flex-direction: column; background: #525659; }
  .report-toolbar { display: flex; align-items: center; gap: 12px; padding: 10px 24px; background: #2b2e31; color: #fff; flex: none; }
  .report-toolbar strong { margin-right: auto; font-size: 1rem; }
  .report-settings { display: flex; gap: 12px; }
  .report-setting { display: flex; align-items: center; gap: 6px; font-size: 0.8rem; color: #ccc; }
  .report-setting input { width: 64px; padding: 4px 6px; border-radius: 3px; border: 1px solid #666; background: #fff; color: #222; }
  .report-scroll { flex: 1; overflow-y: auto; padding: 30px 16px; }

  .report-paper {
    --accent: #1864ab; --accent-soft: #e7f0fa;
    width: 8.5in; min-height: 11in; margin: 0 auto; padding: 0.5in; box-sizing: border-box;
    background: #fff; color: #1d1f21; box-shadow: 0 4px 24px rgba(0,0,0,0.45);
    font-family: "Segoe UI", Arial, sans-serif; font-size: 8.5pt; line-height: 1.35;
    -webkit-print-color-adjust: exact; print-color-adjust: exact;
  }
  .report-paper.report-pull { --accent: #d9480f; --accent-soft: #fff0e6; }
  .report-paper.report-duplicates { --accent: #c92a2a; --accent-soft: #fdecea; }
  .rpt-diff { font-size: 7.5pt; }
  .rpt-remove { font-size: 7pt; padding: 2px 8px; border: 1px solid #ccc; border-radius: 3px; background: #fff; cursor: pointer; }

  .rpt-header { display: flex; justify-content: space-between; gap: 24px; padding-bottom: 12px; margin-bottom: 14px; border-bottom: 3px solid var(--accent); }
  .rpt-kicker { font-size: 7.5pt; font-weight: 700; letter-spacing: 2px; text-transform: uppercase; color: var(--accent); }
  .rpt-header h1 { margin: 2px 0 2px; font-size: 20pt; line-height: 1.1; }
  .rpt-header p { margin: 0; color: #666; }
  .rpt-meta { display: grid; grid-template-columns: auto auto; gap: 1px 12px; margin: 0; font-size: 8pt; align-content: start; }
  .rpt-meta dt { color: #888; text-transform: uppercase; font-size: 7pt; letter-spacing: 0.5px; align-self: center; }
  .rpt-meta dd { margin: 0; font-weight: 600; }

  .rpt-stats { display: grid; grid-template-columns: repeat(5, 1fr); gap: 8px; margin-bottom: 16px; }
  .rpt-stat { background: var(--accent-soft); border-radius: 4px; padding: 8px 10px; border-left: 3px solid var(--accent); }
  .rpt-stat.warn { background: #fdecea; border-left-color: #c92a2a; }
  .rpt-stat-value { font-size: 14pt; font-weight: 700; }
  .rpt-stat-label { font-size: 7pt; color: #555; text-transform: uppercase; letter-spacing: 0.4px; }

  .report-paper h2 { font-size: 11pt; margin: 18px 0 6px; color: var(--accent); break-after: avoid; }
  .rpt-note { margin: -2px 0 6px; color: #666; font-size: 7.5pt; }
  .rpt-empty { color: #777; font-style: italic; margin: 4px 0 10px; }

  .rpt-table { width: 100%; border-collapse: collapse; margin-bottom: 8px; }
  .rpt-table th { background: var(--accent); color: #fff; font-weight: 600; text-align: left; padding: 4px 6px; font-size: 7.5pt; text-transform: uppercase; letter-spacing: 0.3px; }
  .rpt-table td { padding: 3px 6px; border-bottom: 1px solid #e3e3e3; vertical-align: top; }
  .rpt-table tbody tr:nth-child(even) td { background: #fafafa; }
  .rpt-table tfoot td { font-weight: 700; border-top: 2px solid var(--accent); border-bottom: none; background: var(--accent-soft); }
  .rpt-table tr { break-inside: avoid; }
  .rpt-table .num { text-align: right; white-space: nowrap; }
  .rpt-check { width: 0.45in; text-align: center !important; font-size: 10pt; }
  .rpt-table th.rpt-check { font-size: 6.5pt; }
  .rpt-wires { font-size: 7pt; color: #555; }
  .rpt-notes { font-size: 7.5pt; color: #555; }
  .rpt-warn { color: #c92a2a; font-weight: 600; }

  .rpt-group { margin-bottom: 10px; }
  .rpt-group-head { display: flex; justify-content: space-between; padding: 5px 8px; background: var(--accent-soft); border-left: 4px solid var(--accent); font-weight: 700; font-size: 9pt; break-after: avoid; }
  .rpt-group-head span:last-child { font-weight: 600; color: #555; font-size: 8pt; }

  .rpt-signoff { display: grid; grid-template-columns: 2fr 1fr 2fr 1fr; gap: 20px; margin-top: 28px; break-inside: avoid; }
  .rpt-signoff div { border-top: 1px solid #333; padding-top: 3px; }
  .rpt-signoff span { font-size: 7pt; color: #666; text-transform: uppercase; letter-spacing: 0.5px; }

  .rpt-footer { margin-top: 20px; padding-top: 6px; border-top: 1px solid #ddd; font-size: 7pt; color: #999; }

  @media print {
    @page { size: letter portrait; margin: 0.5in; }
    #root > *:not(.report-overlay) { display: none !important; }
    .report-overlay, .report-overlay * { visibility: visible !important; }
    .report-overlay { position: static !important; display: block !important; background: none !important; }
    .report-toolbar, .rpt-screen-only { display: none !important; }
    .report-scroll { overflow: visible !important; padding: 0 !important; }
    .report-paper { width: auto !important; min-height: 0 !important; margin: 0 !important; padding: 0 !important; box-shadow: none !important; }
  }
`;
