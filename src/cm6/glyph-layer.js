/**
 * CM6 whitespace glyph overlay — the placement pure core.
 *
 * `glyphPlacements({ descriptors, lineFrom, measure, cellWidth })` turns one
 * line's whitespace descriptors (the `whitespaceDecorationDescriptors`
 * output for that line's text, offsets line-local) into the boxes the view
 * shell paints its overlay markers in: `{ glyph, left, top, width, height }`.
 *
 * The core does NO cell arithmetic. Where a character is on screen depends
 * on things only the browser knows — the real advance of every character
 * before it (CJK, bold faces, fallback fonts), tab stops, and which visual
 * row a wrapped line put it on — so every box comes from the injected
 * `measure(pos, side)`, the view's own character coordinates:
 *
 * - `measure(pos, 1)` answers the LEFT edge of the character after `pos`,
 * - `measure(pos, -1)` the RIGHT edge of the character before `pos`,
 *
 * each as `{ left, top, bottom }` in the coordinate space the shell paints
 * in, or `null` for a position it cannot measure (not rendered).
 *
 * Shapes:
 * - a space or a tab is boxed from its left edge to the next position's
 *   edge on the same visual row; when that distance is unusable (the
 *   browser hung a row-ending space at zero width, the next position is on
 *   another row) the box takes `cellWidth`;
 * - a RUN of consecutive spaces — indentation, mostly — is measured at its
 *   two ends only and divided evenly, as long as both ends are on one
 *   visual row (two measurements instead of one pair per space); a run that
 *   wraps falls back to per-character measurement;
 * - a line break glyph sits just past the line's last character, on the
 *   line's LAST visual row, `cellWidth` wide.
 *
 * A position that cannot be measured is skipped; unusable input (no
 * `measure`, non-array descriptors, a throwing or garbage-returning
 * `measure`) yields fewer boxes, never a throw and never a `NaN`.
 *
 * Zero CM6, zero DOM: the shell owns the measuring and the marker DOM.
 *
 * @module @dybai/dsh-editor/cm6/glyph-layer
 */

import { WHITESPACE_GLYPHS } from '../whitespace.js';

/** A finite number, or the fallback. */
function finiteOr(value, fallback) {
	return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

/** Whether two measured edges lie on the same visual row. */
function sameRow(a, b) {
	return Math.abs(a.top - b.top) < Math.max(1, (a.bottom - a.top) / 2);
}

/**
 * The overlay boxes for one line's whitespace glyphs. See the module doc.
 * @param {any} [input] - the line's descriptors and the measuring seam.
 * @param {any} [input.descriptors] - `whitespaceDecorationDescriptors`
 *   output for this line's text, in ascending line-local offsets.
 * @param {any} [input.lineFrom] - the line's start as a document offset.
 * @param {any} [input.measure] - `(pos, side) => { left, top, bottom } | null`.
 * @param {any} [input.cellWidth] - one character cell in px: the width of a
 *   box whose own width cannot be measured.
 * @returns {Array<{ glyph: string, left: number, top: number, width: number, height: number }>}
 *   the boxes, in descriptor order.
 */
export function glyphPlacements(input = {}) {
	const source = input !== null && typeof input === 'object' ? input : {};
	const boxes = [];
	if (!Array.isArray(source.descriptors) || typeof source.measure !== 'function') return boxes;
	const descriptors = source.descriptors.filter(
		(d) => d !== null && typeof d === 'object' && typeof d.glyph === 'string' && Number.isInteger(d.from) && d.from >= 0
	);
	const lineFrom = Math.max(0, Math.floor(finiteOr(source.lineFrom, 0)));
	const cellWidth = Math.max(0, finiteOr(source.cellWidth, 0));

	/** One measured edge, or null when the view cannot answer usably. */
	function edge(pos, side) {
		let rect;
		try {
			rect = source.measure(pos, side);
		} catch {
			return null;
		}
		if (rect === null || typeof rect !== 'object') return null;
		if (!Number.isFinite(rect.left) || !Number.isFinite(rect.top) || !Number.isFinite(rect.bottom)) return null;
		return rect;
	}

	function push(glyph, left, row, width) {
		boxes.push({ glyph, left, top: row.top, width, height: Math.max(0, row.bottom - row.top) });
	}

	/** A glyph standing on ONE document character (a space, a tab, a CR). */
	function placeCharacter(glyph, pos) {
		const start = edge(pos, 1);
		if (start === null) return;
		const end = edge(pos + 1, -1);
		const measured = end !== null && sameRow(start, end) && end.left > start.left;
		push(glyph, start.left, start, measured ? end.left - start.left : cellWidth);
	}

	let index = 0;
	while (index < descriptors.length) {
		const descriptor = descriptors[index];
		const pos = lineFrom + descriptor.from;
		if (descriptor.glyph === WHITESPACE_GLYPHS.newline) {
			// The break itself has no character box: stand just past the
			// line's last character, on the row that character is on.
			const at = edge(pos, -1);
			if (at !== null) push(descriptor.glyph, at.left, at, cellWidth);
			index += 1;
			continue;
		}
		if (descriptor.glyph !== WHITESPACE_GLYPHS.space) {
			placeCharacter(descriptor.glyph, pos);
			index += 1;
			continue;
		}
		let last = index;
		while (
			last + 1 < descriptors.length &&
			descriptors[last + 1].glyph === WHITESPACE_GLYPHS.space &&
			descriptors[last + 1].from === descriptors[last].from + 1
		) {
			last += 1;
		}
		const count = last - index + 1;
		const start = count > 1 ? edge(pos, 1) : null;
		const end = count > 1 ? edge(pos + count, -1) : null;
		if (start !== null && end !== null && sameRow(start, end) && end.left > start.left) {
			const width = (end.left - start.left) / count;
			for (let step = 0; step < count; step++) push(descriptor.glyph, start.left + step * width, start, width);
		} else {
			for (let step = 0; step < count; step++) placeCharacter(descriptor.glyph, pos + step);
		}
		index = last + 1;
	}
	return boxes;
}
