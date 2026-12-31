// Builds the demo data: three saved projects (seeded into the browser before recording)
// and a spreadsheet to import that contains planted duplicates.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

// The CommonJS build of xlsx has file writing built in for Node.
const XLSX = createRequire(import.meta.url)('xlsx');

const OUT = path.join(import.meta.dirname, 'out', 'data');
fs.mkdirSync(OUT, { recursive: true });

// Compact row builder: [wire, sig, A loc1, A loc2, A dev, A conn, A port, B loc1, B loc2, B dev, B conn, B port, len, type, cat, remarks]
const rec = ([wireNumber, signalType, src_loc1, src_loc2, src_dev, src_conn, src_port, dst_loc1, dst_loc2, dst_dev, dst_conn, dst_port, len, wireType, cableCat, remarks = '']) => ({
  wireNumber, signalType, src_dwg: 'AV-101', src_loc1, src_loc2, src_dev, src_conn, src_port,
  dst_dwg: 'AV-101', dst_loc1, dst_loc2, dst_dev, dst_conn, dst_port, len, wireType, cableCat, remarks,
});

const lobby = [
  ['V001', 'VID', 'LOBBY', 'TV REAR', 'LOB-MP-01', 'HDMI', 'OUT1', 'LOBBY', 'TV REAR', 'LOB-MON-01', 'HDMI', 'HDMI 1', '6FT', 'HDMI', 'PREM'],
  ['V002', 'VID', 'LOBBY', 'TV REAR', 'LOB-MP-02', 'HDMI', 'OUT1', 'LOBBY', 'TV REAR', 'LOB-MON-02', 'HDMI', 'HDMI 1', '6FT', 'HDMI', 'PREM'],
  ['V003', 'VID', 'LOBBY', 'TV REAR', 'LOB-MP-03', 'HDMI', 'OUT1', 'LOBBY', 'TV REAR', 'LOB-MON-03', 'HDMI', 'HDMI 1', '10FT', 'HDMI', 'PREM'],
  ['V004', 'VID', 'LOBBY', 'RECEPTION', 'LOB-PC-01', 'DP', 'DP OUT', 'LOBBY', 'RECEPTION', 'LOB-MON-04', 'DP', 'DP IN', '6FT', 'DISPLAYPORT', 'PREM'],
  ['V005', 'VID', 'RCK ROOM', 'RACK A', 'LOB-SW-01', 'RJ45', 'HDBT 1', 'LOBBY', 'TV WALL', 'LOB-RX-01', 'RJ45', 'HDBT IN', '120', 'CAT6A STP', 'PULL', 'HDBaseT'],
  ['V006', 'VID', 'RCK ROOM', 'RACK A', 'LOB-SW-01', 'RJ45', 'HDBT 2', 'LOBBY', 'TV WALL', 'LOB-RX-02', 'RJ45', 'HDBT IN', '135', 'CAT6A STP', 'PULL', 'HDBaseT'],
  ['V007', 'VID', 'LOBBY', 'TV REAR', 'LOB-MP-04', 'HDMI', 'OUT1', 'LOBBY', 'TV REAR', 'LOB-MON-05', 'HDMI', 'HDMI 1', '6FT', 'HDMI', ''],
  ['D001', 'DATA', 'LOBBY', 'TV REAR', 'LOB-MP-01', 'RJ45', 'ENET', 'RCK ROOM', 'RACK A', 'NWS-01', 'RJ45', '1', '95', 'CAT6', 'PULL'],
  ['D002', 'DATA', 'LOBBY', 'TV REAR', 'LOB-MP-02', 'RJ45', 'ENET', 'RCK ROOM', 'RACK A', 'NWS-01', 'RJ45', '2', '98', 'CAT6', 'PULL'],
  ['D003', 'DATA', 'LOBBY', 'TV REAR', 'LOB-MP-03', 'RJ45', 'ENET', 'RCK ROOM', 'RACK A', 'NWS-01', 'RJ45', '3', '102', 'CAT6', 'PULL'],
  ['D004', 'DATA', 'LOBBY', 'RECEPTION', 'LOB-PC-01', 'RJ45', 'ENET', 'RCK ROOM', 'RACK A', 'NWS-01', 'RJ45', '4', '140', 'CAT6', 'PULL'],
  ['D005', 'DATA', 'LOBBY', 'CEILING', 'LOB-AP-01', 'RJ45', 'POE', 'RCK ROOM', 'RACK A', 'NWS-01', 'RJ45', '5', '160', 'CAT6', 'PULL', 'Wireless AP'],
  ['D006', 'DATA', 'LOBBY', 'CEILING', 'LOB-CAM-01', 'RJ45', 'POE', 'RCK ROOM', 'RACK A', 'NWS-01', 'RJ45', '6', '175', 'CAT6', 'PULL', 'PTZ camera'],
  ['D007', 'DATA', 'LOBBY', 'RECEPTION', 'LOB-PC-01', 'USB-A', 'USB 1', 'LOBBY', 'RECEPTION', 'LOB-KB-01', 'USB-A', 'USB', '6FT', 'USB', 'PREM'],
  ['D008', 'DATA', 'LOBBY', 'RECEPTION', 'LOB-DOCK-01', 'USB-C', 'HOST', 'LOBBY', 'RECEPTION', 'LOB-PC-02', 'USB-C', 'USB-C', '3FT', 'USB-C', 'PREM'],
  ['D009', 'DATA', 'LOBBY', 'RECEPTION', 'LOB-TP-01', 'RJ45', 'POE', 'RCK ROOM', 'RACK A', 'NWS-01', 'RJ45', '7', 'TBD', 'CAT6', 'PULL', 'Touch panel'],
  ['A001', 'AUD', 'RCK ROOM', 'RACK A', 'LOB-AMP-01', 'PHX', 'OUT 1', 'LOBBY', 'CEILING', 'LOB-SPK-01', 'PHX', 'IN', '85', '16/2', 'PULL'],
  ['A002', 'AUD', 'RCK ROOM', 'RACK A', 'LOB-AMP-01', 'PHX', 'OUT 2', 'LOBBY', 'CEILING', 'LOB-SPK-02', 'PHX', 'IN', '92', '16/2', 'PULL'],
  ['A003', 'AUD', 'RCK ROOM', 'RACK A', 'LOB-AMP-01', 'PHX', 'OUT 3', 'LOBBY', 'CEILING', 'LOB-SPK-03', 'PHX', 'IN', '110', '16/2', 'PULL'],
  ['A004', 'AUD', 'RCK ROOM', 'RACK A', 'LOB-DSP-01', 'PHX', 'MIC 1', 'LOBBY', 'RECEPTION', 'LOB-MIC-01', 'XLR', 'OUT', '70', '22/2 SHLD', 'PULL'],
  ['C001', 'CTRL', 'RCK ROOM', 'RACK A', 'LOB-CTRL-01', 'DB9', 'COM 1', 'LOBBY', 'TV REAR', 'LOB-MON-01', 'DB9', 'RS232', '25FT', 'RS232', 'PREM'],
  ['C002', 'CTRL', 'RCK ROOM', 'RACK A', 'LOB-CTRL-01', '3.5MM', 'IR 1', 'LOBBY', 'TV REAR', 'LOB-MP-01', 'IR', 'IR IN', '10FT', 'IR EMITTER', 'PREM'],
  ['P001', 'POWER', 'RCK ROOM', 'RACK A', 'LOB-PDU-01', 'C13', 'OUTLET 1', 'RCK ROOM', 'RACK A', 'LOB-SW-01', 'C14', 'PWR', '6FT', 'IEC C13', 'PREM'],
  // Patch bay: cameras and sources land on PP-01 / PP-02. Some pass through a wall plate or floor box.
  ['V020', 'VID', 'LOBBY', 'CEILING', 'LOB-CAM-01', 'BNC', 'SDI OUT', 'LOBBY', 'CEILING', 'WP-101', 'BNC', '1', '15', '12G-SDI', 'PULL'],
  ['V021', 'VID', 'LOBBY', 'CEILING', 'WP-101', 'BNC', '1', 'RCK ROOM', 'RACK A', 'PP-01', 'BNC', '1', '150', '12G-SDI', 'PULL'],
  ['V022', 'VID', 'LOBBY', 'RECEPTION', 'LOB-CAM-02', 'BNC', 'SDI OUT', 'RCK ROOM', 'RACK A', 'PP-01', 'BNC', '2', '140', '12G-SDI', 'PULL'],
  ['V023', 'VID', 'RCK ROOM', 'RACK A', 'LOB-PLAYBACK-01', 'BNC', 'OUT A', 'RCK ROOM', 'RACK A', 'PP-01', 'BNC', '3', '3FT', '12G-SDI', 'PREM'],
  ['V024', 'VID', 'RCK ROOM', 'RACK A', 'LOB-GFX-01', 'BNC', 'SDI 1', 'RCK ROOM', 'RACK A', 'PP-01', 'BNC', '4', '3FT', '12G-SDI', 'PREM'],
  ['V025', 'VID', 'LOBBY', 'STAGE', 'LOB-CAM-03', 'BNC', 'SDI OUT', 'LOBBY', 'STAGE', 'FB-12', 'BNC', 'A', '12', '12G-SDI', 'PULL'],
  ['V026', 'VID', 'LOBBY', 'STAGE', 'FB-12', 'BNC', 'A', 'RCK ROOM', 'RACK A', 'PP-02', 'BNC', '1', '165', '12G-SDI', 'PULL'],
  ['V027', 'VID', 'RCK ROOM', 'RACK A', 'LOB-REC-01', 'BNC', 'PGM OUT', 'RCK ROOM', 'RACK A', 'PP-02', 'BNC', '2', '3FT', '12G-SDI', 'PREM'],
].map(rec).map(withTags('PHASE 1'));
// The reception camera gets a custom strip name.
lobby.find(r => r.wireNumber === 'V022').modifier = 'RECEPTION CAM';

