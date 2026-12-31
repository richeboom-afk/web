// Clicks for the interface tour, one function per scene id in scenes.json.
export default ({ page, wait, moveTo, click, scrollGridX, highlight }) => {
  const header = (name) => page.locator('.ag-header-cell').filter({ hasText: new RegExp(`^\\s*${name}\\s*$`) }).first();
  const group = (name) => page.locator('.ag-header-group-cell').filter({ hasText: name }).first();
  const cell = (row, col) => page.locator(`.ag-row[row-index="${row}"] .ag-cell[col-id="${col}"]`).first();
  const button = (name) => page.getByRole('button', { name, exact: true });
  const search = page.getByPlaceholder('Type to search...');

  // Point at something: glide over, then outline it.
  const show = async (locator, ms = 1800) => { await moveTo(locator, 200); await highlight(locator, ms); await wait(ms); };

  return {
    async intro() {
      await page.mouse.move(800, 450);
      await wait(800);
      await click(page.getByRole('button', { name: /Lobby AV Refresh/ }), 1200);
      await page.waitForSelector('.ag-row');
    },
    async layout() {
      await show(page.locator('header'), 2600);
      await show(page.locator('aside').first(), 2600);
      await show(page.locator('.ag-root-wrapper').first(), 2600);
    },
    async rows() {
      await show(page.locator('.ag-row[row-index="2"]').first(), 2200);
      await show(header('WIRE#'), 1800);
      await show(header('PRT'), 1800);
      await show(header('SIG'), 1600);
    },
    async sides() {
      await show(group('A SIDE'), 2400);
      await show(group('B SIDE'), 2400);
      for (const name of ['PAGE#', 'LOC 1', 'LOC 2', 'DEVICE', 'CONN', 'PORT']) await show(header(name), 1100);
    },
    async gray() {
      for (const col of ['wireNumber', 'src_loc1', 'src_loc2', 'src_dev', 'src_port']) await show(cell(4, col), 1100);
      await click(cell(4, 'src_conn'), 900);
      await show(page.getByText('Live Label Preview'), 400);
      await show(page.locator('.label-preview-container'), 4000);
    },
    async details() {
      await scrollGridX(1400, 1600);
      await show(header('LEN'), 2600);
      await show(header('CBL TYPE'), 2600);
      await show(header('CBL CAT'), 3000);
    },
    async tags() {
      await show(header('RMRKS'), 2000);
      for (const name of ['TAG 1', 'TAG 2', 'TAG 3']) await show(header(name), 1500);
      await show(cell(11, 'tag2'), 1500);
    },
    async search() {
      await scrollGridX(0, 800);
      await moveTo(search, 300);
      await search.click();
      await search.pressSequentially('C-14', { delay: 160 });
      await wait(3500);
      await search.fill('');
      await search.pressSequentially('LOB-SPK*', { delay: 140 });
      await wait(3000);
      await search.fill('');
      await page.keyboard.type(' ');
      await page.keyboard.press('Backspace');
      await wait(800);
    },
    async printOptions() {
      await click(cell(0, 'src_dev'), 800);
      await show(page.getByText('Label Print Options'), 1200);
      const loc2 = page.getByLabel('Location 2', { exact: true });
      await click(loc2, 1500);
      await show(page.locator('.label-preview-container'), 2000);
      await click(loc2, 1500);
    },
    async columns() {
      await show(page.getByText('Show / Hide Columns'), 1000);
      for (const name of ['Page', 'Conn', 'Remarks']) await click(page.getByLabel(name, { exact: true }), 700);
      await wait(1200);
      await click(page.getByLabel('Select All', { exact: true }), 1500);
    },
    async headerInfo() {
      await show(page.getByRole('button', { name: 'LABELS ▾' }), 1800);
      await show(page.getByRole('button', { name: 'REPORTS ▾' }), 1800);
      await show(page.locator('.path-visualizer'), 3800);
      await show(page.locator('header h3').first(), 2400);
    },
    async headerButtons() {
      for (const [name, ms] of [['Projects', 1600], ['Undo', 900], ['Redo', 1300], ['Delete', 1200], ['Clear', 1300], ['+ Add', 1300], ['Clone', 2600], ['Import', 1500], ['Export', 1500]]) {
        await show(button(name), ms);
      }
    },
    async editing() {
      await scrollGridX(1400, 1000);
      const remarks = cell(1, 'remarks');
      await moveTo(remarks, 300);
      await remarks.dblclick();
      await wait(500);
      await page.keyboard.type('Verify length', { delay: 90 });
      await wait(500);
      await page.keyboard.press('Enter');
      await wait(1500);
      await show(cell(1, 'cableCat'), 1500);
    },
    async outro() {
      await scrollGridX(0, 1200);
      await page.mouse.move(800, 500, { steps: 30 });
    },
  };
};
