// Clicks for the "What's new" video, one function per scene id in scenes.json.
export default ({ page, wait, moveTo, click, hoverMenu, scrollBy, scrollGridX, data }) => ({
  async intro() {
    await page.mouse.move(800, 450);
    await wait(1200);
    await moveTo(page.getByText('CONNEKS Utility').first(), 1200);
  },
  async start() {
    await moveTo(page.getByRole('button', { name: /Lobby AV Refresh/ }), 2500);
    await click(page.getByRole('button', { name: 'Edit', exact: true }).nth(1), 3000);
    await click(page.getByRole('button', { name: 'Cancel', exact: true }), 600);
    await moveTo(page.getByRole('button', { name: /Open project file/ }), 1800);
    await moveTo(page.getByPlaceholder('e.g. Project-Alpha'), 1200);
  },
  async open() {
    await click(page.getByRole('button', { name: /Lobby AV Refresh/ }), 1500);
    await page.waitForSelector('.ag-row');
    await moveTo(page.locator('.ag-row[row-index="3"]').first(), 1000);
  },
  async grid() {
    await scrollGridX(1350, 1800);
    const cell = page.locator('.ag-center-cols-container .ag-row[row-index="0"] .ag-cell[col-id="cableCat"]');
    await moveTo(cell, 600);
    await cell.dblclick();
    await wait(900);
    // AG Grid's select editor opens closed; click its field to show the option list.
    const picker = page.locator('.ag-picker-field-wrapper').first();
    if (await moveTo(picker, 300)) await picker.click();
    await wait(900);
    const pull = page.locator('.ag-list-item, .ag-select-list-item, [role="option"]').filter({ hasText: /^\s*PULL\s*$/ }).first();
    if (await moveTo(pull, 500)) await pull.click();
    else { await page.keyboard.press('ArrowDown'); await page.keyboard.press('Enter'); }
    await wait(2000);
    await click(page.getByRole('button', { name: 'Undo' }), 1800);
    await scrollGridX(0, 1200);
  },
  async import() {
    const chooser = page.waitForEvent('filechooser');
    await click(page.getByRole('button', { name: 'Import' }), 200);
    await (await chooser).setFiles(data.importFile);
    await page.waitForSelector('.import-dialog');
    await wait(3500);
    await scrollBy('.import-body', 260, 2500);
    const logOption = page.getByLabel('Skip and add to duplicates report').first();
    await moveTo(logOption, 600);
    await logOption.check();
    await wait(2500);
    await scrollBy('.import-body', 420, 3000);
    await scrollBy('.import-body', 420, 3000);
    await click(page.getByRole('button', { name: 'Apply import' }), 1500);
  },
  async pull() {
    await hoverMenu('REPORTS ▾', 'CABLE PULL REPORT');
    await wait(3000);
    await scrollBy('.report-scroll', 380, 3500);
    await scrollBy('.report-scroll', 420, 3500);
    await scrollBy('.report-scroll', 420, 3000);
  },
  async procurement() {
    await click(page.getByRole('button', { name: 'Close', exact: true }), 600);
    await hoverMenu('REPORTS ▾', 'CABLE PROCUREMENT REPORT');
    await wait(2500);
    const spares = page.getByLabel('Spares %');
    await moveTo(spares, 400);
    await spares.fill('20');
    await wait(2000);
    await scrollBy('.report-scroll', 360, 3500);
    await scrollBy('.report-scroll', 420, 3500);
    await scrollBy('.report-scroll', 420, 3000);
  },
  async duplicates() {
    await click(page.getByRole('button', { name: 'Close', exact: true }), 600);
    await hoverMenu('REPORTS ▾', /SKIPPED DUPLICATES/);
    await wait(2500);
    await scrollBy('.report-scroll', 200, 2000);
  },
  async marks() {
    await click(page.getByRole('button', { name: 'Close', exact: true }), 800);
    for (const wire of ['V001', 'V002', 'V003']) {
      await click(page.getByLabel(`Print label for ${wire}`, { exact: true }).first(), 700);
    }
  },
  async sheet() {
    await hoverMenu('LABELS ▾', 'PRINT LABELS');
    await wait(1500);
    await moveTo(page.getByText(/records marked/), 1800);
    await click(page.getByTitle('Start at position 4'), 1500);
    await moveTo(page.getByText('Sheet Alignment (inches)'), 1500);
    await click(page.getByRole('button', { name: 'Generate Print File' }), 2000);
    await scrollBy('.preview-content', 300, 3000);
    await click(page.getByRole('button', { name: 'Cancel', exact: true }), 600);
  },
  async thermal() {
    const stock = page.locator('select').first();
    await moveTo(stock, 400);
    await stock.selectOption('thermal');
    await wait(3500);
    await click(page.getByRole('button', { name: 'Generate Print File' }), 2500);
    await scrollBy('.preview-content', 400, 3000);
    await click(page.getByRole('button', { name: 'Cancel', exact: true }), 600);
  },
  async outro() {
    await click(page.getByRole('button', { name: 'Home' }), 1500);
    await page.mouse.move(800, 500, { steps: 30 });
  },
});
