/**
 * Tests for `src/cm6/glyph-layer.js` — the whitespace glyph overlay's
 * placement core.
 *
 * The core never does cell arithmetic: every box comes from the injected
 * `measure(pos, side)` (the view's own character coordinates). The tests
 * drive it with a small layout model whose characters have DIFFERENT
 * widths and whose lines WRAP — the two things the fixed-cell arithmetic
 * (`origin + offset × cellWidth`, one row per line) got wrong.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { glyphPlacements } from './glyph-layer.js';
import { whitespaceDecorationDescriptors } from './whitespace-decorations.js';

const SPACE = '\u00B7';
const TAB = '\u2192';
const NEWLINE = '\u21B5';

const LATIN = 8;
const WIDE = 13;
const ROW = 20;
const TEXT_HEIGHT = 17;
const ALL_ON = { spaces: true, tabs: true, newlines: true };

/**
 * A one-line layout model: every character gets a left edge, a width and a
 * visual row. CJK is `WIDE`, a tab runs to the next 4-cell stop, everything
 * else is `LATIN`; a character that would cross `wrapWidth` starts the next
 * row (a space at the row end hangs there with its natural width).
 * `measure(pos, side)` answers like the view: side > 0 is the left edge of
 * the character AFTER pos, side < 0 the right edge of the character BEFORE.
 */
function layoutOf(text, { lineFrom = 0, wrapWidth = Infinity, originLeft = 0, originTop = 0 } = {}) {
	const cells = [];
	let x = 0;
	let row = 0;
	for (const character of text) {
		let width = /[\u2e80-\u9fff\uff00-\uff60]/.test(character) ? WIDE : LATIN;
		if (character === '\t') width = 4 * LATIN - (x % (4 * LATIN));
		if (x + width > wrapWidth && x > 0 && character !== ' ') {
			x = 0;
			row += 1;
		}
		cells.push({ left: x, right: x + width, row });
		x += width;
	}
	const calls = [];
	const rect = (left, cellRow) => ({ left: originLeft + left, top: originTop + cellRow * ROW, bottom: originTop + cellRow * ROW + TEXT_HEIGHT });
	const measure = (pos, side) => {
		calls.push([pos, side]);
		const index = pos - lineFrom;
		if (index < 0 || index > cells.length) return null;
		if (cells.length === 0) return rect(0, 0);
		if (side > 0 && index < cells.length) return rect(cells[index].left, cells[index].row);
		const before = cells[Math.max(0, index - 1)];
		return index === 0 ? rect(before.left, before.row) : rect(before.right, before.row);
	};
	return { cells, measure, calls };
}

/** The placements for one line of a document, exactly as the shell asks for them. */
function placementsOf(text, options = {}) {
	const layout = layoutOf(text, options);
	const descriptors = whitespaceDecorationDescriptors({ text: options.hasBreak === true ? `${text}\n` : text, show: options.show || ALL_ON });
	const placements = glyphPlacements({ descriptors, lineFrom: options.lineFrom || 0, measure: layout.measure, cellWidth: LATIN });
	return { placements, layout };
}

test('a space is boxed on the character the view measured — not on offset × cell width', () => {
	// "- 日期：a b": the two CJK characters and the full-width colon are
	// WIDE, so the space at offset 6 sits at 2×8 + 3×13 + 8 = 63, where the
	// fixed-cell arithmetic answered 6 × 8 = 48.
	const { placements } = placementsOf('- 日期：a b');
	assert.deepEqual(
		placements.map((p) => [p.glyph, p.left, p.width]),
		[
			[SPACE, 8, LATIN],
			[SPACE, 63, LATIN],
		]
	);
});

test('boxes live in the coordinates measure answers in, with the row height the view reported', () => {
	const { placements } = placementsOf('a b', { originLeft: 30, originTop: 400 });
	assert.deepEqual(placements, [{ glyph: SPACE, left: 38, top: 400, width: LATIN, height: TEXT_HEIGHT }]);
});

test('a wrapped line: every glyph lands on the visual row its character is on', () => {
	// Wrap after 5 cells: "aaaa bbbb cc" → rows "aaaa ", "bbbb ", "cc".
	const { placements, layout } = placementsOf('aaaa bbbb cc', { wrapWidth: 5 * LATIN });
	assert.deepEqual(layout.cells.map((c) => c.row).join(''), '000001111122');
	assert.deepEqual(
		placements.map((p) => [p.left, p.top]),
		[
			[4 * LATIN, 0],
			[4 * LATIN, ROW],
		]
	);
});

test('a document offset is line-local offset + lineFrom', () => {
	const { placements, layout } = placementsOf('a b', { lineFrom: 500 });
	assert.equal(placements.length, 1);
	assert.ok(layout.calls.every(([pos]) => pos >= 500 && pos <= 503), 'every measurement asks about this line');
});

