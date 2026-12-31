import { useState, useMemo, useRef, useEffect, useCallback } from "react";
import { AgGridReact } from 'ag-grid-react';
import * as XLSX from "xlsx";
import { ReportViewer, type ReportKind } from "./reports";
import { PatchStripViewer } from "./patchbay";

// --- AG GRID MODULES ---
import { ModuleRegistry, AllCommunityModule } from 'ag-grid-community'; 
import type { ColDef, ColGroupDef, IRowNode, CellValueChangedEvent, ICellRendererParams } from 'ag-grid-community';
import "ag-grid-community/styles/ag-grid.css"; 
import "ag-grid-community/styles/ag-theme-balham.css"; 

ModuleRegistry.registerModules([ AllCommunityModule ]);

const SIGNAL_TYPES = ['VID', 'AUD', 'CTRL', 'DATA', 'POWER', 'RF', 'FIBER', 'OTHER'];

// CBL CAT (cable category): PREM = pre-molded, PULL = pulled/field-terminated, or blank.
const CABLE_CATS = ['', 'PREM', 'PULL'];
// Map any spreadsheet/typed spelling onto the allowed values; anything unrecognized becomes blank.
const normalizeCableCat = (value: unknown): string => {
  const s = String(value ?? '').toUpperCase().replace(/[^A-Z]/g, '');
  if (['PREM', 'PM', 'PREMOLD', 'PREMOLDED', 'PT', 'PRETERMINATED'].includes(s)) return 'PREM';
  if (['PULL', 'PULLED'].includes(s)) return 'PULL';
  return '';
};

// --- SELF-LAMINATING SHEET STOCK (HellermannTyton TAG10L-105 / Panduit S200X225YAJ) ---
// 8.5x11 portrait, 4 columns x 4 rows. Each label is 2.00" wide x 2.25" tall:
// the top 0.75" is the white print area, the remaining 1.50" is the clear tail that wraps over it.
const SHEET = { cols: 4, rows: 4, labelW: 2.0, labelH: 2.25, printH: 0.75 };
const SHEET_PER_PAGE = SHEET.cols * SHEET.rows;
const SHEET_PAD = { x: 0.06, y: 0.03 }; // inches of padding inside the print area
const MAP_SCALE = 32; // px per inch for the sidebar sheet map (8.5x11 -> 272x352px)

// --- THERMAL ROLL STOCK (2-across, 1000/roll) ---
// 4.20" liner, 0.10" side margins, two 2.00" x 2.25" labels per row on a 2.50" pitch,
// oval registration slots in the 0.25" gap under each row (first slot 1.256" from the liner edge).
const ROLL = { width: 4.2, side: 0.1, pitch: 2.5, slotW: 0.38, slotH: 0.13, slotX: [1.256, 2.566] };
// Thermal print output is one tall strip page per chunk. PDF pages max out at 200", so cap each
// strip at 76 rows (190") and always break on a row boundary to stay in step with the roll.
const THERMAL_MAX_ROWS = 76;

type SheetCal = { top: number; left: number; colPitch: number; rowPitch: number };
// Best-estimate geometry (no published template): columns butt together (4 x 2.00" = 8.00", 0.25" sides),
// rows on a 2.50" pitch like the roll stock, centered vertically -> 0.625" top margin.
const DEFAULT_SHEET_CAL: SheetCal = { top: 0.625, left: 0.25, colPitch: 2.0, rowPitch: 2.5 };
const SHEET_CAL_KEY = 'conneks.sheetCal';

const loadSheetCal = (): SheetCal => {
  try {
    const saved = localStorage.getItem(SHEET_CAL_KEY);
    if (saved) return { ...DEFAULT_SHEET_CAL, ...JSON.parse(saved) };
  } catch { /* storage unavailable */ }
  return DEFAULT_SHEET_CAL;
};

// Size monospace text so the longest line fits the label width and all lines fit the height.
const fitFontPx = (lines: string[], widthIn: number, heightIn: number) => {
  const maxLen = Math.max(1, ...lines.map(l => l.length));
  const byWidth = (widthIn * 96) / (maxLen * 0.56);
  const byHeight = (heightIn * 96) / (Math.max(1, lines.length) * 1.1);
  return `${Math.max(5, Math.min(byWidth, byHeight, 16)).toFixed(1)}px`;
};

const incrementString = (str: string) => {
  return str.replace(/(\d+)(?!.*\d)/, (match) => {
    const nextVal = parseInt(match, 10) + 1;
    return nextVal.toString().padStart(match.length, '0');
  });
};

export type WireRecord = {
  signalType?: string; src_dwg?: string; src_loc1?: string; src_loc2?: string; src_dev?: string; src_conn?: string; src_port?: string;
  dst_dwg?: string; dst_loc1?: string; dst_loc2?: string; dst_dev?: string; dst_conn?: string; dst_port?: string;
  printMark?: boolean; // checked in the PRT column: when any row is marked, only marked rows print
  cableCat?: string; // CBL CAT: 'PREM' | 'PULL' | ''
  color?: string;    // legacy field from older saved projects; no longer shown
  remarks?: string; wireType?: string; len?: string; wireNumber?: string;
  tag1?: string; tag2?: string; tag3?: string; // free-form, searchable (e.g. bundle, conduit, phase)
  modifier?: string; // custom endpoint name; overrides the traced device name on patch bay strips
};

// --- IMPORT DUPLICATE DETECTION ---
// Every field that defines a record (legacy `color` excluded), with display labels.
const RECORD_FIELDS: [keyof WireRecord, string][] = [
  ['wireNumber', 'WIRE#'], ['signalType', 'SIG'],
  ['src_dwg', 'A PAGE#'], ['src_loc1', 'A LOC 1'], ['src_loc2', 'A LOC 2'], ['src_dev', 'A DEVICE'], ['src_conn', 'A CONN'], ['src_port', 'A PORT'],
  ['dst_dwg', 'B PAGE#'], ['dst_loc1', 'B LOC 1'], ['dst_loc2', 'B LOC 2'], ['dst_dev', 'B DEVICE'], ['dst_conn', 'B CONN'], ['dst_port', 'B PORT'],
  ['len', 'LEN'], ['wireType', 'CBL TYPE'], ['cableCat', 'CBL CAT'], ['remarks', 'RMRKS'],
  ['tag1', 'TAG 1'], ['tag2', 'TAG 2'], ['tag3', 'TAG 3'], ['modifier', 'MODIFIER'],
];

// Spreadsheet cells can arrive as numbers or with stray spaces; compare trimmed, case-insensitive text.
const norm = (v: unknown) => String(v ?? '').trim().toUpperCase();

const isIdenticalRecord = (a: WireRecord, b: WireRecord) => RECORD_FIELDS.every(([k]) => norm(a[k]) === norm(b[k]));

// Path = A device/port <-> B device/port, direction-independent. Null when either device is blank.
const pathKey = (r: WireRecord) => {
  if (!norm(r.src_dev) || !norm(r.dst_dev)) return null;
  return [`${norm(r.src_dev)}|${norm(r.src_port)}`, `${norm(r.dst_dev)}|${norm(r.dst_port)}`].sort().join(' <> ');
};

// exact = every value identical; wire = same WIRE#, other data differs; path = same path, different WIRE#.
type DupKind = 'exact' | 'wire' | 'path';
type ImportConflict = {
  kind: DupKind;
  importedIdx: number;
  matchIn: 'project' | 'file';
  matchIdx: number;
  match: WireRecord;
  diffFields: (keyof WireRecord)[];
};
// 'log' = skip the imported row and record it in the Skipped Duplicates report.
type ImportAction = 'skip' | 'replace' | 'both' | 'log';
type ImportChoice = { action: ImportAction; rename: string };
type PendingImport = { fileName: string; rows: WireRecord[]; sheetRows: number[]; conflicts: ImportConflict[] };

// A duplicate-WIRE# row that was skipped on import and kept for follow-up. Saved with the project.
export type SkippedDuplicate = {
  id: string;
  loggedAt: string;          // ISO timestamp of the import
  fileName: string;
  sheetRow: number;          // where the skipped row is in the source spreadsheet
  imported: WireRecord;      // the row that was skipped
  existing: WireRecord;      // the record that already had this WIRE#
  existingWhere: string;     // "Project" or "<file>, sheet row N"
  differences: { field: string; existing: string; imported: string }[];
};

const findImportConflicts = (imported: WireRecord[], existing: WireRecord[]): ImportConflict[] => {
  const conflicts: ImportConflict[] = [];
  imported.forEach((rec, i) => {
    const candidates = [
      ...existing.map((r, idx) => ({ r, idx, where: 'project' as const })),
      ...imported.slice(0, i).map((r, idx) => ({ r, idx, where: 'file' as const })),
    ];
    const wire = norm(rec.wireNumber);
    const path = pathKey(rec);
    let kind: DupKind | null = null;
    let hit = candidates.find(c => isIdenticalRecord(c.r, rec));
    if (hit) kind = 'exact';
    if (!hit && wire) { hit = candidates.find(c => norm(c.r.wireNumber) === wire); if (hit) kind = 'wire'; }
    if (!hit && path) { hit = candidates.find(c => pathKey(c.r) === path); if (hit) kind = 'path'; }
    if (hit && kind) {
      conflicts.push({
        kind, importedIdx: i, matchIn: hit.where, matchIdx: hit.idx, match: hit.r,
        diffFields: RECORD_FIELDS.filter(([k]) => norm(hit!.r[k]) !== norm(rec[k])).map(([k]) => k),
      });
    }
  });
  return conflicts;
};

// Next free wire number after `base` (W001 -> W002 ...), registering it in `taken`.
const suggestWireNumber = (base: string, taken: Set<string>) => {
  let candidate = /\d/.test(base) ? base : `${base || 'W'}-0`;
  do { candidate = incrementString(candidate); } while (taken.has(norm(candidate)));
  taken.add(norm(candidate));
  return candidate;
};

const describeRecord = (r: WireRecord) =>
  `${r.wireNumber || '(no WIRE#)'}  ${r.src_dev || '?'} ${r.src_port ?? ''} → ${r.dst_dev || '?'} ${r.dst_port ?? ''}`;

export type JobMeta = {
  jobName: string;
  jobNumber: string;
  pm: string;
  pe: string;
};

// --- PROJECT PERSISTENCE ---
// Projects autosave to localStorage under `conneks.data.<job name>`, and optionally to a .json file.
// The last open project is remembered so a reload (or dev-server restart) reopens it.
type SavedProject = { meta: JobMeta; rows: WireRecord[]; skipped: SkippedDuplicate[]; savedAt?: string };

const EMPTY_META: JobMeta = { jobName: "", jobNumber: "", pm: "", pe: "" };

// Job numbers are required and look like 200I-25-84663: 4 letters/digits, 2 digits, 5 digits.
const JOB_NUMBER_RE = /^[A-Z0-9]{4}-\d{2}-\d{5}$/;
const JOB_NUMBER_HINT = 'Format: XXXX-YY-ZZZZZ, e.g. 200I-25-84663';
// Formats as the user types: uppercases, drops stray characters, and inserts the hyphens.
const formatJobNumber = (input: string) => {
  const raw = input.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 11);
  return [raw.slice(0, 4), raw.slice(4, 6), raw.slice(6)].filter(Boolean).join('-');
};
const isValidJobNumber = (v: string) => JOB_NUMBER_RE.test(v.trim());
const PROJECT_PREFIX = 'conneks.data.';
const LAST_JOB_KEY = 'conneks.lastJob';