// Tags: bundle by signal type, conduit for field-pulled runs, install phase.
function withTags(phase) {
  const bundles = { VID: 'BNDL-TV', DATA: 'BNDL-NET', AUD: 'BNDL-SPK', CTRL: 'BNDL-CTRL', POWER: 'BNDL-PWR' };
  return r => ({
    ...r,
    tag1: bundles[r.signalType] ?? '',
    tag2: r.cableCat === 'PULL' ? (r.dst_loc2 === 'CEILING' || r.src_loc2 === 'CEILING' ? 'C-14' : 'C-12') : '',
    tag3: phase,
  });
}

// Two smaller projects so the start screen has a realistic list.
const retag = (rows, from, to) => rows.map(r => JSON.parse(JSON.stringify(r).replaceAll(from, to)));
const conf = retag(lobby.slice(0, 14), 'LOB-', 'CR210-').map(r => ({ ...r, src_loc1: 'CONF 210', dst_loc1: r.dst_loc1 === 'LOBBY' ? 'CONF 210' : r.dst_loc1 }));
const training = [...retag(lobby, 'LOB-', 'TRN-'), ...retag(lobby.slice(7, 16), 'LOB-', 'TRN2-')]
  .map((r, i) => ({ ...r, wireNumber: `${r.wireNumber.slice(0, 1)}${String(i + 1).padStart(3, '0')}` }));

