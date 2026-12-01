/**
 * Task 8 guard tests — the CM6 view assembly's source-level contract.
 *
 * view.js requires CodeMirror and the DOM, so it is NOT importable under
 * node:test (the established discipline for React/CM6-requiring modules —
 * components.test.js / mode-code-highlight.test.js): every assertion here
 * reads the assembly's source text and pins the markers the plan's Review
 * Focuses demand, plus the R5-promised facade-symbol net (approved by the
 * controller as REQUIRED): every `cm6.<Symbol>` the assembly references
 * must exist in the vendored record, so a future vendor drift fails loudly
 * here instead of shipping a view built from undefined symbols.
 *
 * Guarded groups (task-8 brief Step 1):
 * - keymap red lines: no 'Mod-s'/'Mod-Shift-s'/'Mod-d'/'Mod-g', no
 *   stopPropagation, explicit Tab/Shift-Tab indent, history/default keymaps
 * - obligation wiring: updateListener → deps.onEdit/deps.onSelection (the
 *   SINGLE onEdit call site — Review Focus 3), passive scrollDOM listener →
 *   deps.onScroll
 * - named compartments: lineNumbers/activeLine/wrap/whitespace/ruler/
 *   scrollBeyond, each re-dispatched by reconfigure(nextPlan)
 * - handle: the five command methods; destroy calls view.destroy() ONLY
 *   (Review Focus 5)
 * - R6: token decoration consumes visibleTokenLineCeiling as an EXCLUSIVE
 *   bound behind the explicit degraded/idle flag gate, never indexing past
 *   session.lines
 * - decoration assembly: one ViewPlugin merges token/match/whitespace
 *   through one RangeSetBuilder; glyph widgets render glyphSvgShape SVG
 *   through the vendored WidgetType; the ruler rides the vendored layer()
 * - thin shell: pure static imports only, CM6 strictly via the factory
 *   parameter, decoration math stays in the injected deps, no YAGNI surface
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cm6BaseTheme } from './theme.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const VIEW_PATH = path.join(HERE, 'view.js');

/** The assembly's source — read lazily so each guard reports its own RED until view.js exists. */
function viewText() {
	return readFileSync(VIEW_PATH, 'utf8');
}

/* --------------------------------------------------- keymap red lines -- */

test('keymap red line: the self-managed combos never enter the CM6 keymap', () => {
	const text = viewText();
	for (const combo of ["'Mod-s'", "'Mod-Shift-s'", "'Mod-d'", "'Mod-g'"]) {
		assert.ok(!text.includes(combo), `view.js must not bind ${combo} — the framework root interceptor owns it`);
	}
	assert.ok(!text.includes('stopPropagation'), 'no stopPropagation anywhere — keydown must keep bubbling to the framework root');
});

test('no diagnostic surface ships: the view exposes no debug handle and materializes the document only in the edit report', () => {
	// The 1.0.0 selection-drift hunt left a `__dshEditorDebug` handle on
	// the host and on window, plus a per-transaction `doc.toString()`
	// stale-session comparison in tokenEntries. Both rested on a wrong
	// diagnosis (the real cause was the build's re-indent of the vendored
	// line-break literals — scripts/build.test.js pins that). Stale token
	// rows are already safe by construction: lineTokenDecorations clamps
	// every range into its line, so tokenEntries needs no whole-document
	// string per transaction.
	const text = viewText();
	assert.ok(!text.includes('__dshEditorDebug'), 'no debug handle on the host or on window');
	assert.ok(!/\bwindow\./.test(text), 'the assembly writes nothing onto window');
	const fnAt = text.indexOf('function tokenEntries(view)');
	assert.ok(fnAt !== -1, 'tokenEntries was found');
	const fn = text.slice(fnAt, text.indexOf('\n\t\t}', fnAt) + 5);
	assert.ok(!fn.includes('toString()'), 'tokenEntries never materializes the whole document');
});