test('a run of spaces on one row is measured at its two ends and divided evenly', () => {
	const { placements, layout } = placementsOf('        x', { show: { spaces: true } });
	assert.equal(placements.length, 8);
	assert.deepEqual(placements.map((p) => p.left), [0, 8, 16, 24, 32, 40, 48, 56]);
	assert.ok(placements.every((p) => p.width === LATIN && p.top === 0));
	assert.deepEqual(layout.calls, [[0, 1], [8, -1]], 'eight spaces cost two measurements');
});

test('a run of spaces that wraps falls back to per-character measurement', () => {
	// "ab" + 6 spaces + "c", with the layout forced so that the run's third
	// space starts visual row 1: the two ends are on different rows, so the
	// even division would smear the glyphs across both.
	const layout = layoutOf('ab      c');
	for (let i = 4; i < layout.cells.length; i++) {
		layout.cells[i] = { left: (i - 4) * LATIN, right: (i - 3) * LATIN, row: 1 };
	}
	const descriptors = whitespaceDecorationDescriptors({ text: 'ab      c', show: { spaces: true } });
	const placements = glyphPlacements({ descriptors, lineFrom: 0, measure: layout.measure, cellWidth: LATIN });
	assert.deepEqual(
		placements.map((p) => [p.left, p.top]),
		[
			[16, 0],
			[24, 0],
			[0, ROW],
			[8, ROW],
			[16, ROW],
			[24, ROW],
		]
	);
});

test('a tab is as wide as the distance to the next character, whatever the cell count says', () => {
	// "日\tx": the tab starts at 13 and runs to the 32px stop — 19px, where
	// widthCols × cellWidth answered 2 × 8 = 16.
	const { placements } = placementsOf('日\tx', { show: { tabs: true } });
	assert.deepEqual(placements, [{ glyph: TAB, left: WIDE, top: 0, width: 4 * LATIN - WIDE, height: TEXT_HEIGHT }]);
});

test('a line with a following line gets its break glyph just past its last character', () => {
	const { placements } = placementsOf('ab', { hasBreak: true, show: { newlines: true } });
	assert.deepEqual(placements, [{ glyph: NEWLINE, left: 2 * LATIN, top: 0, width: LATIN, height: TEXT_HEIGHT }]);
});

test('the break glyph of a wrapped line sits at the end of its LAST visual row', () => {
	const { placements } = placementsOf('aaaa bbbb cc', { wrapWidth: 5 * LATIN, hasBreak: true, show: { newlines: true } });
	assert.deepEqual(placements.map((p) => [p.glyph, p.left, p.top]), [[NEWLINE, 2 * LATIN, 2 * ROW]]);
});

test('an empty line still shows its break glyph; the last line of the document shows none', () => {
	assert.deepEqual(placementsOf('', { hasBreak: true }).placements, [{ glyph: NEWLINE, left: 0, top: 0, width: LATIN, height: TEXT_HEIGHT }]);
	assert.deepEqual(placementsOf('ab').placements, []);
});

test('a space the browser collapsed to zero width keeps the fallback cell width', () => {
	const layout = layoutOf('a b');
	layout.cells[1] = { left: 8, right: 8, row: 0 };
	const descriptors = whitespaceDecorationDescriptors({ text: 'a b', show: { spaces: true } });
	const placements = glyphPlacements({ descriptors, lineFrom: 0, measure: layout.measure, cellWidth: LATIN });
	assert.deepEqual(placements.map((p) => [p.left, p.width]), [[8, LATIN]]);
});

test('positions the view cannot measure are skipped; unusable input yields no boxes', () => {
	const descriptors = whitespaceDecorationDescriptors({ text: 'a b c', show: { spaces: true } });
	const onlyFirst = (pos, side) => (pos <= 2 ? { left: side > 0 ? 8 : 16, top: 0, bottom: TEXT_HEIGHT } : null);
	assert.deepEqual(glyphPlacements({ descriptors, lineFrom: 0, measure: onlyFirst, cellWidth: LATIN }).map((p) => p.left), [8]);
	const throwing = () => {
		throw new Error('detached');
	};
	assert.deepEqual(glyphPlacements({ descriptors, lineFrom: 0, measure: throwing, cellWidth: LATIN }), []);
	const garbage = () => ({ left: NaN, top: 0, bottom: 1 });
	assert.deepEqual(glyphPlacements({ descriptors, lineFrom: 0, measure: garbage, cellWidth: LATIN }), []);
	assert.deepEqual(glyphPlacements({ descriptors, lineFrom: 0, cellWidth: LATIN }), []);
	assert.deepEqual(glyphPlacements({ descriptors: null, measure: onlyFirst }), []);
	assert.deepEqual(glyphPlacements(), []);
	assert.deepEqual(glyphPlacements(null), []);
});