const project = (jobName, jobNumber, pm, pe, rows, savedAt) => ({ meta: { jobName, jobNumber, pm, pe }, rows, skipped: [], savedAt });
const projects = [
  project('Lobby AV Refresh', '200I-24-11870', 'J. Alvarez', 'K. Moreno', lobby, '2026-11-11T21:40:00.000Z'),
  project('Conference Room 210', '200I-24-11620', 'J. Alvarez', 'T. Nguyen', conf, '2026-11-10T16:05:00.000Z'),
  project('Training Center', '200I-24-11010', 'S. Patel', 'K. Moreno', training, '2026-11-04T19:30:00.000Z'),
];
fs.writeFileSync(path.join(OUT, 'projects.json'), JSON.stringify(projects));

// --- Spreadsheet to import (layout the importer reads: A = START/STOP, B..T = fields, J skipped) ---
const header = ['', 'WIRE#', 'SIG', 'PAGE#', 'LOC 1', 'LOC 2', 'DEVICE', 'CONNECTOR', 'PORT', '', 'PAGE#', 'LOC 1', 'LOC 2', 'DEVICE', 'CONNECTOR', 'PORT', 'LENGTH', 'CABLE TYPE', 'CAT', 'REMARKS', 'TAG 1', 'TAG 2', 'TAG 3'];
const toSheetRow = r => ['', r.wireNumber, r.signalType, r.src_dwg, r.src_loc1, r.src_loc2, r.src_dev, r.src_conn, r.src_port, '',
  r.dst_dwg, r.dst_loc1, r.dst_loc2, r.dst_dev, r.dst_conn, r.dst_port, r.len, r.wireType, r.cableCat, r.remarks, r.tag1, r.tag2, r.tag3];

const byWire = w => lobby.find(r => r.wireNumber === w);
const imported = [
  byWire('V001'),                                                      // identical record -> auto-skipped
  { ...byWire('V002'), len: '10FT', remarks: 'Longer run per RFI 12' }, // duplicate WIRE#, different data
  { ...byWire('V003'), wireNumber: 'V010' },                           // same path, different WIRE#
  { ...byWire('D003'), dst_port: '13' },                               // duplicate WIRE#, different port
  withTags('PHASE 2')(rec(['V011', 'VID', 'LOBBY', 'TV REAR', 'LOB-MP-05', 'HDMI', 'OUT1', 'LOBBY', 'TV REAR', 'LOB-MON-06', 'HDMI', 'HDMI 1', '6FT', 'HDMI', 'PREM'])),
  withTags('PHASE 2')(rec(['D010', 'DATA', 'LOBBY', 'TV REAR', 'LOB-MP-05', 'RJ45', 'ENET', 'RCK ROOM', 'RACK A', 'NWS-01', 'RJ45', '8', '105', 'CAT6', 'PULL'])),
  withTags('PHASE 2')(rec(['D011', 'DATA', 'LOBBY', 'CEILING', 'LOB-AP-02', 'RJ45', 'POE', 'RCK ROOM', 'RACK A', 'NWS-01', 'RJ45', '9', '180', 'CAT6', 'PULL', 'Wireless AP'])),
  withTags('PHASE 2')(rec(['A005', 'AUD', 'RCK ROOM', 'RACK A', 'LOB-AMP-01', 'PHX', 'OUT 4', 'LOBBY', 'CEILING', 'LOB-SPK-04', 'PHX', 'IN', '120', '16/2', 'PULL'])),
];
const aoa = [header, ['START'], ...imported.map(toSheetRow), ['STOP']];
const wb = XLSX.utils.book_new();
XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), 'Wire List');
XLSX.writeFile(wb, path.join(OUT, 'Lobby_AV_Phase2.xlsx'));

console.log(`demo data: ${projects.length} projects, ${imported.length} import rows -> ${OUT}`);
