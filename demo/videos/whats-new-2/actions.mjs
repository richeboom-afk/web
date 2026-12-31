// Clicks for the second "What's new" video, one function per scene id in scenes.json.
export default ({ page, wait, moveTo, click, hoverMenu, scrollBy, scrollGridX, highlight }) => {
  const show = async (locator, ms = 1800) => { await moveTo(locator, 200); await highlight(locator, ms); await wait(ms); };
  const search = page.getByPlaceholder('Type to search...');
  // Grid row index for a wire number (pinned wire column), so cells in other columns can be found.
  const rowIndex = async wire => page.locator('.ag-row').filter({ has: page.locator(`.ag-cell[col-id="wireNumber"]`, { hasText: new RegExp(`^\\s*${wire}\\s*$`) }) }).first().getAttribute('row-index');
  const cell = async (wire, col) => page.locator(`.ag-center-cols-container .ag-row[row-index="${await rowIndex(wire)}"] .ag-cell[col-id="${col}"]`).first();
  const paper = page.locator('.pb-setting select').nth(1);

  return {
    async intro() {
      await page.mouse.move(800, 450);
      await wait(800);
      await moveTo(page.getByText('CONNEKS Utility').first(), 1200);
    },
    async jobNumber() {
      const name = page.getByPlaceholder('e.g. Project-Alpha');
      await click(name, 200);
      await name.pressSequentially('Studio B Upgrade', { delay: 70 });
      await wait(500);
      const jn = page.getByPlaceholder('e.g. 200I-25-84663');
      await click(jn, 300);
      await jn.pressSequentially('200i25', { delay: 260 });
      await show(page.getByText(/Format: XXXX-YY-ZZZZZ/), 2500);
      await show(page.getByRole('button', { name: 'Create Project' }), 3500);
      await click(jn, 200);
      await jn.press('End');
      await jn.pressSequentially('84663', { delay: 260 });
      await wait(400);
      await show(page.getByRole('button', { name: 'Create Project' }), 1800);
      await name.fill(''); await jn.fill('');
    },
    async open() {
      await click(page.getByRole('button', { name: /Lobby AV Refresh/ }), 1300);
      await page.waitForSelector('.ag-row');
      await moveTo(search, 300);
      await search.click();
      await search.pressSequentially('PP-', { delay: 220 });
      await wait(1200);
      await show(page.locator('.ag-center-cols-container'), 2600);
    },
    async modifier() {
      await scrollGridX(99999, 1500);
      await show(page.locator('.ag-header-cell[col-id="modifier"]'), 1600);
      await show(await cell('V022', 'modifier'), 1500);
      const target = await cell('V024', 'modifier');
      await moveTo(target, 300);
      await target.dblclick();
      await wait(400);
      await page.keyboard.type('GRAPHICS', { delay: 110 });
      await page.keyboard.press('Enter');
      await wait(1500);
    },
    async menu() {
      await search.fill('');
      await page.keyboard.type(' '); await page.keyboard.press('Backspace');
      await scrollGridX(0, 800);
      await moveTo(page.getByRole('button', { name: 'LABELS ▾' }), 1800);
      await moveTo(page.getByRole('button', { name: 'PRINT LABELS' }), 700);
      await moveTo(page.getByRole('button', { name: 'PRINT RUN LIST' }), 700);
      await click(page.getByRole('button', { name: 'PATCH BAY STRIPS' }), 1200);
    },
    async strips() {
      // The 18 in sheet is wider than the recording, so zoom in on the start of the strips.
      await page.evaluate(() => { const p = document.querySelector('.pb-paper'); p.style.transition = 'zoom .6s'; p.style.zoom = '2.2'; document.querySelector('.pb-scroll').scrollTo({ left: 0, top: 0 }); });
      await wait(900);
      await show(page.locator('.pb-strip-row').first().locator('.pb-strip'), 2600);
      await show(page.locator('.pb-strip-row').first().locator('.pb-cell').nth(1), 2400);
      await show(page.locator('.pb-strip-row').nth(1).locator('.pb-strip-name'), 2000);
    },
    async check() {
      await page.evaluate(() => { document.querySelector('.pb-paper').style.zoom = ''; });
      await wait(300);
      await page.locator('.pb-check').evaluate(e => e.scrollIntoView({ behavior: 'smooth', block: 'start', inline: 'start' }));
      await wait(2200);
      await show(page.locator('.pb-check tbody tr').first(), 7500);
      await show(page.locator('.pb-check tbody tr').filter({ hasText: 'RECEPTION CAM' }).first(), 2200);
      await show(page.locator('.pb-check tbody tr').filter({ hasText: 'GRAPHICS' }).first(), 2200);
      await scrollBy('.pb-scroll', -2000, 1200);
    },
    async paper() {
      await show(paper, 1800);
      await paper.selectOption('letter-split');
      await wait(1200);
      await show(page.locator('.pb-pair').first(), 3800);
      await show(page.locator('.pb-strip-note').first(), 1800);
      await paper.selectOption('arch-b');
      await wait(800);
    },
    async save() {
      await show(page.getByRole('button', { name: 'Save PDF' }), 2400);
      await click(page.getByRole('button', { name: 'Save PDF' }), 1200);
      await show(page.locator('.pb-title'), 2800);
    },
    async outro() {
      await click(page.getByRole('button', { name: 'Close' }), 1000);
      await page.mouse.move(800, 500, { steps: 30 });
    },
  };
};