// Accepts the current format ({ meta, rows, skipped, savedAt }) and the oldest one (a bare rows array).
const parseProject = (data: unknown, fallbackName: string): SavedProject | null => {
  if (Array.isArray(data)) return { meta: { ...EMPTY_META, jobName: fallbackName }, rows: data, skipped: [] };
  if (!data || typeof data !== 'object') return null;
  const d = data as Partial<SavedProject>;
  if (!Array.isArray(d.rows)) return null;
  return {
    meta: { ...EMPTY_META, jobName: fallbackName, ...d.meta },
    rows: d.rows,
    skipped: Array.isArray(d.skipped) ? d.skipped : [],
    savedAt: d.savedAt,
  };
};

const readSavedJob = (name: string): SavedProject | null => {
  try {
    const saved = localStorage.getItem(PROJECT_PREFIX + name);
    return saved ? parseProject(JSON.parse(saved), name) : null;
  } catch { return null; }
};

const listSavedJobs = () => {
  const jobs: { name: string; jobNumber: string; records: number; savedAt?: string }[] = [];
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key?.startsWith(PROJECT_PREFIX)) continue;
      const name = key.slice(PROJECT_PREFIX.length);
      const project = readSavedJob(name);
      if (project) jobs.push({ name, jobNumber: project.meta.jobNumber, records: project.rows.length, savedAt: project.savedAt });
    }
  } catch { /* storage unavailable */ }
  // Most recently saved first; projects saved before timestamps existed go last, by name.
  return jobs.sort((a, b) => (b.savedAt ?? '').localeCompare(a.savedAt ?? '') || a.name.localeCompare(b.name));
};

type ProjectFileHandle = {
  createWritable: () => Promise<{
    write: (data: string) => Promise<void>;
    close: () => Promise<void>;
  }>;
  getFile?: () => Promise<File>;
  requestPermission?: (descriptor: { mode: 'read' | 'readwrite' }) => Promise<PermissionState>;
};

type FilePickerType = { description: string; accept: Record<string, string[]> };
const PROJECT_FILE_TYPES: FilePickerType[] = [{ description: "CONNEKS project", accept: { "application/json": [".json"] } }];

type SavePickerWindow = Window & {
  showSaveFilePicker?: (options: { suggestedName: string; types: FilePickerType[] }) => Promise<ProjectFileHandle>;
  showOpenFilePicker?: (options: { types: FilePickerType[]; multiple?: boolean }) => Promise<ProjectFileHandle[]>;
};

const readProjectFile = async (handle: ProjectFileHandle, fallbackName: string) => {
  if (!handle.getFile) return null;
  try {
    const file = await handle.getFile();
    const content = await file.text();
    return content.trim() ? parseProject(JSON.parse(content), fallbackName) : null;
  } catch { return null; }
};

