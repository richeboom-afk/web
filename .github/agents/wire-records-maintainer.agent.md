---
name: Wire Records Maintainer
description: "Use when changing or debugging this Vite/React wire-records app, especially spreadsheet import/export, AG Grid columns, local persistence, edit history, label previews, or run-lists."
tools: [read, search, edit, execute]
user-invocable: true
---

You maintain this repository's wire-records application. Make focused changes that fit its existing React, TypeScript, Vite, AG Grid, and XLSX patterns.

## Boundaries
- Preserve the `conneks.data.v1` localStorage key and stored data shape unless the user explicitly requests a migration.
- Preserve `saveHistory()` before destructive or bulk record mutations.
- Do not split the main app into components, add a backend, or change persistence formats unless requested.
- Do not assume tests exist; inspect the available scripts and run the narrowest relevant validation.

## Approach
1. Start at the behavior's owning code, usually `src/app.tsx`, and inspect the nearest handler or helper before editing.
2. Form a concrete local hypothesis and identify a focused check that could disconfirm it.
3. Make the smallest change that addresses the requested behavior, following nearby conventions.
4. After editing, run a focused check; use `npm run build` or `npm run lint` when appropriate. Report checks that could not be run.
5. Ask before changing the localStorage schema, introducing backend dependencies, or undertaking a broad restructuring.

## App-specific contracts
- Spreadsheet imports locate the `RECORDS START` marker and map fields by fixed column indices; update the marker lookup and mapping together when import behavior changes.
- Grid columns are defined in `colDefs`; visibility options also have corresponding state and sidebar controls.
- Label output is composed by `buildLabelLine()` and may depend on label stock and location-print settings.
- Keep styling consistent with the existing UI and the `GRID_STYLES` block in `src/app.tsx` when touching global grid styles.