test('keymap: exactly the Tab/Shift-Tab indent bindings plus the vendored history/default keymaps', () => {
	const text = viewText();
	assert.ok(text.includes("key: 'Tab'"), 'an explicit Tab indent binding exists');
	assert.ok(text.includes("key: 'Shift-Tab'"), 'an explicit Shift-Tab outdent binding exists');
	const literalBindings = (text.match(/key: '/g) || []).length;
	assert.equal(literalBindings, 2, `only the two indent bindings are literal (found ${literalBindings}) — history and editing keys come from the vendored keymaps`);
	assert.ok(text.includes('...cm6.historyKeymap'), 'the history keys are spread in');
	assert.ok(text.includes('...cm6.defaultKeymap'), 'the standard editing keys are spread in');
});

test('indent: tabs mode inserts a literal tab; auto/spaces indent through indentMore under indentUnit', () => {
	const text = viewText();
	assert.ok(text.includes("insert: '\\t'"), "tabs-mode Tab inserts a literal tab via an insertText-style transaction");
	assert.ok(text.includes('cm6.indentMore(view)'), 'auto/spaces Tab goes through indentMore');
	assert.ok(text.includes('cm6.indentLess(view)'), 'Shift+Tab goes through indentLess');
	assert.ok(text.includes('cm6.indentUnit.of('), 'indentUnit rides the plan indent slice');
});

test('Tab with a NON-EMPTY selection indents lines — never a destructive whole-range replace', () => {
	// The standard editor semantic: a non-empty selection indents the
	// selected lines; replacing the range with one literal '\t' would
	// delete the selected text.
	const text = viewText();
	const fnAt = text.indexOf('function tabIndent(view)');
	assert.ok(fnAt !== -1, 'the tabIndent handler was found');
	const fn = text.slice(fnAt, text.indexOf('\n\t\t}', fnAt) + 5);
	const emptyGuard = fn.indexOf('!view.state.selection.main.empty');
	const literalDispatch = fn.indexOf("insert: '\\t'");
	assert.ok(emptyGuard !== -1, 'the handler distinguishes collapsed vs non-empty selections');
	assert.ok(literalDispatch > emptyGuard, 'only the COLLAPSED-cursor path reaches the literal-tab insert');
	assert.ok(fn.indexOf('return cm6.indentMore(view)') < literalDispatch, 'a non-empty selection routes through indentMore before any literal insert');
});

/* --------------------------------------------- obligation wiring -- */

test('updateListener: docChanged reports edits and selectionSet reports normalized selections', () => {
	const text = viewText();
	assert.ok(text.includes('cm6.EditorView.updateListener.of'), 'the obligation listener is a CM6 updateListener');
	assert.ok(text.includes('docChanged'), 'the listener branches on docChanged');
	assert.ok(text.includes('selectionSet'), 'the listener branches on selectionSet');
	const onEditCalls = (text.match(/deps\.onEdit\(/g) || []).length;
	assert.equal(onEditCalls, 1, `deps.onEdit has exactly ONE call site — the updateListener docChanged branch (IME single-report pin; found ${onEditCalls})`);
	assert.ok(text.includes('deps.onSelection('), 'selection changes reach deps.onSelection');
});

test('scroll wiring: a passive scrollDOM listener reports {top, left}', () => {
	const text = viewText();
	assert.ok(text.includes("scrollDOM.addEventListener('scroll'"), 'the scrollDOM gets a scroll listener');
	assert.ok(text.includes('{ passive: true }'), 'the scroll listener is passive');
	assert.ok(text.includes('view.scrollDOM.scrollTop') && text.includes('view.scrollDOM.scrollLeft'), 'the report reads the scrollDOM offsets');
	assert.ok(text.includes('deps.onScroll('), 'scroll offsets reach deps.onScroll');
});

/* --------------------------------------------- named compartments -- */

test('named compartments: the six live-toggle families each own a Compartment', () => {
	const text = viewText();
	for (const family of ['lineNumbers', 'activeLine', 'wrap', 'whitespace', 'ruler', 'scrollBeyond']) {
		assert.ok(
			text.includes(`const ${family}Comp = new cm6.Compartment()`),
			`the ${family} family has a named Compartment`
		);
	}
});

test('reconfigure(nextPlan) re-dispatches every compartment so prop flips apply live', () => {
	const text = viewText();
	assert.ok(text.includes('function reconfigure(nextPlan)'), 'reconfigure(nextPlan) is the live-toggle entry point');
	for (const comp of ['lineNumbersComp', 'activeLineComp', 'wrapComp', 'whitespaceComp', 'rulerComp', 'scrollBeyondComp', 'indentComp']) {
		assert.ok(text.includes(`${comp}.reconfigure(`), `${comp} is re-dispatched by reconfigure`);
	}
});

/* ------------------------------------------------------ the handle -- */

test('handle.destroy is pure: only view.destroy(), no obligations, no writes', () => {
	const text = viewText();
	const start = text.indexOf('destroy() {');
	assert.ok(start !== -1, 'the handle owns a destroy method');
	const end = text.indexOf('},', start);
	assert.ok(end !== -1, 'the destroy method is delimited');
	const body = text.slice(start, end);
	assert.ok(body.includes('view.destroy()'), 'destroy calls view.destroy()');
	for (const banned of ['onEdit', 'onSelection', 'onScroll', 'setContent', 'mirrorMachineSelection', 'dispatch']) {
		assert.ok(!body.includes(banned), `destroy must not touch ${banned} (Review Focus 5 pin)`);
	}
});

test('handle surface: the five command methods with their pinned semantics', () => {
	const text = viewText();
	assert.ok(text.includes('applyInitialScroll(') && text.includes('scrollTo('), 'applyInitialScroll scrolls once');
	const nav = text.indexOf('navigateToLine(line)');
	assert.ok(nav !== -1, 'navigateToLine(line) exists');
	const navEnd = text.indexOf('},', nav);
	assert.ok(text.slice(nav, navEnd).includes('return true'), 'navigateToLine claims the navigation (returns true)');
	assert.ok(text.includes('cm6.EditorView.scrollIntoView('), 'navigation scrolls the target line in');
	assert.ok(text.includes('changes: { from: 0, to: view.state.doc.length'), 'setContent replaces the whole document');
	assert.ok(text.includes('mirrorMachineSelection('), 'mirrorMachineSelection dispatches the machine selection');
});

test('machine writes stay out of the undo history: both mirror dispatches annotate addToHistory(false) (M1)', () => {
	const text = viewText();
	const setContentAt = text.indexOf('setContent(text, selection) {');
	assert.ok(setContentAt !== -1, 'the setContent handle method was found');
	const setContent = text.slice(setContentAt, text.indexOf('\n\t\t\t},', setContentAt));
	assert.ok(
		setContent.includes('cm6.Transaction.addToHistory.of(false)'),
		'setContent dispatches outside the history — Ctrl+Z reverts a user edit, never a machine write'
	);
	const mirrorAt = text.indexOf('mirrorMachineSelection(selection) {');
	assert.ok(mirrorAt !== -1, 'the mirrorMachineSelection handle method was found');
	const mirror = text.slice(mirrorAt, text.indexOf('\n\t\t\t},', mirrorAt));
	assert.ok(
		mirror.includes('cm6.Transaction.addToHistory.of(false)'),
		'mirrorMachineSelection dispatches outside the history too'
	);
	const annotations = (text.match(/addToHistory\.of\(false\)/g) || []).length;
	assert.equal(
		annotations,
		2,
		`exactly the two machine-write dispatches carry the annotation (found ${annotations}) — user transactions keep their history`
	);
});

/* --------------------------------------- R6 progressive cutoff -- */

test('R6: token decorations consume the ceiling as an EXCLUSIVE bound behind the explicit flag gate', () => {
	const text = viewText();
	assert.ok(text.includes('visibleTokenLineCeiling('), 'the cutoff call pins the decoration line range');
	assert.ok(text.includes('line < ceiling'), 'the token loop treats the ceiling as exclusive — [fromLine, ceiling)');
	assert.ok(text.includes('session.degraded') && text.includes('session.idle'), 'degraded/idle sessions are gated explicitly before any token decoration work');
	assert.ok(text.includes('session.lines.length'), 'the token loop never indexes past session.lines (Task 5 handoff)');
});

/* ------------------------------------------ decoration assembly -- */

test('decoration assembly: token marks, match marks, active line, and the glyph layer each build their decoration family', () => {
	const text = viewText();
	assert.ok(text.includes('cm6.ViewPlugin.fromClass'), 'the decoration work lives in a ViewPlugin');
	assert.ok(text.includes('cm6.RangeSetBuilder'), 'token and match merge through one RangeSetBuilder');
	assert.ok(text.includes('cm6.layer('), 'the glyph layer is a cm6.layer extension');
	for (const family of ['cm6.Decoration.mark', 'cm6.Decoration.line', 'cm6.Decoration.set']) {
		assert.ok(text.includes(family), `${family} builds its decoration family`);
	}
	assert.ok(!text.includes('cm6.Decoration.widget'), 'no inline widgets — glyphs are painted by the layer, never inserted into the text flow');
	assert.ok(!text.includes('cm6.Decoration.replace'), 'no replace decorations — whitespace chars stay in the doc untouched');
});

test('whitespace glyphs paint via a cm6.layer with glyphSvgShape SVGs — never inline widgets (the DOM↔doc desync fix)', () => {
	const text = viewText();
	assert.ok(text.includes('dsh-editor-cm6-glyph-layer'), 'the glyph painting layer exists');
	assert.ok(!text.includes('GlyphWidget'), 'the inline GlyphWidget is gone — glyphs are painted, never inserted');
	assert.ok(!text.includes('cm6.WidgetType'), 'no vendored WidgetType usage — the layer paints overlays');
	assert.ok(text.includes('glyphSvgShape('), 'the SVG shapes come from the whitespace pure core');
	assert.ok(text.includes('viewBox'), 'the SVG spec geometry (viewBox) is honored');
});

/** The glyph layer extension's source, from its declaration to its closing brace. */
function glyphLayerText() {
	const text = viewText();
	const layerAt = text.indexOf('function glyphLayerExtension()');
	assert.ok(layerAt !== -1, 'the glyph layer extension was found');
	return text.slice(layerAt, text.indexOf('\n\t\t}\n', layerAt));
}

test('glyph sizing is mounted with the always-on shell theme — an unmounted theme left every glyph at 0×0', () => {
	// The layer rewrite kept the sizing rules in a `glyphTheme()` that no
	// compartment mounted any more: every glyph SVG rendered 0×0, so the
	// three whitespace switches painted 386 invisible nodes.
	const text = viewText();
	assert.ok(!text.includes('glyphTheme'), 'no separate glyph theme exists to forget to mount');
	const shellTheme = text.slice(text.indexOf('const SHELL_BASE_THEME'), text.indexOf('function svgAttributeName'));
	assert.ok(shellTheme.includes("'& .dsh-editor-cm6-glyph': {"), 'the glyph box rule lives in the shell base theme');
	const svgRuleAt = shellTheme.indexOf("'& .dsh-editor-cm6-glyph svg': {");
	assert.ok(svgRuleAt !== -1, 'the glyph SVG rule lives in the shell base theme');
	const svgRule = shellTheme.slice(svgRuleAt, shellTheme.indexOf('}', svgRuleAt));
	assert.ok(svgRule.includes("width: '1ch'") && svgRule.includes("height: '1ch'"), 'the SVG gets a real size');
	assert.ok(text.includes('cm6.EditorView.baseTheme(SHELL_BASE_THEME)'), 'the shell base theme is an unconditional extension');
});

test('glyph boxes come from the view’s measured character coordinates — never offset × cell width', () => {
	// `left = origin + offset × charWidth` on the line's first row is wrong
	// for every CJK character, bold run, tab and wrapped row before the
	// glyph. The layer asks the view where each character really is.
	const layer = glyphLayerText();
	assert.ok(layer.includes('view.coordsAtPos(pos, side)'), 'the measuring seam is the view’s own coordsAtPos');
	assert.ok(layer.includes('deps.glyphPlacements('), 'the placement math stays in the injected pure core');
	assert.ok(!/\.from \* \w+/.test(layer), 'no offset × cell-width arithmetic');
	assert.ok(!layer.includes('measureCharWidth('), 'no probe is mounted (a DOM write) inside the layer’s read phase');
	assert.ok(!layer.includes('measureTextOrigin('), 'no single text origin stands in for per-character positions');
});

test('a line with a following line carries its break into the whitespace scan (the ↵ glyph)', () => {
	// The scan is per line; a lone line's text never ends in a break, so
	// `showsNewlineGlyph` answered false for every line and ↵ never painted.
	const layer = glyphLayerText();
	assert.ok(layer.includes('line.number < doc.lines'), 'the layer knows whether a break follows the line');
	assert.ok(layer.includes('`${line.text}\\n`'), 'the break rides the scanned text');
});

test('the glyph layer re-marks on every update except a pure selection move', () => {
	// Token repaints are empty transactions (no doc/viewport/geometry flag)
	// but they change faces — and with them character positions.
	const layer = glyphLayerText();
	assert.ok(layer.includes('update.transactions.length > 0 && !update.selectionSet'), 'non-selection transactions (repaint ticks, reconfigures) re-mark');
	assert.ok(layer.includes('update.docChanged || update.viewportChanged || update.geometryChanged'), 'document, viewport and geometry changes re-mark');
});

test('every EditorView theme spec value is a style OBJECT, never a declaration string (the 1.0.0 mangling regression)', () => {
	// style-mod iterates spec values with for..in: a declaration STRING
	// explodes into `{0: d; 1: i; ...}` pseudo-properties — invalid CSS the
	// browser drops wholesale, leaving widgets unstyled (the glyph SVGs then
	// render at the 300×150 replaced-element default). The three theme spec
	// sites in view.js must map selectors to style OBJECTS.
	const text = viewText();
	for (const selector of [
		'& .dsh-editor-cm6-glyph',
		'& .dsh-editor-cm6-glyph svg',
		'& .cm-content',
		'& .dsh-editor-cm6-match-word',
		'& .dsh-editor-cm6-match-selection',
		'& .dsh-editor-cm6-ruler-line',
	]) {
		const specKey = `'${selector}':`;
		assert.ok(text.includes(`${specKey} {`), `the "${selector}" spec maps to a style OBJECT literal`);
		assert.ok(!text.includes(`${specKey} '`), `the "${selector}" spec must not map to a declaration STRING value`);
	}
	assert.ok(!/':\s*'[^']*: [^;']*/.test(text.slice(text.indexOf('SHELL_BASE_THEME'), text.indexOf('function svgAttributeName'))), 'the shell base theme carries no declaration-string values');
});

test('whitespace glyphs paint per visible line — never a whole-document materialization (I1)', () => {
	const text = viewText();
	assert.ok(text.includes('dsh-editor-cm6-glyph-layer'), 'the glyph painting layer exists');
	// The layer walks the document lines of the view's VIEWPORT (CM6's
	// own virtualization bounds the work) — never a whole-document toString.
	const layer = glyphLayerText();
	assert.ok(layer.includes('view.viewport.from') && layer.includes('view.viewport.to'), 'the layer walks the viewport span');
	assert.ok(layer.includes('doc.lineAt(pos)'), 'one document line at a time');
	assert.ok(!layer.includes('doc.toString()'), 'the glyph layer never materializes the whole document');
	assert.ok(!layer.includes('querySelectorAll'), 'the layer reads the document model, not the line DOM');
});

test('the character-cell measurer probes in the SAME font family the theme paints the code text with', () => {
	// The probe mounts on the host (outside .cm-editor), so it names its font
	// itself. A family that differs from the theme's measures another font's
	// cell and puts the ruler on the wrong column.
	const text = viewText();
	const family = cm6BaseTheme()['.cm-scroller'].fontFamily;
	assert.ok(text.includes(`font-family: ${family};`), `the probe declares the theme's family (${family})`);
	assert.ok(!text.includes('--dsw-font-mono'), 'the variable no host stylesheet defines is gone');
});

test('the ruler rides the vendored layer() primitive with the measured char width and its fallback', () => {
	const text = viewText();
	assert.ok(text.includes('cm6.layer('), 'the ruler is a cm6.layer extension (R8)');
	assert.ok(text.includes('measureCharWidth'), 'the hidden measurer measures the character cell');
	assert.ok(text.includes('13 * 0.6'), 'the measurer falls back to 13px × 0.6 when measurement fails');
	assert.ok(text.includes('deps.rulerGeometry('), 'the geometry itself stays in the injected dep');
});

test('the ruler origin is the TEXT start: the line box offset plus the line\'s own left padding', () => {
	// `.cm-line` carries a left padding (CodeMirror's base theme), so the
	// line box's left edge sits that far before the first character. The
	// shell hands both measurements to the geometry core; passing the box
	// edge alone put the guide one padding left of its column.
	const text = viewText();
	const layerAt = text.indexOf('function rulerLayerExtension(');
	assert.ok(layerAt !== -1, 'the ruler layer was found');
	const layer = text.slice(layerAt, text.indexOf('\n\t\t}\n', layerAt));
	assert.ok(layer.includes('gutterWidth: measureTextOrigin(view),'), 'the line box offset is measured');
	assert.ok(layer.includes('linePadding: measureLinePadding(view),'), 'the line padding is measured and passed to the geometry');
	const measureAt = text.indexOf('function measureLinePadding(');
	assert.ok(measureAt !== -1, 'the line padding measurer exists');
	const measure = text.slice(measureAt, text.indexOf('\n}\n', measureAt));
	assert.ok(measure.includes("querySelector('.cm-line')"), 'it reads a rendered line');
	assert.ok(measure.includes('getComputedStyle(line).paddingLeft'), 'it reads the padding the browser resolved — never a hard-coded 6');
	assert.ok(measure.includes('Number.isFinite(padding) ? padding : 0'), 'an unusable padding reads as 0');
});

test('match layers: per-layer dirty — a viewport change recomputes only a viewport-restricted layer (I2)', () => {
	const text = viewText();
	// The conservative viewport-restriction verdict: the core's return
	// carries the descriptor arrays only (its cap flags are internal),
	// so the shell infers the restriction from the cached result's own
	// geometry.
	assert.ok(text.includes('function viewportRestricted('), 'the viewport-restriction verdict helper exists');
	const verdictAt = text.indexOf('function viewportRestricted(');
	const verdict = text.slice(verdictAt, text.indexOf('\n}\n', verdictAt));
	assert.ok(
		verdict.includes('entries.length === 0'),
		'an empty cached result conservatively counts as viewport-restricted (never a skipped repaint)'
	);
	assert.ok(
		verdict.includes('entry.from < span.from || entry.to > span.to'),
		'a result reaching outside its span proves the layer ignored the viewport (doc-global, under cap)'
	);
	// The per-layer signature cache — the DOM seam's discipline: inputs
	// compared, not events.
	const updateAt = text.indexOf('update(update) {');
	assert.ok(updateAt !== -1, 'the decoration plugin update was found');
	const updateBody = text.slice(updateAt, text.indexOf('rebuildDecorations(update.view', updateAt));
	assert.ok(updateBody.includes('this.matchDoc !== doc'), 'the signature compares the doc identity');
	assert.ok(
		updateBody.includes('this.matchStart !== start') && updateBody.includes('this.matchEnd !== end'),
		'the signature compares the selection bounds'
	);
	assert.ok(
		updateBody.includes('viewportRestricted(this.matchWordEntries, this.matchWordSpan)'),
		'the word layer recomputes on a viewport change only when its cached result is viewport-restricted'
	);
	assert.ok(
		updateBody.includes('viewportRestricted(this.matchSelectionEntries, this.matchSelectionSpan)'),
		'the selection layer recomputes on a viewport change only when its cached result is viewport-restricted'
	);
	assert.ok(
		!updateBody.includes('update.viewportChanged ||'),
		'viewportChanged no longer dirties the match layers unconditionally — the per-scroll full-document rescan is gone'
	);
	// Per-layer core calls: each dirty layer scans alone.
	const matchAt = text.indexOf('function matchEntries(');
	assert.ok(matchAt !== -1, 'the match entry builder was found');
	const match = text.slice(matchAt, text.indexOf('\n\t\t}\n', matchAt));
	assert.ok(match.includes('selectionEnabled: false,'), 'the word layer call runs with the selection layer off (its scan is never paid)');
	assert.ok(match.includes('wordEnabled: false,'), 'the selection layer call runs with the word layer off');
	assert.ok(match.includes('plugin.matchWordSpan = span'), 'the word layer caches the viewport span its result was sliced to');
	assert.ok(match.includes('plugin.matchSelectionSpan = span'), 'the selection layer caches the viewport span its result was sliced to');
	assert.ok(match.includes('plugin.matchWordEntries = matchEntriesOf('), 'the word entries cache per layer');
	assert.ok(match.includes('plugin.matchSelectionEntries = matchEntriesOf('), 'the selection entries cache per layer');
});

test('decoration sources are injected deps, never re-implemented in the shell', () => {
	const text = viewText();
	for (const dep of [
		'deps.lineTokenDecorations(',
		'deps.matchDecorationDescriptors(',
		'deps.whitespaceDecorationDescriptors(',
		'deps.glyphPlacements(',
		'deps.rulerGeometry(',
		'deps.cm6BaseTheme(',
		'deps.activeLineRanges',
	]) {
		assert.ok(text.includes(dep), `${dep} is consumed`);
	}
	// The pure cores arrive as deps — their modules are never statically imported.
	assert.ok(!text.includes("from './highlight-adapter.js'"), 'the highlight adapter is not statically imported');
	assert.ok(!text.includes("from './whitespace-decorations.js'"), 'the whitespace core is not statically imported');
	assert.ok(!text.includes("from './glyph-layer.js'"), 'the glyph placement core is not statically imported');
	assert.ok(!text.includes("from './ruler-layer.js'"), 'the ruler core is not statically imported');
	assert.ok(!text.includes("from './theme.js'"), 'the theme core is not statically imported');
});

/* ------------------------------------------------ thin-shell pins -- */

test('view.js is a main-bundle module: three pure imports, CM6 strictly via the factory parameter', () => {
	const text = viewText();
	const imports = text.match(/^import .*$/gm) || [];
	assert.equal(imports.length, 3, `exactly the three pure imports are allowed (found ${imports.length})`);
	assert.ok(text.includes("import { visibleTokenLineCeiling } from './match-decorations.js'"), 'the R6 cutoff is a pure static import');
	assert.ok(text.includes("import { glyphSvgShape } from '../whitespace.js'"), 'the glyph SVG spec is a pure static import');
	assert.ok(text.includes("import { scrollBeyondPadding } from '../scroll-beyond.js'"), 'the scroll-beyond pad math is a pure static import');
	assert.ok(!text.includes('@codemirror/'), 'no static @codemirror import');
	assert.ok(!text.includes('vendor/cm6-core'), 'the vendored facade is never statically imported');
	assert.ok(text.includes('createCm6ViewFactory(cm6)'), 'the cm6 record arrives as the factory parameter');
	assert.ok(text.includes('createCm6View({ plan, deps, docText, host })'), 'the view factory signature matches the Task 9 seam');
});

test('scrollBeyond: the pad is measured from the PANE height, not the viewport height (fix round 1)', () => {
	const text = viewText();
	assert.ok(!text.includes('100vh'), 'the 100vh overshoot literal is gone');
	assert.ok(text.includes('--dsh-editor-cm6-scroll-past'), 'the pad rides the CSS custom property');
	assert.ok(text.includes('var(--dsh-editor-cm6-scroll-past, 19.5px)'), 'the scrollBeyond theme rule consumes the property with the 1.5em fallback');
	assert.ok(text.includes('view.scrollDOM.clientHeight'), 'the pad is measured from the scroller pane');
	assert.ok(text.includes('scrollBeyondPadding('), 'the pad math is the pure core (max(0, clientHeight − lineHeight)), not re-derived');
	assert.ok(text.includes('update.geometryChanged'), 'geometry changes re-measure the pad (the existing measure cycle)');
});

test('base extension set: the plan-pinned unconditional extensions and theme seams', () => {
	const text = viewText();
	for (const marker of [
		'cm6.drawSelection()',
		'cm6.dropCursor()',
		'cm6.rectangularSelection()',
		'cm6.crosshairCursor()',
		'cm6.history()',
		'cm6.lineNumbers()',
		'cm6.EditorView.lineWrapping',
		'cm6.EditorView.theme(',
		'cm6.EditorView.baseTheme(',
	]) {
		assert.ok(text.includes(marker), `${marker} is part of the base set`);
	}
});

test('YAGNI: no search/autocomplete/fold extensions, no localStorage persistence', () => {
	const text = viewText();
	for (const banned of [
		'localStorage',
		'foldGutter',
		'autocompletion',
		'highlightSelectionMatches',
		'bracketMatching',
		'indentOnInput',
		'syntaxHighlighting',
		'highlightActiveLineGutter',
	]) {
		assert.ok(!text.includes(banned), `${banned} is out of scope for the assembly`);
	}
});

/* -------------------------------------------- facade symbol net -- */

test('facade symbol net (R5 promise, controller-required): every cm6.<Symbol> in view.js exists in the vendored record', async () => {
	const { cm6 } = await import('../vendor/cm6-core.js');
	const text = viewText();
	const used = new Set();
	for (const match of text.matchAll(/\bcm6\.([A-Za-z_$][\w$]*)/g)) used.add(match[1]);
	assert.ok(used.size > 0, 'view.js actually consumes facade symbols');
	const vendored = new Set(Object.keys(cm6));
	assert.equal(vendored.size, 35, 'the vendored record carries the 35 whitelisted symbols');
	const missing = [...used].filter((name) => !vendored.has(name));
	assert.deepEqual(missing, [], `view.js references symbols missing from the vendored cm6 record: ${missing.join(', ')}`);
});