export default function App() {
  const fileRef = useRef<HTMLInputElement>(null);
  const gridRef = useRef<AgGridReact<WireRecord>>(null);
  const projectFileRef = useRef<ProjectFileHandle | null>(null);
  const projectInputRef = useRef<HTMLInputElement>(null);
  const saveQueueRef = useRef<Promise<void>>(Promise.resolve());
  const saveFailureNotifiedRef = useRef(false);
  
  // --- JOB STATE ---
  // Reopen the last project on startup so reloads land back in it.
  const [bootProject] = useState<SavedProject | null>(() => {
    try {
      const last = localStorage.getItem(LAST_JOB_KEY);
      return last ? readSavedJob(last) : null;
    } catch { return null; }
  });
  const [isJobLoaded, setIsJobLoaded] = useState(bootProject !== null);
  const [jobMeta, setJobMeta] = useState<JobMeta>(bootProject?.meta ?? EMPTY_META);

  // --- APP STATE ---
  const [rowData, setRowData] = useState<WireRecord[]>(bootProject?.rows ?? []);
  
  // Undo/Redo Stacks
  const [history, setHistory] = useState<WireRecord[][]>([]);
  const [future, setFuture] = useState<WireRecord[][]>([]);

  const [selectedCable, setSelectedCable] = useState<WireRecord | null>(null);
  const [searchText, setSearchText] = useState("");
  const [view, setView] = useState<'home' | 'labels' | 'runlist'>('home');
  const [isPreviewOpen, setIsPreviewOpen] = useState(false);
  const [activeReport, setActiveReport] = useState<ReportKind | null>(null);
  const [showPatchStrips, setShowPatchStrips] = useState(false);

  // Import review (shown when an import contains duplicates)
  const [pendingImport, setPendingImport] = useState<PendingImport | null>(null);
  const [importChoices, setImportChoices] = useState<Record<number, ImportChoice>>({});
  const [skippedDups, setSkippedDups] = useState<SkippedDuplicate[]>(bootProject?.skipped ?? []);

  // Print Settings
  const [labelStock, setLabelStock] = useState<'sheet' | 'thermal'>('sheet');
  const [qtyPerRecord, setQtyPerRecord] = useState(1);
  const [printLoc1, setPrintLoc1] = useState(true);
  const [printLoc2, setPrintLoc2] = useState(true);
  const [printPort, setPrintPort] = useState(true);
  const [startPos, setStartPos] = useState(1);
  const [sheetCal, setSheetCal] = useState<SheetCal>(loadSheetCal);

  useEffect(() => {
    try { localStorage.setItem(SHEET_CAL_KEY, JSON.stringify(sheetCal)); } catch { /* storage unavailable */ }
  }, [sheetCal]);

  const updateSheetCal = (key: keyof SheetCal, value: string) => {
    const n = parseFloat(value);
    if (!Number.isNaN(n)) setSheetCal(prev => ({ ...prev, [key]: n }));
  };

  // Column Visibility
  const [showSignal, setShowSignal] = useState(true);
  const [showDwg, setShowDwg] = useState(true);
  const [showLoc1, setShowLoc1] = useState(true);
  const [showLoc2, setShowLoc2] = useState(true);
  const [showConn, setShowConn] = useState(true);
  const [showPort, setShowPort] = useState(true);
  const [showLen, setShowLen] = useState(true);
  const [showCblType, setShowCblType] = useState(true);
  const [showCblCat, setShowCblCat] = useState(true);
  const [showRemarks, setShowRemarks] = useState(true);
  const [showTags, setShowTags] = useState(true);
  const [showModifier, setShowModifier] = useState(true);

  // --- JOB LOADING / SAVING ---
  const applyProject = (project: SavedProject, handle: ProjectFileHandle | null) => {
    projectFileRef.current = handle;
    saveFailureNotifiedRef.current = false;
    setJobMeta(project.meta);
    setRowData(project.rows);
    setSkippedDups(project.skipped);
    setHistory([]);
    setFuture([]);
    setSelectedCable(null);
    setIsJobLoaded(true);
  };

  const openSavedJob = (name: string) => {
    const project = readSavedJob(name);
    if (project) applyProject(project, null);
    else window.alert(`The saved project "${name}" could not be read.`);
  };

  // Open a .json project file and keep autosaving to it.
  const openProjectFile = async () => {
    const openPicker = (window as SavePickerWindow).showOpenFilePicker;
    if (!openPicker) { projectInputRef.current?.click(); return; } // browsers without the File System Access API
    try {
      const [handle] = await openPicker.call(window, { types: PROJECT_FILE_TYPES, multiple: false });
      const file = await handle.getFile?.();
      const project = await readProjectFile(handle, (file?.name ?? 'Project').replace(/(\.conneks)?\.json$/i, ''));
      if (!project) { window.alert("That file isn't a CONNEKS project."); return; }
      const permission = handle.requestPermission ? await handle.requestPermission({ mode: 'readwrite' }) : 'granted';
      if (permission !== 'granted') window.alert("Opened read-only: changes will be saved in this browser, not to the file.");
      applyProject(project, permission === 'granted' ? handle : null);
    } catch (error) {
      if (!(error instanceof DOMException && error.name === "AbortError")) {
        window.alert(`The project file could not be opened: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  };

  // Fallback for browsers without showOpenFilePicker: load the file once; autosave goes to browser storage only.
  const handleProjectInput = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    file.text().then(content => {
      const project = parseProject(JSON.parse(content), file.name.replace(/(\.conneks)?\.json$/i, ''));
      if (project) applyProject(project, null);
      else window.alert("That file isn't a CONNEKS project.");
    }).catch(() => window.alert("That file isn't a CONNEKS project."));
  };

  const createJob = async () => {
    const jobName = jobMeta.jobName.trim();
    if (!jobName) return;

    const existing = readSavedJob(jobName);
    if (existing) { applyProject(existing, null); return; }
    if (!isValidJobNumber(jobMeta.jobNumber)) { window.alert(`A valid job number is required.

${JOB_NUMBER_HINT}`); return; }

    const newProject: SavedProject = { meta: { ...jobMeta, jobName }, rows: [], skipped: [] };
    let handle: ProjectFileHandle | null = null;
    const savePicker = (window as SavePickerWindow).showSaveFilePicker;
    if (savePicker) {
      try {
        const picked = await savePicker.call(window, { suggestedName: `${jobName}.conneks.json`, types: PROJECT_FILE_TYPES });
        // The file isn't replaced until we write to it. If the user picked an existing project file,
        // offer to open it rather than wipe it with an empty project.
        const current = await readProjectFile(picked, jobName);
        if (current && current.rows.length > 0) {
          const openInstead = window.confirm(
            `That file already contains project "${current.meta.jobName}" with ${current.rows.length} records.\n\n` +
            `OK: open that project.\nCancel: replace it with the new, empty project "${jobName}".`
          );
          if (openInstead) { applyProject(current, picked); return; }
        }
        const writable = await picked.createWritable();
        await writable.write(JSON.stringify({ ...newProject, savedAt: new Date().toISOString() }, null, 2));
        await writable.close();
        handle = picked;
      } catch (error) {
        if (!(error instanceof DOMException && error.name === "AbortError")) {
          console.warn("Project file could not be created; using browser storage instead:", error);
        }
      }
    }
    applyProject(newProject, handle);
  };

  const closeProject = () => {
    try { localStorage.removeItem(LAST_JOB_KEY); } catch { /* storage unavailable */ }
    projectFileRef.current = null;
    setIsJobLoaded(false);
    setJobMeta(EMPTY_META);
    setRowData([]);
    setSkippedDups([]);
    setHistory([]);
    setFuture([]);
    setSelectedCable(null);
    setActiveReport(null);
    setView('home');
  };

  useEffect(() => {
    if (isJobLoaded && jobMeta.jobName) {
      const jobName = jobMeta.jobName.trim();
      const dataToSave: SavedProject = {
        meta: jobMeta,
        rows: rowData,
        skipped: skippedDups,
        savedAt: new Date().toISOString(),
      };
      const serialized = JSON.stringify(dataToSave, null, 2);
      try {
        localStorage.setItem(PROJECT_PREFIX + jobName, serialized);
        localStorage.setItem(LAST_JOB_KEY, jobName);
      } catch (error) {
        console.error("Browser storage save failed:", error);
      }

      if (projectFileRef.current) {
        saveQueueRef.current = saveQueueRef.current.then(async () => {
          const writable = await projectFileRef.current?.createWritable();
          if (!writable) return;
          await writable.write(serialized);
          await writable.close();
        }).catch(error => {
          console.error("Project autosave failed:", error);
          if (!saveFailureNotifiedRef.current) {
            saveFailureNotifiedRef.current = true;
            window.alert("The project file could not be autosaved. Check file access and continue working; local browser storage is still being updated.");
          }
        });
      }
    }
  }, [rowData, jobMeta, skippedDups, isJobLoaded]);

  // --- UNDO / REDO / HISTORY ---
  // AG Grid edits row objects in place, so every snapshot must be a copy.
  const cloneRows = (rows: WireRecord[]) => rows.map(r => ({ ...r }));

  const pushHistory = useCallback((snapshot: WireRecord[]) => {
    setHistory(prev => [...prev.slice(-19), snapshot]);
    setFuture([]);
  }, []);

  const saveHistory = useCallback(() => {
    pushHistory(cloneRows(rowData));
  }, [rowData, pushHistory]);

  const handleUndo = useCallback(() => {
    if (history.length === 0) return;
    const previous = history[history.length - 1];
    const newHistory = history.slice(0, -1);

    setFuture(prev => [cloneRows(rowData), ...prev]);
    setRowData(previous);
    setHistory(newHistory);
    setSelectedCable(null);
  }, [history, rowData]);

  const handleRedo = useCallback(() => {
    if (future.length === 0) return;
    const next = future[0];
    const newFuture = future.slice(1);

    setHistory(prev => [...prev.slice(-19), cloneRows(rowData)]);
    setRowData(next);
    setFuture(newFuture);
    setSelectedCable(null);
  }, [future, rowData]);

  // The grid has already written the new value into e.data, so rebuild the
  // pre-edit state by restoring oldValue on the edited row.
  const handleCellValueChanged = useCallback((e: CellValueChangedEvent<WireRecord>) => {
    const field = e.colDef.field as keyof WireRecord | undefined;
    const snapshot = rowData.map(r => (r === e.data && field) ? { ...r, [field]: e.oldValue } : { ...r });
    pushHistory(snapshot);
    setRowData([...rowData]);
  }, [rowData, pushHistory]);

  // --- ACTIONS ---
  const handleDelete = () => {
    const selectedNodes = gridRef.current?.api.getSelectedNodes();
    if (!selectedNodes || selectedNodes.length === 0) return;

    if (window.confirm(`Are you sure you want to DELETE ${selectedNodes.length} record(s)?`)) {
      saveHistory();
      // Match by object identity: rowIndex is the displayed (sorted/filtered) position, not the rowData index.
      const selectedRows = new Set(selectedNodes.map(n => n.data));
      setRowData(prev => prev.filter(r => !selectedRows.has(r)));
      setSelectedCable(null);
    }
  };

  const handleClear = () => {
    if (window.confirm("WARNING: This will delete ALL records in this project.\n\nAre you sure you want to CLEAR EVERYTHING?")) {
      saveHistory();
      setRowData([]);
      setSelectedCable(null);
    }
  };

  const handleSmartClone = useCallback(() => {
    if (!selectedCable) return;
    saveHistory();
    let nNum = incrementString(selectedCable.wireNumber || "W000");
    while (rowData.some(r => r.wireNumber === nNum)) { nNum = incrementString(nNum); }
    const nRec: WireRecord = {
      ...selectedCable, wireNumber: nNum,
      src_dev: selectedCable.src_dev ? incrementString(selectedCable.src_dev) : selectedCable.src_dev,
      dst_dev: selectedCable.dst_dev ? incrementString(selectedCable.dst_dev) : selectedCable.dst_dev
    };
    setRowData(prev => [nRec, ...prev]); 
  }, [selectedCable, rowData, saveHistory]);

  const handleSelectAll = (val: boolean) => {
    setShowSignal(val); setShowDwg(val); setShowLoc1(val); setShowLoc2(val);
    setShowConn(val); setShowPort(val); setShowLen(val); setShowCblType(val);
    setShowCblCat(val); setShowRemarks(val); setShowTags(val); setShowModifier(val);
  };

  const isAllSelected = showSignal && showDwg && showLoc1 && showLoc2 && showConn && showPort && showLen && showCblType && showCblCat && showRemarks && showTags && showModifier;

  const buildLabelLine = (side: 'A' | 'B', customData?: WireRecord) => {
    const s = customData || selectedCable;
    if (!s) return "";
    const loc1 = side === 'A' ? s.src_loc1 : s.dst_loc1;
    const loc2 = side === 'A' ? s.src_loc2 : s.dst_loc2;
    const dev = side === 'A' ? s.src_dev : s.dst_dev;
    const port = side === 'A' ? s.src_port : s.dst_port;
    return [s.wireNumber, printLoc1 ? loc1 : null, printLoc2 ? loc2 : null, dev, printPort ? port : null].filter(p => p).join(" ");
  };

  const getDynamicFontSize = (row: WireRecord) => {
    const lineA = buildLabelLine('A', row);
    const lineB = buildLabelLine('B', row);
    const maxLen = Math.max(lineA.length, lineB.length);
    
    if (maxLen > 40) return '7pt';
    if (maxLen > 34) return '8pt';
    if (maxLen > 28) return '9pt';
    if (maxLen > 22) return '10pt'; 
    if (maxLen > 18) return '12pt'; 
    return '14pt'; 
  };

  // --- UPDATED COLUMN DEFINITIONS (With Printable Highlight) ---
  const printableStyle = { backgroundColor: '#f0f0f0' };

  // Rows that labels print from: the marked ones, or every row when nothing is marked.
  const printRows = useMemo(() => {
    const marked = rowData.filter(r => r.printMark);
    return marked.length > 0 ? marked : rowData;
  }, [rowData]);
  const markedCount = printRows === rowData ? 0 : printRows.length;

  // Toggle the print mark in place (like grid edits do) and publish a new array so saves/derived data update.
  const togglePrintMark = useCallback((row: WireRecord | undefined, checked: boolean) => {
    if (!row) return;
    row.printMark = checked || undefined;
    setRowData(prev => [...prev]);
  }, []);

  const setAllPrintMarks = (checked: boolean) =>
    setRowData(prev => prev.map(r => ({ ...r, printMark: checked || undefined })));

  const colDefs = useMemo<(ColDef | ColGroupDef)[]>(() => [
    {
      colId: "printMark", headerName: "PRT", headerTooltip: "Mark labels to print. If none are marked, all labels print.",
      width: 52, pinned: "left", editable: false, sortable: false, resizable: false, suppressMovable: true,
      headerClass: 'header-bottom-align', cellStyle: { display: 'flex', alignItems: 'center', justifyContent: 'center' },
      cellRenderer: (p: ICellRendererParams<WireRecord>) => (
        <input
          type="checkbox"
          checked={!!p.data?.printMark}
          onClick={e => e.stopPropagation()}
          onChange={e => togglePrintMark(p.data, e.target.checked)}
          style={{ cursor: 'pointer', margin: 0 }}
          aria-label={`Print label for ${p.data?.wireNumber ?? 'this row'}`}
        />
      ),
    },
    { field: "wireNumber", headerName: "WIRE#", width: 90, pinned: "left", cellStyle: printableStyle, headerClass: 'header-bottom-align' },
    { field: "signalType", headerName: "SIG", width: 80, hide: !showSignal, cellEditor: 'agSelectCellEditor', cellEditorParams: { values: SIGNAL_TYPES }, headerClass: 'header-bottom-align' },
    {
      headerName: "A SIDE", headerClass: 'a-side-header',
      children: [
        { field: "src_dwg", headerName: "PAGE#", width: 75, hide: !showDwg },
        { field: "src_loc1", headerName: "LOC 1", width: 90, hide: !showLoc1, cellStyle: printableStyle },
        { field: "src_loc2", headerName: "LOC 2", width: 90, hide: !showLoc2, cellStyle: printableStyle },
        { field: "src_dev", headerName: "DEVICE", width: 120, cellStyle: printableStyle },
        { field: "src_conn", headerName: "CONN", width: 90, hide: !showConn },
        { field: "src_port", headerName: "PORT", width: 85, hide: !showPort, cellStyle: printableStyle },
      ]
    },
    {
      headerName: "B SIDE", headerClass: 'b-side-header',
      children: [
        { field: "dst_dwg", headerName: "PAGE#", width: 75, hide: !showDwg },
        { field: "dst_loc1", headerName: "LOC 1", width: 90, hide: !showLoc1, cellStyle: printableStyle },
        { field: "dst_loc2", headerName: "LOC 2", width: 90, hide: !showLoc2, cellStyle: printableStyle },
        { field: "dst_dev", headerName: "DEVICE", width: 120, cellStyle: printableStyle },
        { field: "dst_conn", headerName: "CONN", width: 90, hide: !showConn },
        { field: "dst_port", headerName: "PORT", width: 85, hide: !showPort, cellStyle: printableStyle },
      ]
    },
    { field: "len", headerName: "LEN", width: 75, hide: !showLen, headerClass: 'header-bottom-align' },
    { field: "wireType", headerName: "CBL TYPE", width: 100, hide: !showCblType, headerClass: 'header-bottom-align' },
    {
      field: "cableCat", headerName: "CBL CAT", width: 85, hide: !showCblCat, headerClass: 'header-bottom-align',
      cellEditor: 'agSelectCellEditor', cellEditorParams: { values: CABLE_CATS },
      valueParser: p => normalizeCableCat(p.newValue),
    },
    { field: "remarks", headerName: "RMRKS", width: 110, hide: !showRemarks, headerClass: 'header-bottom-align' },
    { field: "tag1", headerName: "TAG 1", width: 95, hide: !showTags, headerClass: 'header-bottom-align' },
    { field: "tag2", headerName: "TAG 2", width: 95, hide: !showTags, headerClass: 'header-bottom-align' },
    { field: "tag3", headerName: "TAG 3", width: 95, hide: !showTags, headerClass: 'header-bottom-align' },
    { field: "modifier", headerName: "MODIFIER", width: 140, hide: !showModifier, headerClass: 'header-bottom-align', headerTooltip: 'Custom endpoint name. Replaces the traced device name on patch bay strips.' },
  ], [showSignal, showDwg, showLoc1, showLoc2, showConn, showPort, showLen, showCblType, showCblCat, showRemarks, showTags, showModifier, togglePrintMark]);

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (evt) => {
      const bstr = evt.target?.result;
      const wb = XLSX.read(bstr, { type: 'binary' });
      const ws = wb.Sheets[wb.SheetNames[0]];
      const allRows = XLSX.utils.sheet_to_json(ws, { header: 1 }) as any[][];

      const startMarkerIdx = allRows.findIndex(row => String(row[0] || "").toUpperCase().includes("START"));
      const startIndex = startMarkerIdx !== -1 ? startMarkerIdx + 1 : 0;
      const stopMarkerIdx = allRows.findIndex(row => String(row[0] || "").toUpperCase().includes("STOP"));
      const endIndex = stopMarkerIdx !== -1 ? stopMarkerIdx : allRows.length;

      const validRows = allRows.slice(startIndex, endIndex);
      const trans: WireRecord[] = validRows.map((row): WireRecord | null => {
          if (!row[1]) return null;
          return {
            wireNumber: String(row[1]), signalType: row[2],
            src_dwg: row[3], src_loc1: row[4], src_loc2: row[5], src_dev: row[6], src_conn: row[7], src_port: row[8],
            dst_dwg: row[10], dst_loc1: row[11], dst_loc2: row[12], dst_dev: row[13], dst_conn: row[14], dst_port: row[15],
            len: row[16], wireType: row[17], cableCat: normalizeCableCat(row[18]), remarks: row[19],
            tag1: row[20], tag2: row[21], tag3: row[22], modifier: row[23]
          };
        }).filter((r): r is WireRecord => r !== null);
      // 1-based spreadsheet row of each kept record, for messages in the review dialog.
      const sheetRows = validRows
        .map((row, i) => (row[1] ? startIndex + i + 1 : null))
        .filter((n): n is number => n !== null);

      const conflicts = findImportConflicts(trans, rowData);
      if (conflicts.length === 0) {
        saveHistory();
        setRowData(prev => [...prev, ...trans]);
        return;
      }

      // Defaults: identical -> skip, duplicate WIRE# -> keep existing, same path -> keep both.
      const taken = new Set([...rowData, ...trans].map(r => norm(r.wireNumber)));
      const choices: Record<number, ImportChoice> = {};
      conflicts.forEach(c => {
        choices[c.importedIdx] = {
          action: c.kind === 'path' ? 'both' : 'skip',
          rename: c.kind === 'wire' ? suggestWireNumber(trans[c.importedIdx].wireNumber || '', taken) : '',
        };
      });
      setImportChoices(choices);
      setPendingImport({ fileName: file.name, rows: trans, sheetRows, conflicts });
    };
    reader.readAsBinaryString(file);
    e.target.value = ""; 
  };

  // Apply the per-duplicate choices and report anything that would still break the rules.
  const resolveImport = (pending: PendingImport, choices: Record<number, ImportChoice>) => {
    const project = [...rowData];
    const fileRows: (WireRecord | null)[] = [...pending.rows];
    const errors: string[] = [];
    let replaced = 0, skipped = 0, logged = 0;

    pending.conflicts.forEach(c => {
      const choice = choices[c.importedIdx];
      const imported = pending.rows[c.importedIdx];
      if (c.kind === 'exact' || choice.action === 'skip' || choice.action === 'log') {
        fileRows[c.importedIdx] = null; skipped++;
        if (choice.action === 'log' && c.kind === 'wire') logged++;
        return;
      }
      if (choice.action === 'replace') {
        if (c.matchIn === 'project') project[c.matchIdx] = imported; else fileRows[c.matchIdx] = imported;
        fileRows[c.importedIdx] = null; replaced++;
        return;
      }
      if (c.kind === 'wire') {
        const rename = choice.rename.trim();
        if (!rename) errors.push(`Sheet row ${pending.sheetRows[c.importedIdx]}: enter a new WIRE# to keep both.`);
        fileRows[c.importedIdx] = { ...imported, wireNumber: rename };
      }
    });

    const added = fileRows.filter((r): r is WireRecord => r !== null);
    const final = [...project, ...added];

    // Wire numbers must be unique. Ignore duplicates that were already in the project before this import.
    const countWires = (rows: WireRecord[]) => {
      const m = new Map<string, number>();
      rows.forEach(r => { const w = norm(r.wireNumber); if (w) m.set(w, (m.get(w) || 0) + 1); });
      return m;
    };
    const before = countWires(rowData);
    countWires(final).forEach((count, wire) => {
      if (count > 1 && count > (before.get(wire) || 0)) errors.push(`WIRE# ${wire} would appear ${count} times.`);
    });

    return { final, added: added.length, replaced, skipped, logged, errors };
  };

  const applyImport = () => {
    if (!pendingImport) return;
    const result = resolveImport(pendingImport, importChoices);
    if (result.errors.length > 0) return;

    const now = new Date().toISOString();
    const labelOf = (k: keyof WireRecord) => RECORD_FIELDS.find(([f]) => f === k)?.[1] ?? k;
    const logged: SkippedDuplicate[] = pendingImport.conflicts
      .filter(c => c.kind === 'wire' && importChoices[c.importedIdx]?.action === 'log')
      .map(c => {
        const imported = pendingImport.rows[c.importedIdx];
        return {
          id: `${now}-${c.importedIdx}`,
          loggedAt: now,
          fileName: pendingImport.fileName,
          sheetRow: pendingImport.sheetRows[c.importedIdx],
          imported,
          existing: c.match,
          existingWhere: c.matchIn === 'project' ? 'Project' : `${pendingImport.fileName}, sheet row ${pendingImport.sheetRows[c.matchIdx]}`,
          differences: c.diffFields.map(k => ({ field: labelOf(k), existing: String(c.match[k] ?? ''), imported: String(imported[k] ?? '') })),
        };
      });
    if (logged.length > 0) setSkippedDups(prev => [...prev, ...logged]);

    saveHistory();
    setRowData(result.final);
    setSelectedCable(null);
    setPendingImport(null);
  };

  const setImportChoice = (idx: number, patch: Partial<ImportChoice>) =>
    setImportChoices(prev => ({ ...prev, [idx]: { ...prev[idx], ...patch } }));

  const handleExport = () => {
    if (rowData.length === 0) { alert("No data to export."); return; }
    // Leave the app-only print mark out of the spreadsheet.
    const ws = XLSX.utils.json_to_sheet(rowData.map(row => { const copy = { ...row }; delete copy.printMark; return copy; }));
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "WireList");
    XLSX.writeFile(wb, `${jobMeta.jobName || 'WireList'}.xlsx`);
  };

  const isExternalFilterPresent = useCallback(() => searchText !== "", [searchText]);
  // Re-filter after the grid has the new search callbacks (calling it in onChange used the previous text).
  useEffect(() => { gridRef.current?.api?.onFilterChanged(); }, [searchText]);
  const doesExternalFilterPass = useCallback((node: IRowNode<WireRecord>) => {
    if (!searchText || !node.data) return true;
    const fuzzy = new RegExp(searchText.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.'), 'i');
    return Object.values(node.data).some(val => fuzzy.test(String(val || "")));
  }, [searchText]);

  // Thermal labels in roll order (2 across, left to right, top to bottom), split into strip pages.
  const getThermalStrips = () => {
    const items = printRows.flatMap(row => Array<WireRecord>(qtyPerRecord).fill(row));
    const perStrip = THERMAL_MAX_ROWS * 2;
    const strips: WireRecord[][] = [];
    for (let i = 0; i < items.length; i += perStrip) strips.push(items.slice(i, i + perStrip));
    return strips;
  };
  const stripHeightIn = (labelCount: number) => Math.ceil(labelCount / 2) * ROLL.pitch;

  // @page rules for the thermal strip: every strip but the last is full height; the last uses a named page.
  const thermalPageCss = () => {
    const strips = getThermalStrips();
    if (strips.length === 0) return `@page { size: ${ROLL.width}in ${ROLL.pitch}in; margin: 0; }`;
    const fullH = stripHeightIn(strips[0].length);
    const lastH = stripHeightIn(strips[strips.length - 1].length);
    return `@page { size: ${ROLL.width}in ${fullH}in; margin: 0; } @page thermal-last { size: ${ROLL.width}in ${lastH}in; margin: 0; }`;
  };

  const getSheetPages = () => {
    const fullBatch: (WireRecord | null)[] = Array(Math.min(startPos, SHEET_PER_PAGE) - 1).fill(null);
    printRows.forEach(row => {
      for(let i=0; i<qtyPerRecord; i++) fullBatch.push(row);
    });
    const pages: (WireRecord | null)[][] = [];
    for (let i = 0; i < fullBatch.length; i += SHEET_PER_PAGE) {
      pages.push(fullBatch.slice(i, i + SHEET_PER_PAGE));
    }
    return pages;
  };

  // One 2.00" x 2.25" label: text in the top 0.75", clear laminate tail below.
  // showGuides draws the label outline and tail (screen only); the printed version is text only.
  const renderSheetLabel = (row: WireRecord | null, showGuides: boolean, placeholder: string[] = []) => {
    const lines = row ? [buildLabelLine('A', row), buildLabelLine('B', row), buildLabelLine('A', row), buildLabelLine('B', row)] : placeholder;
    const innerW = SHEET.labelW - SHEET_PAD.x * 2;
    const innerH = SHEET.printH - SHEET_PAD.y * 2;
    return (
      <div style={{
        width: `${SHEET.labelW}in`, height: `${SHEET.labelH}in`, boxSizing: 'border-box', overflow: 'hidden',
        display: 'flex', flexDirection: 'column', background: '#fff', borderRadius: '0.063in',
        outline: showGuides ? (row ? '1px solid #333' : '1px dashed #bbb') : 'none', outlineOffset: '-1px',
      }}>
        <div className="printable-area" style={{ height: `${SHEET.printH}in`, flex: 'none', padding: `${SHEET_PAD.y}in ${SHEET_PAD.x}in`, fontSize: fitFontPx(lines, innerW, innerH) }}>
          {lines.map((l, i) => <div key={i} className="label-line">{l}</div>)}
        </div>
        {showGuides && (
          <div className="laminate-tail" style={{ flex: 1, borderTop: '1px dashed #ccc', background: 'repeating-linear-gradient(-45deg, #f7f7f7 0 6px, #ececec 6px 7px)' }}>
            Clear wrap
          </div>
        )}
      </div>
    );
  };

  // Screen-only rendering of thermal roll stock. Items fill 2 across, left to right, top to bottom.
  // A null item shows the placeholder text; slots past the end of items are blank labels.
  // Text uses the same padding/font sizing as the thermal print stage so the preview matches output.
  const renderRoll = (items: (WireRecord | null)[], placeholder: string[] = [], minRows = 1) => {
    const rows = Math.max(minRows, Math.ceil(items.length / 2));
    const slotTop = SHEET.labelH + (ROLL.pitch - SHEET.labelH - ROLL.slotH) / 2;
    return (
      <div className="roll">
        <div className="roll-body" style={{ width: `${ROLL.width + 0.08}in` }} />
        <div className="roll-liner" style={{ width: `${ROLL.width}in` }}>
          {Array.from({ length: rows }, (_, r) => (
            <div key={r} style={{ position: 'relative', height: `${ROLL.pitch}in` }}>
              <div className="roll-pair" style={{ left: `${ROLL.side}in`, width: `${SHEET.labelW * 2}in`, height: `${SHEET.labelH}in` }}>
                {[0, 1].map(c => {
                  const idx = r * 2 + c;
                  const item = items[idx];
                  const lines = item
                    ? [buildLabelLine('A', item), buildLabelLine('B', item), buildLabelLine('A', item), buildLabelLine('B', item)]
                    : (idx < items.length ? placeholder : []);
                  return (
                    <div key={c} className="roll-label" style={c === 1 ? { boxShadow: 'inset 1px 0 0 rgba(0,0,0,0.22)' } : undefined}>
                      <div className="printable-area" style={{ height: `${SHEET.printH}in`, flex: 'none', fontSize: item ? getDynamicFontSize(item) : '10pt' }}>
                        {lines.map((l, i) => <div key={i} className="label-line">{l}</div>)}
                      </div>
                      <div className="roll-clear" />
                    </div>
                  );
                })}
              </div>
              {ROLL.slotX.map(x => (
                <div key={x} className="roll-slot" style={{ left: `${x}in`, top: `${slotTop}in`, width: `${ROLL.slotW}in`, height: `${ROLL.slotH}in` }} />
              ))}
            </div>
          ))}
        </div>
      </div>
    );
  };

  // Preview: positions before the start position on the first sheet are already used, so they're
  // not drawn at all; unused positions after the last label show as blank labels.
  // Print: only real labels matter (blank positions print nothing either way).
  const renderSheetPage = (page: (WireRecord | null)[], pIdx: number, forPrint: boolean) => {
    const usedBefore = pIdx === 0 ? Math.min(startPos, SHEET_PER_PAGE) - 1 : 0;
    const slots = forPrint ? page : Array.from({ length: SHEET_PER_PAGE }, (_, i) => page[i] ?? null);
    return (
    <div key={pIdx} className={forPrint ? 'sheet-page' : undefined} style={{
      position: 'relative', width: '8.5in', height: '11in', flex: 'none', background: '#fff',
      boxShadow: forPrint ? 'none' : '0 0 20px rgba(0,0,0,0.5)',
    }}>
      {slots.map((row, i) => (!forPrint && i < usedBefore) ? null : (
        <div key={i} style={{
          position: 'absolute',
          left: `${sheetCal.left + (i % SHEET.cols) * sheetCal.colPitch}in`,
          top: `${sheetCal.top + Math.floor(i / SHEET.cols) * sheetCal.rowPitch}in`,
        }}>
          {renderSheetLabel(row, !forPrint)}
        </div>
      ))}
    </div>
    );
  };

  // Saved projects for the start screen; re-read whenever we return to it or the list is edited.
  const [savedJobsVersion, setSavedJobsVersion] = useState(0);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- savedJobsVersion forces a re-read of localStorage
  const savedJobs = useMemo(() => (isJobLoaded ? [] : listSavedJobs()), [isJobLoaded, savedJobsVersion]);
  const [editingJob, setEditingJob] = useState<{ original: string; meta: JobMeta } | null>(null);

  // Rename a saved project and/or change its details. Moves its storage entry when the name changes.
  const saveJobDetails = () => {
    if (!editingJob) return;
    const { original, meta } = editingJob;
    const newName = meta.jobName.trim();
    if (!newName) { window.alert("The job name can't be empty."); return; }
    if (!isValidJobNumber(meta.jobNumber)) { window.alert(`A valid job number is required.

${JOB_NUMBER_HINT}`); return; }
    if (newName !== original && readSavedJob(newName)) { window.alert(`A project named "${newName}" already exists.`); return; }
    const project = readSavedJob(original);
    if (!project) { window.alert(`The saved project "${original}" could not be read.`); return; }
    try {
      const updated: SavedProject = { ...project, meta: { ...meta, jobName: newName } };
      localStorage.setItem(PROJECT_PREFIX + newName, JSON.stringify(updated, null, 2));
      if (newName !== original) localStorage.removeItem(PROJECT_PREFIX + original);
    } catch (error) {
      window.alert(`The project could not be saved: ${error instanceof Error ? error.message : String(error)}`);
      return;
    }
    setEditingJob(null);
    setSavedJobsVersion(v => v + 1);
  };

  const deleteSavedJob = (name: string) => {
    if (!window.confirm(`Delete "${name}" from this browser?\n\nProject files saved on disk are not affected. This can't be undone.`)) return;
    try { localStorage.removeItem(PROJECT_PREFIX + name); } catch { /* storage unavailable */ }
    if (editingJob?.original === name) setEditingJob(null);
    setSavedJobsVersion(v => v + 1);
  };

  // --- GATEKEEPER / START SCREEN ---
  // (The main app <style> block isn't rendered here, so this screen uses inline styles only.)
  if (!isJobLoaded) {
    const nameExists = savedJobs.some(j => j.name === jobMeta.jobName.trim());
    // Opening an existing project only needs its name; a new project also needs a valid job number.
    const canSubmit = !!jobMeta.jobName.trim() && (nameExists || isValidJobNumber(jobMeta.jobNumber));
    const fieldStyle: React.CSSProperties = { padding: '8px', fontSize: '1rem', width: '100%', border: '1px solid #ccc', borderRadius: '4px', boxSizing: 'border-box' };
    const labelStyle: React.CSSProperties = { fontSize: '0.8rem', fontWeight: 'bold', display: 'block', marginBottom: '4px' };
    const sectionTitle: React.CSSProperties = { margin: '0 0 10px', fontSize: '0.8rem', textTransform: 'uppercase', letterSpacing: '1px', color: '#555' };
    const bigButton = (bg: string): React.CSSProperties => ({ width: '100%', padding: '10px', fontSize: '0.9rem', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.5px', color: '#fff', background: bg, border: 'none', borderRadius: '4px', cursor: 'pointer' });
    const onEnter = (e: React.KeyboardEvent) => { if (e.key === 'Enter') createJob(); };
    const fields: [keyof JobMeta, string, string][] = [
      ['jobName', 'Job Name *', 'e.g. Project-Alpha'],
      ['jobNumber', 'Job Number *', 'e.g. 200I-25-84663'],
      ['pm', 'Project Manager', 'Optional'],
      ['pe', 'Project Engineer', 'Optional'],
    ];

    return (
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: '100vh', background: '#343a40', fontFamily: "Segoe UI, sans-serif", padding: '20px', boxSizing: 'border-box' }}>
        <div style={{ background: '#fff', borderRadius: '8px', color: '#333', boxShadow: '0 4px 15px rgba(0,0,0,0.3)', width: '100%', maxWidth: '820px', display: 'flex', flexWrap: 'wrap', overflow: 'hidden' }}>

          {/* Open an existing project */}
          <div style={{ flex: '1 1 340px', padding: '32px', background: '#f7f8f9', borderRight: '1px solid #eee', boxSizing: 'border-box' }}>
            <h2 style={{ margin: '0 0 4px' }}>CONNEKS Utility</h2>
            <p style={{ margin: '0 0 24px', color: '#666', fontSize: '0.9rem' }}>Open a saved project or start a new one.</p>

            <h4 style={sectionTitle}>Recent projects</h4>
            {savedJobs.length === 0 ? (
              <p style={{ color: '#999', fontSize: '0.85rem', fontStyle: 'italic', margin: '0 0 16px' }}>No projects saved in this browser yet.</p>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', maxHeight: '300px', overflowY: 'auto', marginBottom: '16px' }}>
                {savedJobs.map(j => {
                  const cardStyle: React.CSSProperties = { background: '#fff', border: '1px solid #ddd', borderLeft: '4px solid #007bff', borderRadius: '4px' };
                  const linkButton: React.CSSProperties = { background: 'none', border: 'none', padding: '4px 6px', fontSize: '0.75rem', cursor: 'pointer', fontFamily: 'inherit' };

                  if (editingJob?.original === j.name) {
                    const editFields: [keyof JobMeta, string][] = [['jobName', 'Job Name *'], ['jobNumber', 'Job Number *'], ['pm', 'Project Manager'], ['pe', 'Project Engineer']];
                    return (
                      <div key={j.name} style={{ ...cardStyle, padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: '6px' }}>
                        {editFields.map(([key, label]) => (
                          <label key={key} style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '0.75rem', color: '#555' }}>
                            <span style={{ width: '105px', flex: 'none' }}>{label}</span>
                            <input
                              type="text"
                              value={editingJob.meta[key]}
                              autoFocus={key === 'jobName'}
                              placeholder={key === 'jobNumber' ? '200I-25-84663' : undefined}
                              title={key === 'jobNumber' ? JOB_NUMBER_HINT : undefined}
                              onChange={e => setEditingJob({ ...editingJob, meta: { ...editingJob.meta, [key]: key === 'jobNumber' ? formatJobNumber(e.target.value) : e.target.value } })}
                              onKeyDown={e => { if (e.key === 'Enter') saveJobDetails(); if (e.key === 'Escape') setEditingJob(null); }}
                              style={{ flex: 1, minWidth: 0, padding: '5px 7px', border: `1px solid ${key === 'jobNumber' && !isValidJobNumber(editingJob.meta.jobNumber) ? '#dc3545' : '#ccc'}`, borderRadius: '3px', fontSize: '0.85rem' }}
                            />
                          </label>
                        ))}
                        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '6px', marginTop: '2px' }}>
                          <button style={{ ...linkButton, color: '#666' }} onClick={() => setEditingJob(null)}>Cancel</button>
                          <button style={{ ...linkButton, color: '#fff', background: '#007bff', borderRadius: '3px', padding: '4px 12px', fontWeight: 600, opacity: isValidJobNumber(editingJob.meta.jobNumber) ? 1 : 0.4 }} disabled={!isValidJobNumber(editingJob.meta.jobNumber)} title={JOB_NUMBER_HINT} onClick={saveJobDetails}>Save</button>
                        </div>
                      </div>
                    );
                  }

                  return (
                    <div key={j.name} style={{ ...cardStyle, display: 'flex', alignItems: 'center' }}>
                      <button
                        onClick={() => openSavedJob(j.name)}
                        style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: '2px', padding: '10px 12px', background: 'none', border: 'none', cursor: 'pointer', textAlign: 'left', fontFamily: 'inherit' }}
                      >
                        <span style={{ fontWeight: 600, fontSize: '0.95rem', color: '#222' }}>
                          {j.name}{j.jobNumber && <span style={{ fontWeight: 400, color: '#888' }}> · #{j.jobNumber}</span>}
                        </span>
                        <span style={{ fontSize: '0.75rem', color: '#888' }}>
                          {j.records} records{j.savedAt ? ` · saved ${new Date(j.savedAt).toLocaleString()}` : ''}
                        </span>
                      </button>
                      <button
                        style={{ ...linkButton, color: '#007bff' }}
                        title="Rename or edit job details"
                        onClick={() => { const p = readSavedJob(j.name); setEditingJob({ original: j.name, meta: { ...(p?.meta ?? EMPTY_META), jobName: j.name } }); }}
                      >
                        Edit
                      </button>
                      <button style={{ ...linkButton, color: '#dc3545', marginRight: '6px' }} title="Delete from this browser" onClick={() => deleteSavedJob(j.name)}>
                        Delete
                      </button>
                    </div>
                  );
                })}
              </div>
            )}

            <button style={bigButton('#444')} onClick={openProjectFile}>Open project file…</button>
            <input type="file" ref={projectInputRef} style={{ display: 'none' }} accept=".json,application/json" onChange={handleProjectInput} />
          </div>

          {/* New project */}
          <div style={{ flex: '1 1 340px', padding: '32px', boxSizing: 'border-box' }}>
            <h4 style={sectionTitle}>New project</h4>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
              {fields.map(([key, label, placeholder]) => (
                <div key={key}>
                  <label style={labelStyle}>{label}</label>
                  <input
                    type="text"
                    placeholder={placeholder}
                    style={key === 'jobNumber' && jobMeta.jobNumber && !isValidJobNumber(jobMeta.jobNumber) ? { ...fieldStyle, borderColor: '#dc3545' } : fieldStyle}
                    value={jobMeta[key]}
                    onChange={(e) => setJobMeta({ ...jobMeta, [key]: key === 'jobNumber' ? formatJobNumber(e.target.value) : e.target.value })}
                    onKeyDown={onEnter}
                  />
                  {key === 'jobNumber' && !nameExists && !isValidJobNumber(jobMeta.jobNumber) && (
                    <div style={{ fontSize: '0.75rem', color: jobMeta.jobNumber ? '#dc3545' : '#888', marginTop: '3px' }}>{JOB_NUMBER_HINT}</div>
                  )}
                </div>
              ))}
            </div>
            {nameExists && (
              <p style={{ fontSize: '0.8rem', color: '#007bff', margin: '10px 0 0' }}>A saved project already has this name; it will be opened.</p>
            )}
            <button
              style={{ ...bigButton('#007bff'), marginTop: '16px', opacity: canSubmit ? 1 : 0.4, cursor: canSubmit ? 'pointer' : 'not-allowed' }}
              onClick={createJob}
              disabled={!canSubmit}
            >
              {nameExists ? 'Open Project' : 'Create Project'}
            </button>
          </div>
        </div>
      </div>
    );
  }

  // --- MAIN APP ---
  return (
    <>
      <style>{`
        html, body, #root { margin: 0; padding: 0; height: 100%; width: 100%; overflow: hidden; font-family: "Segoe UI", sans-serif; background-color: #f0f0f0; }
        .ag-theme-balham .ag-cell { border-right: none !important; border-bottom: 1px solid #d9d9d9 !important; text-align: center; } 
        .a-side-header { background-color: #A0CCFF !important; } .b-side-header { background-color: #B0FFB0 !important; } 
        .header-bottom-align .ag-header-cell-label { align-items: flex-end; padding-bottom: 6px; }
        
        .printable-area { 
          width: 100%; background: #fff; display: flex; flex-direction: column; justify-content: center; 
          padding: 5px 10px 5px 20px; 
          box-sizing: border-box; font-family: 'Consolas', monospace; font-weight: bold; 
          overflow: hidden; text-align: left;
        }
        .label-line { white-space: nowrap; overflow: hidden; line-height: 1.1; }

        .label-preview-container { 
          background-color: #fff; 
          border: 1px solid #000; 
          border-radius: 4px; 
          height: 90px; 
          overflow: hidden; 
          display: flex;
          flex-direction: column;
          justify-content: center;
        }

        .sidebar-section { margin-bottom: 25px; }
        .sidebar-section h4 { border-bottom: 1px solid #ddd; padding-bottom: 5px; margin-bottom: 10px; font-size: 0.95rem; color: #333; }
        .checkbox-label { display: flex; align-items: center; gap: 8px; font-size: 0.85rem; cursor: pointer; margin-bottom: 8px; color: #444; }
        
        .btn { 
          padding: 6px 14px; 
          border-radius: 4px; 
          border: 1px solid #ccc; 
          cursor: pointer; 
          font-weight: 600; 
          font-size: 0.75rem; 
          transition: background 0.2s; 
          text-transform: uppercase; 
          letter-spacing: 0.5px; white-space: nowrap;
        }
        .btn-primary { background-color: #007bff; color: white; border-color: #0069d9; }
        .btn-dark { background-color: #444; color: white; border: 1px solid #666; }
        .btn-danger { background-color: #dc3545; color: white; border-color: #bd2130; }
        .btn-success { background-color: #28a745; color: white; border-color: #218838; }

        .path-visualizer { 
          display: flex; align-items: center; justify-content: space-between; gap: 5px;
          background: #222; padding: 5px 15px; border-radius: 6px; border: 1px solid #444; 
          flex: 0 1 380px; min-width: 240px; height: 40px; margin-left: 15px; box-sizing: border-box; 
        }
        .path-node { display: flex; flex-direction: column; align-items: center; min-width: 60px; }
        .node-label { font-size: 9px; color: #aaa; text-transform: uppercase; letter-spacing: 1px; }
        .node-value { font-size: 12px; color: #fff; font-weight: bold; }
        
        .path-line-container { flex: 1; display: flex; align-items: center; justify-content: center; gap: 8px; }
        .path-line { flex: 1; height: 2px; background: #555; }
        .wire-badge { color: #f39c12; font-size: 12px; font-weight: 900; white-space: nowrap; }

        .dropdown { position: relative; display: inline-block; }
        .dropdown-content { display: none; position: absolute; left: 0; background-color: #fff; min-width: 160px; box-shadow: 0px 8px 16px rgba(0,0,0,0.2); z-index: 1000; border: 1px solid #ccc; border-radius: 4px; }
        .dropdown:hover .dropdown-content { display: block; }
        .dropdown-content button { width: 100%; padding: 10px; border: none; background: none; text-align: left; cursor: pointer; font-size: 0.85rem; }
        .laminate-tail { width: 100%; display: flex; align-items: center; justify-content: center; font-size: 10px; color: #999; text-transform: uppercase; letter-spacing: 2px; }
        

        .btn:disabled { opacity: 0.4; cursor: not-allowed; }

        /* Import review dialog */
        .import-overlay { position: fixed; inset: 0; background: rgba(0,0,0,0.6); z-index: 3000; display: flex; align-items: center; justify-content: center; padding: 20px; }
        .import-dialog { background: #fff; color: #222; width: min(960px, 100%); max-height: 90vh; display: flex; flex-direction: column; border-radius: 8px; box-shadow: 0 12px 40px rgba(0,0,0,0.4); overflow: hidden; }
        .import-header { padding: 16px 22px; background: #343a40; color: #fff; }
        .import-header h3 { margin: 0 0 4px; }
        .import-header p { margin: 0; font-size: 0.85rem; opacity: 0.8; }
        .import-body { padding: 16px 22px; overflow-y: auto; display: flex; flex-direction: column; gap: 12px; background: #f4f5f7; }
        .import-card { background: #fff; border: 1px solid #ddd; border-left: 5px solid #999; border-radius: 6px; padding: 12px 14px; }
        .import-card.kind-wire { border-left-color: #dc3545; }
        .import-card.kind-path { border-left-color: #f0ad4e; }
        .import-card-head { display: flex; justify-content: space-between; align-items: center; margin-bottom: 6px; }
        .import-badge { font-size: 0.7rem; font-weight: 700; text-transform: uppercase; letter-spacing: 0.5px; padding: 2px 8px; border-radius: 10px; background: #e2e3e5; color: #444; }
        .import-badge.kind-wire { background: #f8d7da; color: #842029; }
        .import-badge.kind-path { background: #fff3cd; color: #7a5a00; }
        .import-sheetrow { font-size: 0.75rem; color: #777; }
        .import-explain { margin: 0 0 8px; font-size: 0.85rem; }
        .import-compare { display: grid; gap: 3px; margin-bottom: 8px; }
        .import-compare div { display: flex; gap: 10px; align-items: baseline; font-size: 0.8rem; }
        .import-compare span { width: 64px; color: #777; text-transform: uppercase; font-size: 0.68rem; letter-spacing: 0.5px; flex: none; }
        .import-compare code { font-family: Consolas, monospace; }
        .import-diff { border-collapse: collapse; font-size: 0.78rem; margin-bottom: 8px; }
        .import-diff th, .import-diff td { border: 1px solid #e3e3e3; padding: 3px 10px; text-align: left; }
        .import-diff th { background: #f7f7f7; font-weight: 600; }
        .import-diff td:last-child { background: #fffbe6; }
        .import-options { display: flex; flex-wrap: wrap; gap: 6px 18px; }
        .import-option { display: flex; align-items: center; gap: 6px; font-size: 0.83rem; cursor: pointer; }
        .import-rename { width: 110px; padding: 3px 6px; margin-left: 6px; border: 1px solid #bbb; border-radius: 3px; font-family: Consolas, monospace; }
        .import-note { margin: 0; font-size: 0.8rem; color: #666; font-style: italic; }
        .import-footer { border-top: 1px solid #ddd; padding: 12px 22px; background: #fff; }
        .import-errors { color: #842029; background: #f8d7da; border-radius: 4px; padding: 8px 12px; margin-bottom: 10px; font-size: 0.82rem; }
        .import-errors ul { margin: 4px 0 0; padding-left: 18px; }
        .import-actions { display: flex; align-items: center; gap: 8px; justify-content: flex-end; }
        .import-actions span { margin-right: auto; font-size: 0.82rem; color: #555; }

        /* Thermal roll preview */
        .roll { display: flex; flex-direction: column; align-items: center; flex: none; filter: drop-shadow(0 8px 16px rgba(0,0,0,0.28)); }
        .roll-body {
          height: 0.8in; border-radius: 10px; position: relative; z-index: 1;
          background:
            repeating-linear-gradient(180deg, rgba(0,0,0,0.035) 0 1px, transparent 1px 3px),
            linear-gradient(180deg, #b9b2a2 0%, #e9e4d8 18%, #fdfbf7 42%, #efeadf 68%, #c9c2b1 90%, #a8a090 100%);
          box-shadow: inset 0 -2px 3px rgba(0,0,0,0.25), inset 0 2px 2px rgba(255,255,255,0.6);
        }
        .roll-liner {
          margin-top: -4px; padding: 0.12in 0 0.6in; box-sizing: content-box;
          background: linear-gradient(90deg, #e4dfd2 0%, #f5f2ea 5%, #f8f6f0 50%, #f5f2ea 95%, #e4dfd2 100%);
          -webkit-mask-image: linear-gradient(180deg, #000 calc(100% - 0.7in), transparent);
          mask-image: linear-gradient(180deg, #000 calc(100% - 0.7in), transparent);
        }
        .roll-pair {
          position: absolute; top: 0; display: flex; overflow: hidden; border-radius: 0.063in;
          box-shadow: 0 0 0 1px rgba(0,0,0,0.14), 0 1px 2px rgba(0,0,0,0.18);
        }
        .roll-label { width: 50%; height: 100%; display: flex; flex-direction: column; position: relative; }
        .roll-label .printable-area { position: relative; z-index: 1; }
        .roll-clear {
          flex: 1; border-top: 1px solid rgba(0,0,0,0.08);
          background:
            linear-gradient(115deg, rgba(255,255,255,0) 30%, rgba(255,255,255,0.75) 42%, rgba(255,255,255,0) 52%),
            linear-gradient(180deg, rgba(255,255,255,0.55), rgba(255,255,255,0.1) 35%, rgba(205,222,232,0.25));
          box-shadow: inset 0 0 0 1px rgba(255,255,255,0.5);
        }
        .roll-slot { position: absolute; border-radius: 999px; background: rgba(0,0,0,0.13); box-shadow: inset 0 1px 2px rgba(0,0,0,0.35), 0 0 0 1px rgba(0,0,0,0.12); }

        .preview-modal { position: fixed; top: 0; left: 0; width: 100%; height: 100%; background: rgba(0,0,0,0.85); z-index: 2000; display: flex; flex-direction: column; }
        .preview-header { padding: 15px 40px; background: #333; color: #fff; display: flex; justify-content: space-between; align-items: center; }
        .preview-content { flex: 1; padding: 40px; overflow-y: auto; display: flex; flex-direction: column; align-items: center; gap: 30px; }
        
        @media print {
          html, body, #root { height: auto !important; overflow: visible !important; }
          body * { visibility: hidden; }
          #print-stage, #print-stage * { visibility: visible; }
          #print-stage { display: block !important; position: absolute; left: 0; top: 0; width: 100%; }
          ${activeReport ? '' : labelStock === 'sheet' ? '@page { size: letter portrait; margin: 0; }' : thermalPageCss()}
          .thermal-strip { position: relative; overflow: hidden; break-after: page; }
          .thermal-strip:last-child { break-after: auto; page: thermal-last; }
          .sheet-page { overflow: hidden; break-after: page; }
          .sheet-page:last-child { break-after: auto; }
        }
      `}</style>

      {activeReport && (
        <ReportViewer
          kind={activeReport} rows={rowData} meta={jobMeta} onClose={() => setActiveReport(null)}
          skipped={skippedDups}
          onRemoveSkipped={id => setSkippedDups(prev => prev.filter(s => s.id !== id))}
          onClearSkipped={() => setSkippedDups([])}
        />
      )}

      {showPatchStrips && <PatchStripViewer rows={rowData} meta={jobMeta} onClose={() => setShowPatchStrips(false)} />}

      {isPreviewOpen && (
        <div className="preview-modal">
          <div className="preview-header">
            <div>
              <h3 style={{margin:0}}>Label Batch Preview</h3>
              <p style={{margin:0, fontSize: '0.8rem', opacity: 0.7}}>Checking {labelStock.toUpperCase()} Stock Layout.</p>
            </div>
            <div style={{display:'flex', gap: '10px'}}>
              <button className="btn btn-dark" onClick={() => setIsPreviewOpen(false)}>Cancel</button>
              <button className="btn btn-success" onClick={() => window.print()}>Send to Printer</button>
            </div>
          </div>
          <div className="preview-content">
            {/* ... Preview Logic ... */}
            {labelStock === 'thermal' ? (
              renderRoll(printRows.flatMap(row => Array<WireRecord>(qtyPerRecord).fill(row)))
            ) : (
              getSheetPages().map((page, pIdx) => renderSheetPage(page, pIdx, false))
            )}
          </div>
        </div>
      )}

      {pendingImport && (() => {
        const result = resolveImport(pendingImport, importChoices);
        const counts = { exact: 0, wire: 0, path: 0 };
        pendingImport.conflicts.forEach(c => { counts[c.kind]++; });
        const labelOf = (k: keyof WireRecord) => RECORD_FIELDS.find(([f]) => f === k)?.[1] ?? k;
        const show = (v: unknown) => String(v ?? '').trim() || '—';
        return (
          <div className="import-overlay">
            <div className="import-dialog" role="dialog" aria-modal="true" aria-labelledby="import-title">
              <div className="import-header">
                <h3 id="import-title">Import review: {pendingImport.fileName}</h3>
                <p>
                  {pendingImport.rows.length} rows read · {pendingImport.conflicts.length} need attention:{' '}
                  {counts.exact} identical, {counts.wire} duplicate WIRE#, {counts.path} same path
                </p>
              </div>

              <div className="import-body">
                {pendingImport.conflicts.map(c => {
                  const idx = c.importedIdx;
                  const imported = pendingImport.rows[idx];
                  const choice = importChoices[idx];
                  const where = c.matchIn === 'project' ? 'an existing record in this project' : `sheet row ${pendingImport.sheetRows[c.matchIdx]} of this file`;
                  const option = (action: ImportAction, label: React.ReactNode) => (
                    <label className="import-option">
                      <input type="radio" name={`import-${idx}`} checked={choice.action === action} onChange={() => setImportChoice(idx, { action })} />
                      {label}
                    </label>
                  );
                  return (
                    <div key={idx} className={`import-card kind-${c.kind}`}>
                      <div className="import-card-head">
                        <span className={`import-badge kind-${c.kind}`}>
                          {c.kind === 'exact' ? 'Identical record' : c.kind === 'wire' ? 'Duplicate WIRE#' : 'Same path'}
                        </span>
                        <span className="import-sheetrow">Sheet row {pendingImport.sheetRows[idx]}</span>
                      </div>

                      <p className="import-explain">
                        {c.kind === 'exact' && <>Completely duplicated record: every value is identical to {where}.</>}
                        {c.kind === 'wire' && <>Duplicate wire number: <b>{imported.wireNumber}</b> is already used by {where}, and {c.diffFields.length} other field{c.diffFields.length === 1 ? '' : 's'} differ. Wire numbers must be unique.</>}
                        {c.kind === 'path' && <>Same path under a different wire number: it connects the same devices and ports as <b>{c.match.wireNumber || '(no WIRE#)'}</b> ({where}).</>}
                      </p>

                      <div className="import-compare">
                        <div><span>Existing</span><code>{describeRecord(c.match)}</code></div>
                        <div><span>Imported</span><code>{describeRecord(imported)}</code></div>
                      </div>

                      {c.kind !== 'exact' && c.diffFields.length > 0 && (
                        <table className="import-diff">
                          <thead><tr><th>Field</th><th>Existing</th><th>Imported</th></tr></thead>
                          <tbody>
                            {c.diffFields.map(f => (
                              <tr key={f}><td>{labelOf(f)}</td><td>{show(c.match[f])}</td><td>{show(imported[f])}</td></tr>
                            ))}
                          </tbody>
                        </table>
                      )}

                      {c.kind === 'exact' ? (
                        <p className="import-note">The imported copy will be skipped.</p>
                      ) : (
                        <div className="import-options">
                          {c.kind === 'wire' ? (
                            <>
                              {option('skip', 'Keep existing (skip imported)')}
                              {option('log', 'Skip and add to duplicates report')}
                              {option('replace', 'Replace existing with imported')}
                              {option('both', <>Keep both, renaming the imported row to
                                <input
                                  className="import-rename"
                                  value={choice.rename}
                                  onFocus={() => setImportChoice(idx, { action: 'both' })}
                                  onChange={e => setImportChoice(idx, { action: 'both', rename: e.target.value })}
                                />
                              </>)}
                            </>
                          ) : (
                            <>
                              {option('both', 'Keep both')}
                              {option('skip', 'Skip imported')}
                              {option('replace', 'Replace existing with imported')}
                            </>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>

              <div className="import-footer">
                {result.errors.length > 0 && (
                  <div className="import-errors">
                    <strong>Fix before importing:</strong>
                    <ul>{result.errors.map(err => <li key={err}>{err}</li>)}</ul>
                  </div>
                )}
                <div className="import-actions">
                  <span>
                    Will add {result.added}, replace {result.replaced}, skip {result.skipped}
                    {result.logged > 0 && <> ({result.logged} added to the duplicates report)</>}.
                  </span>
                  <button className="btn btn-dark" onClick={() => setPendingImport(null)}>Cancel import</button>
                  <button className="btn btn-success" disabled={result.errors.length > 0} onClick={applyImport}>Apply import</button>
                </div>
              </div>
            </div>
          </div>
        );
      })()}

      {/* Hidden Print Stage */}
      <div id="print-stage" style={{ display: 'none' }}>
        {labelStock === 'thermal' ? (
          // One strip page per chunk: 4.20" wide liner, labels at the roll's real positions.
          getThermalStrips().map((strip, sIdx) => (
            <div key={sIdx} className="thermal-strip" style={{ width: `${ROLL.width}in`, height: `${stripHeightIn(strip.length)}in` }}>
              {strip.map((row, i) => (
                <div key={i} style={{
                  position: 'absolute',
                  left: `${ROLL.side + (i % 2) * SHEET.labelW}in`,
                  top: `${Math.floor(i / 2) * ROLL.pitch}in`,
                  width: `${SHEET.labelW}in`,
                  height: `${SHEET.printH}in`,
                }}>
                  <div className="printable-area" style={{ height: '100%', fontSize: getDynamicFontSize(row) }}>
                    <div className="label-line">{buildLabelLine('A', row)}</div>
                    <div className="label-line">{buildLabelLine('B', row)}</div>
                    <div className="label-line">{buildLabelLine('A', row)}</div>
                    <div className="label-line">{buildLabelLine('B', row)}</div>
                  </div>
                </div>
              ))}
            </div>
          ))
        ) : (
          getSheetPages().map((page, pIdx) => renderSheetPage(page, pIdx, true))
        )}
      </div>

      {/* Header */}
      <header style={{ height: '70px', backgroundColor: '#343a40', color: 'white', padding: '0 25px', display: 'flex', alignItems: 'center' }}>
        <div style={{display:'flex', alignItems:'center'}}>
          <h2 style={{ margin: 0, minWidth: '180px' }}>CONNEKS <span style={{fontWeight: '300', fontSize: '1.1rem', opacity: 0.8}}>Utility</span></h2>
          <div className="dropdown" style={{ marginLeft: '15px' }}>
            <button className="btn btn-dark">LABELS ▾</button>
            <div className="dropdown-content">
              <button onClick={() => setView('labels')}>PRINT LABELS</button>
              <button onClick={() => setView('runlist')}>PRINT RUN LIST</button>
              <button onClick={() => setShowPatchStrips(true)}>PATCH BAY STRIPS</button>
            </div>
          </div>
          <div className="dropdown" style={{ marginLeft: '8px' }}>
            <button className="btn btn-dark">REPORTS ▾</button>
            <div className="dropdown-content" style={{ minWidth: '230px' }}>
              <button onClick={() => setActiveReport('pull')}>CABLE PULL REPORT</button>
              <button onClick={() => setActiveReport('procurement')}>CABLE PROCUREMENT REPORT</button>
              <button onClick={() => setActiveReport('duplicates')}>SKIPPED DUPLICATES ({skippedDups.length})</button>
            </div>
          </div>
        </div>

        {/* Path Visualizer */}
        <div className="path-visualizer">
          <div className="path-node">
            <span className="node-label">Source</span>
            <span className="node-value">{selectedCable?.src_dev || "---"}</span>
          </div>
          <div className="path-line-container">
            <div className="path-line"></div>
            <span className="wire-badge">{selectedCable ? selectedCable.wireNumber : "---"}</span>
            <div className="path-line"></div>
          </div>
          <div className="path-node">
            <span className="node-label">Destination</span>
            <span className="node-value">{selectedCable?.dst_dev || "---"}</span>
          </div>
        </div>

        {/* Job title: stays on one line and truncates with "…" when the header is crowded (full text on hover). */}
        <div
          style={{ flex: 1, minWidth: '150px', textAlign: 'center', padding: '0 12px', whiteSpace: 'nowrap' }}
          title={[jobMeta.jobName, jobMeta.jobNumber && `#${jobMeta.jobNumber}`, jobMeta.pm && `PM: ${jobMeta.pm}`].filter(Boolean).join('  |  ')}
        >
          <h3 style={{ margin: 0, color: '#fff', overflow: 'hidden', textOverflow: 'ellipsis' }}>{jobMeta.jobName}</h3>
          {(jobMeta.jobNumber || jobMeta.pm) && (
            <div style={{ fontSize: '0.85rem', color: '#ccc', marginTop: '2px', overflow: 'hidden', textOverflow: 'ellipsis' }}>
              {jobMeta.jobNumber && <span>#{jobMeta.jobNumber}</span>}
              {jobMeta.jobNumber && jobMeta.pm && <span> | </span>}
              {jobMeta.pm && <span>PM: {jobMeta.pm}</span>}
            </div>
          )}
        </div>

        <div style={{ display: 'flex', gap: '8px', marginLeft: 'auto', alignItems: 'center', flexShrink: 0, whiteSpace: 'nowrap' }}>
          <button className="btn btn-dark" onClick={closeProject} title="Close this project and choose another (it's already saved)">Projects</button>
          {view === 'home' ? (
            <>
              <button className="btn btn-dark" onClick={handleUndo} disabled={history.length === 0}>Undo</button>
              <button className="btn btn-dark" onClick={handleRedo} disabled={future.length === 0}>Redo</button>
              <button className="btn btn-danger" onClick={handleDelete} disabled={!selectedCable}>Delete</button>
              <button className="btn btn-danger" onClick={handleClear} disabled={rowData.length === 0}>Clear</button>
              <button className="btn btn-primary" onClick={() => { saveHistory(); setRowData([{ wireNumber: `NEW-${rowData.length + 1}` }, ...rowData]); }}>+ Add</button>
              <button className="btn btn-success" onClick={handleSmartClone} disabled={!selectedCable}>Clone</button>
              <button className="btn btn-dark" onClick={() => fileRef.current?.click()}>Import</button>
              <button className="btn btn-dark" style={{background:'#6c757d', border:'none'}} onClick={handleExport}>Export</button>
            </>
          ) : (
            <button className="btn btn-primary" onClick={() => setView('home')}>Home</button>
          )}
          <input type="file" ref={fileRef} style={{display:'none'}} onChange={handleFileUpload} accept=".xlsx, .xls, .csv" />
        </div>
      </header>

      {view === 'home' ? (
        <div style={{ display: 'flex', height: 'calc(100vh - 70px)' }}> 
          <aside style={{ width: '280px', backgroundColor: 'white', borderRight: '1px solid #ddd', padding: '20px', overflowY: 'auto' }}>
            
            <div className="sidebar-section">
               <h4>SEARCH</h4>
               <input 
                  style={{padding: '8px', borderRadius: '4px', border: '1px solid #ccc', width: '100%', boxSizing: 'border-box'}} 
                  placeholder="Type to search..." 
                  value={searchText} 
                  onChange={e => setSearchText(e.target.value)}
               />
            </div>

            <div className="sidebar-section">
              <h4>Live Label Preview</h4>
              <div className="label-preview-container">
                {selectedCable ? (
                  <div className="printable-area" style={{border: 'none', fontSize: getDynamicFontSize(selectedCable)}}>
                    <div className="label-line">{buildLabelLine('A')}</div>
                    <div className="label-line">{buildLabelLine('B')}</div>
                    <div className="label-line">{buildLabelLine('A')}</div>
                    <div className="label-line">{buildLabelLine('B')}</div>
                  </div>
                ) : <div style={{color:'#aaa', textAlign: 'center'}}>Select a row...</div>}
              </div>
            </div>
            
            <div className="sidebar-section">
              <h4>Label Print Options</h4>
              <label className="checkbox-label"><input type="checkbox" checked={printLoc1} onChange={e => setPrintLoc1(e.target.checked)} /> Location 1</label>
              <label className="checkbox-label"><input type="checkbox" checked={printLoc2} onChange={e => setPrintLoc2(e.target.checked)} /> Location 2</label>
              <label className="checkbox-label"><input type="checkbox" checked={printPort} onChange={e => setPrintPort(e.target.checked)} /> Port</label>
            </div>
            <div className="sidebar-section">
              <h4>Show / Hide Columns</h4>
              <label className="checkbox-label" style={{fontWeight: 'bold', color: '#007bff'}}>
                <input type="checkbox" checked={isAllSelected} onChange={e => handleSelectAll(e.target.checked)} /> Select All
              </label>
              {[["Signal", showSignal, setShowSignal], ["Page", showDwg, setShowDwg], ["Loc 1", showLoc1, setShowLoc1], ["Loc 2", showLoc2, setShowLoc2], ["Conn", showConn, setShowConn], ["Port", showPort, setShowPort], ["Length", showLen, setShowLen], ["Cbl Type", showCblType, setShowCblType], ["Cbl Cat", showCblCat, setShowCblCat], ["Remarks", showRemarks, setShowRemarks], ["Tags", showTags, setShowTags], ["Modifier", showModifier, setShowModifier]].map(([label, val, set]: any) => (
                <label key={label} className="checkbox-label"><input type="checkbox" checked={val} onChange={e => set(e.target.checked)} /> {label}</label>
              ))}
            </div>
          </aside>
          <main style={{ flex: 1, padding: '10px' }}>
            <div className="ag-theme-balham" style={{ height: '100%', width: '100%' }}>
              <AgGridReact 
                ref={gridRef} rowData={rowData} columnDefs={colDefs} defaultColDef={{ editable: true, resizable: true, sortable: true }}
                isExternalFilterPresent={isExternalFilterPresent} doesExternalFilterPass={doesExternalFilterPass}
                onCellValueChanged={handleCellValueChanged}
                rowSelection="multiple" onRowSelected={(e) => { const s = e.api.getSelectedRows(); setSelectedCable(s.length > 0 ? s[0] : null); }} 
              />
            </div>
          </main>
        </div>
      ) : (
        <div style={{ display: 'flex', height: 'calc(100vh - 70px)', background: '#f8f9fa' }}>
          {/* ... Print View Sidebar (Unchanged) ... */}
          <aside style={{ width: '380px', background: '#fff', borderRight: '1px solid #ddd', padding: '25px', overflowY: 'auto' }}>
            <div className="sidebar-section">
              <h4>Records to Print</h4>
              <p style={{ fontSize: '0.85rem', margin: '0 0 10px', color: markedCount ? '#007bff' : '#444', fontWeight: markedCount ? 600 : 400 }}>
                {markedCount
                  ? `${markedCount} of ${rowData.length} records marked: only these will print.`
                  : `No records marked: all ${rowData.length} records will print.`}
              </p>
              <div style={{ display: 'flex', gap: '8px' }}>
                <button className="btn" onClick={() => setAllPrintMarks(true)} disabled={rowData.length === 0}>Mark all</button>
                <button className="btn" onClick={() => setAllPrintMarks(false)} disabled={markedCount === 0}>Clear marks</button>
              </div>
              <p style={{ fontSize: '0.75rem', color: '#888', margin: '8px 0 0' }}>Tick the PRT box next to a wire number on the home screen to choose labels.</p>
            </div>

            <div className="sidebar-section">
              <h4>Label Settings</h4>
              <div style={{ marginBottom: '15px' }}>
                <label style={{ fontSize: '0.8rem', color: '#666' }}>Label Stock</label>
                <select style={{ width: '100%', padding: '8px' }} value={labelStock} onChange={(e:any) => setLabelStock(e.target.value)}>
                  <option value="sheet">Self-Lam Sheet 8.5x11 (4x4, TAG10L-105)</option>
                  <option value="thermal">Thermal 2-Across Roll</option>
                </select>
              </div>
              <div style={{ marginBottom: '15px' }}>
                <label style={{ fontSize: '0.8rem', color: '#666' }}>Quantity per Record</label>
                <div style={{ display: 'flex', gap: '10px', marginTop: '5px' }}>
                  <button className={`btn ${qtyPerRecord === 1 ? 'btn-primary' : ''}`} onClick={() => setQtyPerRecord(1)}>1</button>
                  <button className={`btn ${qtyPerRecord === 2 ? 'btn-primary' : ''}`} onClick={() => setQtyPerRecord(2)}>2</button>
                </div>
              </div>
            </div>

            {labelStock === 'sheet' && (
              <div className="sidebar-section">
                <h4>Sheet Alignment (inches)</h4>
                {([['top', 'Top margin'], ['left', 'Left margin'], ['rowPitch', 'Row pitch (top to top)'], ['colPitch', 'Column pitch (left to left)']] as const).map(([key, label]) => (
                  <label key={key} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '0.8rem', color: '#666', marginBottom: '6px' }}>
                    {label}
                    <input type="number" step="0.01" value={sheetCal[key]} onChange={e => updateSheetCal(key, e.target.value)} style={{ width: '80px', padding: '4px' }} />
                  </label>
                ))}
                <button className="btn" style={{ marginTop: '4px' }} onClick={() => setSheetCal(DEFAULT_SHEET_CAL)}>Reset</button>
                <p style={{ fontSize: '0.75rem', color: '#666', marginTop: '10px' }}>Print a test page on plain paper at 100% scale (not "Fit to page") and hold it over a label sheet against a light to check alignment.</p>
              </div>
            )}

            {labelStock === 'sheet' && (
              <div className="sidebar-section">
                <h4>Sheet Mapping</h4>
                <p style={{ fontSize: '0.75rem', color: '#666', marginBottom: '10px' }}>Choose the first available label spot:</p>
                {/* Scaled portrait 8.5x11 map; positions follow the Sheet Alignment values. */}
                <div style={{ position: 'relative', width: `${8.5 * MAP_SCALE}px`, height: `${11 * MAP_SCALE}px`, margin: '0 auto', background: '#fff', border: '1px solid #999', boxShadow: '0 2px 6px rgba(0,0,0,0.15)', overflow: 'hidden' }}>
                  {Array.from({ length: SHEET_PER_PAGE }, (_, i) => {
                    const pos = i + 1;
                    const isStart = pos === startPos;
                    const isUsed = pos < startPos;
                    return (
                      <div
                        key={i}
                        onClick={() => setStartPos(pos)}
                        title={isUsed ? `Position ${pos} (already used)` : `Start at position ${pos}`}
                        style={{
                          position: 'absolute', cursor: 'pointer', boxSizing: 'border-box', overflow: 'hidden',
                          display: 'flex', flexDirection: 'column', borderRadius: '2px',
                          border: isStart ? '2px solid #0056b3' : '1px solid #bbb',
                          left: `${(sheetCal.left + (i % SHEET.cols) * sheetCal.colPitch) * MAP_SCALE}px`,
                          top: `${(sheetCal.top + Math.floor(i / SHEET.cols) * sheetCal.rowPitch) * MAP_SCALE}px`,
                          width: `${SHEET.labelW * MAP_SCALE}px`, height: `${SHEET.labelH * MAP_SCALE}px`,
                        }}
                      >
                        <div style={{
                          height: `${SHEET.printH * MAP_SCALE}px`, flex: 'none', display: 'flex', alignItems: 'center', justifyContent: 'center',
                          fontSize: '11px', fontWeight: 'bold', textDecoration: isUsed ? 'line-through' : 'none',
                          background: isStart ? '#007bff' : isUsed ? '#ddd' : '#fff',
                          color: isStart ? '#fff' : isUsed ? '#999' : '#555',
                        }}>
                          {pos}
                        </div>
                        <div style={{ flex: 1, background: isUsed ? '#eee' : 'repeating-linear-gradient(-45deg, #f7f7f7 0 4px, #e6e6e6 4px 5px)' }} />
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </aside>
          <main style={{ flex: 1, padding: '40px', display: 'flex', flexDirection: 'column', alignItems: 'center', overflowY: 'auto' }}>
            {/* ... Print Preview (Unchanged) ... */}
            {labelStock === 'thermal' ? (
              <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
                {/* First two rows of the actual print strip, in print order. */}
                {renderRoll(
                  printRows.length > 0
                    ? printRows.flatMap(row => Array<WireRecord>(qtyPerRecord).fill(row)).slice(0, 4)
                    : Array<WireRecord | null>(4).fill(null),
                  ["SIDE A", "SIDE B", "SIDE A", "SIDE B"],
                  1, // 1-2 labels -> one pair (unused slot blank); 3+ labels -> two rows
                )}
                <p style={{ fontWeight: 'bold', marginTop: '20px' }}>Thermal 2-Across Roll Preview (actual size): first 2 rows to print</p>
              </div>
            ) : (
              <div style={{ textAlign: 'center', display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
                <div style={{ marginBottom: '30px', boxShadow: '0 4px 10px rgba(0,0,0,0.1)' }}>
                  {renderSheetLabel(selectedCable, true, ["SIDE A", "SIDE B", "SIDE A", "SIDE B"])}
                </div>
                <p style={{fontWeight:'bold'}}>Self-Lam Sheet Preview (actual size): Starting at Position {startPos}</p>
              </div>
            )}
            <button className="btn btn-success" style={{ marginTop: '20px', width: '240px' }} onClick={() => setIsPreviewOpen(true)}>Generate Print File</button>
          </main>
        </div>
      )}
    </>
  );
}