/**
 * CM6 view assembly (Task 8) — the thin shell that turns a resolved
 * extension plan plus injected deps into a mounted CodeMirror 6 editor.
 *
 * This module is a MAIN-BUNDLE module: CodeMirror symbols arrive ONLY as
 * the factory parameter (`createCm6ViewFactory(cm6)` — the vendored record
 * the Task 1 loader resolves from the chunk), while the two pure helpers
 * it needs statically (the R6 line ceiling and the glyph SVG spec) are
 * plain main-bundle imports. Every piece of decoration MATH stays in the
 * injected deps (the Task 4–7 pure cores); this shell only calls them,
 * converts their plain descriptors into CodeMirror decorations, and wires
 * the mode obligations:
 *
 * - `resolveExtensionPlan` (view-plan.js) normalizes the props; the plan
 *   slices drive six named Compartments (lineNumbers / activeLine / wrap /
 *   whitespace / ruler / scrollBeyond, plus indentUnit) that
 *   `reconfigure(nextPlan)` re-dispatches so preference flips apply live.
 * - One ViewPlugin merges the token / match / whitespace layers through one
 *   RangeSetBuilder (token ink < match washes < whitespace glyphs at equal
 *   positions); a second, compartment-mounted plugin paints the active-line
 *   line decorations from the pluggable `deps.activeLineRanges()` snapshot.
 * - The ruler rides the vendored layer() primitive, positioned by
 *   `deps.rulerGeometry` over a once-measured character cell.
 * - Edits and selections are reported ONLY from the updateListener (the
 *   docChanged branch is the single onEdit call site — IME composition goes
 *   through CodeMirror's own input pipeline), scroll offsets from a passive
 *   scrollDOM listener; the handle maps the framework's commands
 *   (initial scroll, line navigation, machine content/selection mirrors)
 *   onto transactions, and `destroy()` does nothing but `view.destroy()`.
 * - The keymap binds ONLY Tab/Shift-Tab indentation plus the vendored
 *   history/default keymaps; the framework's self-managed combos stay
 *   unbound and nothing ever stops keydown propagation, so those combos
 *   keep bubbling to the root interceptor.
 *
 * An assembly that throws is contained by the Task 9 component's
 * plain-text degradation path.
 *
 * @module @dybai/dsh-editor/cm6/view
 */

import { visibleTokenLineCeiling } from './match-decorations.js';
import { glyphSvgShape } from '../whitespace.js';
import { scrollBeyondPadding } from '../scroll-beyond.js';

/** Character-cell fallback when the hidden measurer cannot measure (13px × 0.6). */
const FALLBACK_CHAR_WIDTH = 13 * 0.6;

/** Line-box fallback at the content metrics when the view cannot answer (13px × 1.5). */
const FALLBACK_LINE_HEIGHT = 19.5;

/** The CSS custom property carrying the scroll-past-end pad. */
const SCROLL_PAST_VAR = '--dsh-editor-cm6-scroll-past';

/** Whitespace glyph widget box class (geometry via the glyph theme below). */
const GLYPH_CLASS = 'dsh-editor-cm6-glyph';

/** Word-layer match wash class (label-primary 9%, the DOM layer's ratio). */
const MATCH_WORD_CLASS = 'dsh-editor-cm6-match-word';

/** Selection-layer match wash class (brand-primary 18%). */
const MATCH_SELECTION_CLASS = 'dsh-editor-cm6-match-selection';

/** Ruler guide-line class (1px, border-l1, drawn by the layer marker). */
const RULER_LINE_CLASS = 'dsh-editor-cm6-ruler-line';

/** The SVG namespace the glyph widgets build their ink in. */
const SVG_NAMESPACE = 'http://www.w3.org/2000/svg';

/** The shell's own always-on styles: the match washes and the ruler ink.
 * Spec values are nested style OBJECTS — declaration STRINGS explode into
 * invalid CSS under style-mod's for..in (the theme.js spec-format red line). */
const SHELL_BASE_THEME = {
	'& .dsh-editor-cm6-glyph-layer': { pointerEvents: 'none' },
	'& .dsh-editor-cm6-match-word': { background: 'color-mix(in srgb, var(--dsw-alias-label-primary) 9%, transparent)' },
	'& .dsh-editor-cm6-match-selection': { background: 'color-mix(in srgb, var(--dsw-alias-brand-primary) 18%, transparent)' },
	'& .dsh-editor-cm6-ruler-line': { background: 'var(--dsw-alias-border-l1)', pointerEvents: 'none' },
};

/** Kebab-case a shape-spec attribute key (strokeWidth → stroke-width). */
function svgAttributeName(key) {
	return key.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
}

/** Build the SVG element tree from a glyphSvgShape spec, in `doc`. */
function buildGlyphSvg(doc, shape) {
	const svg = doc.createElementNS(SVG_NAMESPACE, 'svg');
	svg.setAttribute('viewBox', shape.viewBox);
	svg.setAttribute('aria-hidden', 'true');
	for (const element of shape.elements) {
		const node = doc.createElementNS(SVG_NAMESPACE, element.tag);
		for (const [attribute, value] of Object.entries(element)) {
			if (attribute === 'tag') continue;
			node.setAttribute(svgAttributeName(attribute), String(value));
		}
		svg.appendChild(node);
	}
	return svg;
}

/** Measure one character cell via a hidden probe mounted in `host` once. */
function measureCharWidth(host) {
	try {
		if (host === null || typeof host !== 'object' || host.ownerDocument === null || typeof host.ownerDocument !== 'object') {
			return FALLBACK_CHAR_WIDTH;
		}
		const doc = host.ownerDocument;
		const probe = doc.createElement('span');
		probe.textContent = '0000000000';
		probe.style.cssText = 'position: absolute; visibility: hidden; white-space: pre; font-family: var(--dsw-font-mono, ui-monospace, monospace); font-size: 13px;';
		host.appendChild(probe);
		const width = probe.getBoundingClientRect().width / 10;
		host.removeChild(probe);
		return Number.isFinite(width) && width > 0 ? width : FALLBACK_CHAR_WIDTH;
	} catch {
		return FALLBACK_CHAR_WIDTH;
	}
}

/** The text origin's offset from the scroller's scroll origin (gutter + padding). */
function measureTextOrigin(view) {
	try {
		const line = view.contentDOM.querySelector('.cm-line');
		if (line === null) return 0;
		const scroller = view.scrollDOM;
		const origin = line.getBoundingClientRect().left - scroller.getBoundingClientRect().left + scroller.scrollLeft;
		return Number.isFinite(origin) ? origin : 0;
	} catch {
		return 0;
	}
}

/**
 * Sync the scroll-past-end pad from the PANE's real height: the pad is
 * `scrollBeyondPadding(clientHeight, lineHeight)` — the pure core behind
 * the DOM layer's `clientHeight − lineHeight` — written as the CSS custom
 * property the scrollBeyond theme rule consumes, so the last line can rise
 * to the pane top without the viewport-height overshoot a static rule
 * would have. A value-diff short-circuits the write; an unmeasurable pane
 * (clientHeight 0) keeps the rule's fallback instead of pinning 0.
 */
function syncScrollBeyondPad(view) {
	try {
		const clientHeight = view.scrollDOM.clientHeight;
		if (clientHeight <= 0) return;
		const lineHeight = Number.isFinite(view.defaultLineHeight) && view.defaultLineHeight > 0 ? view.defaultLineHeight : FALLBACK_LINE_HEIGHT;
		const pad = scrollBeyondPadding(clientHeight, lineHeight);
		if (view.dom.style.getPropertyValue(SCROLL_PAST_VAR) === `${pad}px`) return;
		view.dom.style.setProperty(SCROLL_PAST_VAR, `${pad}px`);
	} catch {
		// Unmeasurable (detached or hidden) — the theme rule's fallback stands.
	}
}

/** The indent unit string for one plan indent slice (tabs, or N spaces). */
function indentUnitOf(indent) {
	if (indent.mode === 'tabs') return '\t';
	const width = Number.isInteger(indent.width) && indent.width > 0 ? indent.width : 4;
	return ' '.repeat(width);
}

/**
 * The whitespace scan window: the viewport's lines widened by 2 rows on
 * each side, clamped into the document — the DOM layer's own windowing
 * convention (its `visibleWindow` margin, components.js ~404-411). The
 * window, not the document, is what the whitespace scan covers; the
 * margin keeps fast scrolling painting a buffer around the visible
 * region so the boundary lines never show un-glyphed mid-scroll.
 * @param {object} view - the editor view.
 * @returns {{ first: number, last: number }} the 1-based inclusive line
 *   range the scan covers.
 */
function whitespaceWindow(view) {
	const doc = view.state.doc;
	const first = Math.max(1, doc.lineAt(view.viewport.from).number - 2);
	const last = Math.min(doc.lines, doc.lineAt(view.viewport.to).number + 2);
	return { first, last };
}

/** Builder feed order: position, then side, then end, then layer tie-break. */
function byPosition(a, b) {
	return a.from - b.from || a.deco.startSide - b.deco.startSide || a.to - b.to || a.layer - b.layer;
}

/** Map one match layer's descriptors to builder entries under its mark. */
function matchEntriesOf(descriptors, mark) {
	const entries = [];
	if (!Array.isArray(descriptors)) return entries;
	for (const descriptor of descriptors) {
		entries.push({ layer: 1, deco: mark, from: descriptor.from, to: descriptor.to });
	}
	return entries;
}

/**
 * Whether a match layer's cached entries read as viewport-RESTRICTED —
 * the conservative half of the per-layer dirty decision (I2). The pure
 * core's return carries the descriptor arrays only; its per-layer cap
 * flags are internal, so the shell infers the restriction from the
 * cached result's own geometry: the core's viewport fallback produces
 * exactly the entries inside the viewport span it was handed, so a
 * non-empty result reaching OUTSIDE its span proves the layer ignored
 * the viewport (an under-cap, doc-global result), while a result
 * contained in the span — or an EMPTY one, which is ambiguous (an
 * over-cap layer with no viewport hits, or a layer with no matches at
 * all) — conservatively counts as viewport-restricted and recomputes on
 * viewport changes: the pre-fix behavior, never a skipped repaint.
 * @param {any} entries - the layer's cached entries.
 * @param {any} span - `{ from, to }` document offsets of the viewport
 *   span the cached result was computed against.
 * @returns {boolean} true when the layer must treat viewport changes as
 *   input changes.
 */
function viewportRestricted(entries, span) {
	if (!Array.isArray(entries) || entries.length === 0) return true;
	if (span === null || typeof span !== 'object') return true;
	for (const entry of entries) {
		if (entry.from < span.from || entry.to > span.to) return false;
	}
	return true;
}

/** A caret offset clamped into [0, length]. */
function clampOffset(value, length) {
	const offset = typeof value === 'number' && Number.isFinite(value) ? Math.floor(value) : 0;
	return Math.max(0, Math.min(offset, length));
}

/** The normalized machine-facing selection shape for one view state. */
function normalizedSelection(view) {
	const range = view.state.selection.main;
	const start = Math.min(range.from, range.to);
	const end = Math.max(range.from, range.to);
	const doc = view.state.doc;
	return {
		start,
		end,
		lineStart: doc.lineAt(start).number,
		lineEnd: doc.lineAt(end).number,
		text: start === end ? null : doc.sliceString(start, end),
	};
}

/**
 * Mint the view factory for one vendored CM6 record (per chunk activation).
 * Everything the assembly touches lives behind the parameter — this module
 * never imports the facade or any package directly.
 * @param {object} cm6 - the vendored 35-symbol whitelist record.
 * @returns {(options: { plan: object, deps: object, docText: string, host: object }) =>
 *   { view: object, reconfigure: (nextPlan: object) => void, handle: object }} the view factory.
 */
export function createCm6ViewFactory(cm6) {
	// Mark decorations are immutable and reusable — one shared instance per class.
	const wordMark = cm6.Decoration.mark({ class: MATCH_WORD_CLASS });
	const selectionMark = cm6.Decoration.mark({ class: MATCH_SELECTION_CLASS });
	const activeLineMark = cm6.Decoration.line({ class: 'cm-activeLine' });

	/** One token descriptor's attrs as a mark decoration. */
	function markOf(attrs) {
		const spec = { class: attrs.class };
		if (attrs.style !== undefined) spec.attributes = { style: attrs.style };
		return cm6.Decoration.mark(spec);
	}

	/**
	 * The whitespace glyph layer marker: an absolutely-positioned span
	 * painted OVER the whitespace position (never inserted into the text
	 * flow). Carries the glyph char and the optional advance width for
	 * tab/CR replaces. Drawn by the glyph layer's marker system.
	 */
	class GlyphPaintMarker {
		constructor(ownerDoc, glyph, left, top, widthPx) {
			this.ownerDoc = ownerDoc;
			this.glyph = glyph;
			this.left = left;
			this.top = top;
			this.widthPx = widthPx;
			this.shape = glyphSvgShape(glyph);
		}

		eq(other) {
			return other instanceof GlyphPaintMarker && other.glyph === this.glyph && other.left === this.left && other.top === this.top && other.widthPx === this.widthPx;
		}

		draw() {
			const dom = this.ownerDoc.createElement('span');
			dom.className = GLYPH_CLASS;
			// Inline styles (not theme-scoped): the glyph layer div is a
			// sibling of the content div (outside .cm-editor), so the
			// glyphTheme's `& .dsh-editor-cm6-glyph` scoped selector does
			// NOT reach it. pointer-events:none is critical — without it
			// the browser's hit-testing targets the paint spans during
			// click/drag, and posAtCoords maps the wrong positions.
			dom.style.cssText = 'position: absolute; opacity: 0.25; color: var(--dsw-alias-label-primary); pointer-events: none;';
			dom.style.left = this.left + 'px';
			dom.style.top = this.top + 'px';
			if (this.widthPx !== null && this.widthPx !== undefined) dom.style.width = this.widthPx + 'px';
			if (this.shape !== null) {
				const svg = buildGlyphSvg(this.ownerDoc, this.shape);
				const centered = this.widthPx !== null && this.widthPx !== undefined;
				svg.style.left = centered ? '50%' : '0';
				svg.style.top = '0';
				svg.style.transform = `translate(${centered ? '-50%' : '0'}, calc(-50% - ${this.shape.yCenterEm}em))`;
				dom.appendChild(svg);
			} else {
				dom.textContent = this.glyph;
			}
			return dom;
		}

		update(dom, oldMarker) {
			if (!oldMarker.eq(this)) return false;
			this.place(dom);
			return true;
		}

		place(dom) {
			dom.style.left = this.left + 'px';
			dom.style.top = this.top + 'px';
			if (this.widthPx !== null && this.widthPx !== undefined) dom.style.width = this.widthPx + 'px';
		}
	}

	/** The ruler guide-line layer marker: a 1px vertical line at a fixed x. */
	class RulerMarker {
		constructor(doc, x, height) {
			this.doc = doc;
			this.x = x;
			this.height = height;
		}

		eq(other) {
			return other instanceof RulerMarker && other.x === this.x && other.height === this.height;
		}

		draw() {
			const dom = this.doc.createElement('div');
			dom.className = RULER_LINE_CLASS;
			this.place(dom);
			return dom;
		}

		update(dom) {
			this.place(dom);
			return true;
		}

		place(dom) {
			dom.style.cssText = `left: ${this.x}px; top: 0px; width: 1px; height: ${this.height}px;`;
		}
	}

	/**
	 * Build the mounted editor for one mode instance.
	 * @param {object} options - `plan` (the resolveExtensionPlan output),
	 * `deps` (the Task 9 seam), `docText` (the initial document), `host`
	 * (the mount element).
	 */
	function createCm6View({ plan, deps, docText, host }) {
		let currentPlan = plan;
		const charWidth = measureCharWidth(host);

		const lineNumbersComp = new cm6.Compartment();
		const activeLineComp = new cm6.Compartment();
		const wrapComp = new cm6.Compartment();
		const whitespaceComp = new cm6.Compartment();
		const rulerComp = new cm6.Compartment();
		const scrollBeyondComp = new cm6.Compartment();
		// indentUnit is not one of the six named families but still plan-live.
		const indentComp = new cm6.Compartment();

		function anyWhitespace(slice) {
			return slice.spaces === true || slice.tabs === true || slice.newlines === true;
		}

		/** The glyph box geometry (mirrors the DOM layer's proven shapes). */
		function glyphTheme() {
			return cm6.EditorView.theme({
				'& .dsh-editor-cm6-glyph': {
					display: 'inline-block',
					width: 0,
					height: 0,
					position: 'relative',
					opacity: 0.25,
					color: 'var(--dsw-alias-label-primary)',
					pointerEvents: 'none',
				},
				'& .dsh-editor-cm6-glyph svg': { position: 'absolute', width: '1ch', height: '1ch', overflow: 'visible' },
			});
		}

		/** Scroll-beyond padding: the last line can reach the pane top. */
		function scrollBeyondTheme() {
			return cm6.EditorView.theme({
				'& .cm-content': { paddingBottom: 'var(--dsh-editor-cm6-scroll-past, 19.5px)' },
			});
		}

		/** The ruler as a layer over the content, driven by the pure geometry. */
		function rulerLayerExtension() {
			return cm6.layer({
				above: true,
				class: 'dsh-editor-cm6-ruler-layer',
				// Re-mark on geometry/doc/viewport/focus changes — never on
				// selection-only updates (the markers read live layout;
				// per-selection reads mid-measure forced the visible
				// one-row content jump on each selection). eq() keeps the
				// DOM untouched between equal re-marks.
				update: (update) => update.docChanged || update.viewportChanged || update.geometryChanged || update.focusChanged,
				markers: (view) => {
					const geometry = deps.rulerGeometry({
						enabled: currentPlan.ruler.enabled === true,
						column: currentPlan.ruler.column,
						charWidth,
						gutterWidth: measureTextOrigin(view),
						viewportWidth: view.scrollDOM.clientWidth,
					});
					if (geometry === null) return [];
					return [new RulerMarker(view.dom.ownerDocument, geometry.x, view.contentHeight)];
				},
			});
		}

		/** Token decorations for the visible window, gated by the session. */
		function tokenEntries(view) {
			const session = deps.session;
			if (session === null || typeof session !== 'object') return [];
			// R6 flag gate FIRST: degraded/idle sessions release nothing at all.
			if (session.degraded === true || session.idle === true) return [];
			if (Array.isArray(session.lines) !== true || session.lines.length === 0) return [];
			const doc = view.state.doc;
			// THE STALE-SESSION GUARD (the reload-mix root): the session is
			// the ENGINE's tokenization of a PREVIOUS text. After a doc
			// change (a machine write, a reload) the transaction rebuilds
			// decorations BEFORE feedSession catches up — building mark
			// ranges from the stale line model against the NEW doc produced
			// out-of-range ranges, the RangeSetBuilder threw INSIDE the
			// mirror's dispatch, the transaction died, and the machine
			// write was silently lost (polluted content survived every
			// 重新加载). A stale session releases nothing; the progressive
			// repaint rebuilds the tokens when the fresh session arrives.
			if (typeof session.text === 'string' && session.text !== doc.toString()) return [];
			const fromLine = doc.lineAt(view.viewport.from).number - 1;
			// R6: the ceiling is consumed EXCLUSIVELY — decorate [fromLine, ceiling).
			// lastLine is the viewport's exclusive line end, so a fully-tokenized
			// session releases every visible line while a progressive one still
			// stops at progressLine (the count of tokenized lines).
			const lastLine = doc.lineAt(view.viewport.to).number;
			// Task 5 handoff: never index past session.lines — a null row inside
			// bounds is the not-yet-tokenized sentinel and is skipped, not crashed.
			const ceiling = Math.min(visibleTokenLineCeiling(session, fromLine, lastLine), session.lines.length, doc.lines);
			const entries = [];
			for (let line = fromLine; line < ceiling; line++) {
				const row = session.lines[line];
				if (row === null || row === undefined) continue;
				const docLine = doc.line(line + 1);
				for (const descriptor of deps.lineTokenDecorations(row, docLine.from, docLine.text)) {
					const attrs = descriptor.attrs;
					if ((attrs.class === '' || attrs.class === undefined) && attrs.style === undefined) continue;
					entries.push({ layer: 0, deco: markOf(attrs), from: descriptor.from, to: descriptor.to });
				}
			}
			return entries;
		}

		/**
		 * The two match washes for the current text, selection and viewport —
		 * refreshed PER LAYER (I2): each dirty layer gets its own core call
		 * with the other layer's switch off (computeMatchHighlights skips a
		 * disabled layer's scan), so a dirty word layer never pays the
		 * selection layer's scan and vice versa. Each layer's entries AND
		 * the viewport span they were computed against cache on the plugin:
		 * the span is what the next viewport-only update reads to tell a
		 * viewport-restricted result (an over-cap layer's fallback slices
		 * exactly that span) from a doc-global one (an under-cap layer
		 * ignores the viewport).
		 */
		function matchEntries(view, plugin, refresh) {
			const switches = currentPlan.matchHighlight;
			if (switches.selection !== true && switches.word !== true) {
				plugin.matchWordEntries = [];
				plugin.matchSelectionEntries = [];
				return [];
			}
			const doc = view.state.doc;
			const range = view.state.selection.main;
			const selection = { start: Math.min(range.from, range.to), end: Math.max(range.from, range.to) };
			const viewport = {
				fromLine: doc.lineAt(view.viewport.from).number - 1,
				toLine: doc.lineAt(view.viewport.to).number - 1,
			};
			const text = doc.toString();
			// The document-offset span the core's viewport fallback slices
			// for this viewport. The shell's own fromLine/toLine are
			// doc-derived (valid line indices), so the core's defensive
			// clamp is the identity on them — no clamp math is mirrored.
			const span = { from: doc.line(viewport.fromLine + 1).from, to: doc.line(viewport.toLine + 1).to };
			if (refresh.word) {
				const layers = deps.matchDecorationDescriptors({
					text,
					selection,
					viewport,
					selectionEnabled: false,
					wordEnabled: switches.word === true,
				});
				plugin.matchWordEntries = matchEntriesOf(layers.word, wordMark);
				plugin.matchWordSpan = span;
			}
			if (refresh.selection) {
				const layers = deps.matchDecorationDescriptors({
					text,
					selection,
					viewport,
					selectionEnabled: switches.selection === true,
					wordEnabled: false,
				});
				plugin.matchSelectionEntries = matchEntriesOf(layers.selection, selectionMark);
				plugin.matchSelectionSpan = span;
			}
			return [...plugin.matchWordEntries, ...plugin.matchSelectionEntries];
		}

		/**
		 * The whitespace glyph painting layer (replaces the old inline-widget
		 * approach): glyphs are ABSOLUTE-POSITIONED OVERLAYS painted over
		 * the whitespace characters — the whitespace chars stay in the doc
		 * untouched, no glyph DOM ever enters the text flow, and the
		 * DOM↔doc desync class is structurally impossible. The layer
		 * iterates the visible .cm-line divs (which CM6 keeps in sync with
		 * the viewport), computes the glyph positions per line via the
		 * pure core + the live char measurements, and returns the paint
		 * markers.
		 */
		function glyphLayerExtension() {
			return cm6.layer({
				above: true,
				class: 'dsh-editor-cm6-glyph-layer',
				// Re-mark only on geometry/doc/viewport/focus changes — never
				// on selection-only updates. The markers read live layout
				// (getBoundingClientRect per visible line); running that
				// during every selection update forced synchronous layouts
				// between CM6's DOM mutation and its scroll compensation,
				// which surfaced as a visible one-row content jump on each
				// selection ("文字跟着动"). Glyphs don't depend on the
				// selection, so selection-only updates skip the re-mark.
				update: (update) => update.docChanged || update.viewportChanged || update.geometryChanged || update.focusChanged,
				markers: (view) => {
					const show = currentPlan.whitespace;
					if (anyWhitespace(show) !== true) return [];
					const cw = measureCharWidth(view.dom);
					const originLeft = measureTextOrigin(view);
					const ownerDoc = view.dom.ownerDocument;
					const out = [];
					const lineDivs = view.contentDOM.querySelectorAll('.cm-line');
					lineDivs.forEach((div) => {
						let pos;
						try { pos = view.posAtDOM(div, 0); } catch { return; }
						const lineObj = view.state.doc.lineAt(pos);
						const descriptors = deps.whitespaceDecorationDescriptors({ text: lineObj.text, show });
						const lineTop = div.getBoundingClientRect().top - view.scrollDOM.getBoundingClientRect().top + view.scrollDOM.scrollTop;
						for (const d of descriptors) {
							const left = originLeft + d.from * cw;
							const widthPx = d.widthCols !== undefined ? d.widthCols * cw : null;
							out.push(new GlyphPaintMarker(ownerDoc, d.glyph, left, lineTop, widthPx));
						}
					});
					return out;
				},
			});
		}

		/** The merged token/match decoration plugin (whitespace moved to the glyph layer). */
		const decorationPlugin = cm6.ViewPlugin.fromClass(
			class {
				constructor(view) {
					this.matchEntries = [];
					this.matchWordEntries = [];
					this.matchSelectionEntries = [];
					this.matchWordSpan = null;
					this.matchSelectionSpan = null;
					this.matchDoc = null;
					this.matchStart = -1;
					this.matchEnd = -1;
					this.matchWordKey = null;
					this.matchSelectionKey = null;
					this.decorations = this.rebuildDecorations(view, { word: true, selection: true });
				}

				update(update) {
					try {
						this.updateInner(update);
					} catch (error) {
						console.error('[dsh-editor-cm6 decoration update threw]', error);
						host.__dshEditorDebug.lastPluginError = String((error && error.stack) || error);
						throw error;
					}
				}

				updateInner(update) {
					// Pane resizes ride the existing measure cycle: a geometry change
					// re-syncs the scroll-past-end pad before the decorations rebuild.
					if (update.geometryChanged) syncScrollBeyondPad(update.view);
					const doc = update.view.state.doc;
					const range = update.view.state.selection.main;
					const start = Math.min(range.from, range.to);
					const end = Math.max(range.from, range.to);
					const inputsMoved = this.matchDoc !== doc || this.matchStart !== start || this.matchEnd !== end;
					const wordKey = currentPlan.matchHighlight.word === true;
					const selectionKey = currentPlan.matchHighlight.selection === true;
					const refresh = {
						word:
							inputsMoved ||
							this.matchWordKey !== wordKey ||
							(update.viewportChanged && viewportRestricted(this.matchWordEntries, this.matchWordSpan)),
						selection:
							inputsMoved ||
							this.matchSelectionKey !== selectionKey ||
							(update.viewportChanged && viewportRestricted(this.matchSelectionEntries, this.matchSelectionSpan)),
					};
					this.matchDoc = doc;
					this.matchStart = start;
					this.matchEnd = end;
					this.matchWordKey = wordKey;
					this.matchSelectionKey = selectionKey;
					this.decorations = this.rebuildDecorations(update.view, refresh);
				}

				rebuildDecorations(view, refresh) {
					const entries = [];
					for (const entry of tokenEntries(view)) entries.push(entry);
					if (refresh.word || refresh.selection) {
						this.matchEntries = matchEntries(view, this, refresh);
					}
					for (const entry of this.matchEntries) entries.push(entry);
					entries.sort(byPosition);
					const builder = new cm6.RangeSetBuilder();
					for (const entry of entries) builder.add(entry.from, entry.to, entry.deco);
					return builder.finish();
				}
			},
			{ decorations: (plugin) => plugin.decorations }
		);

		/** The active-line plugin: line decorations from the pluggable source. */
		const activeLinePlugin = cm6.ViewPlugin.fromClass(
			class {
				constructor(view) {
					this.decorations = this.rebuild(view);
				}

				update(update) {
					this.decorations = this.rebuild(update.view);
				}

				rebuild(view) {
					// The component's hook carries the selection snapshot; no hook →
					// no line decorations (the default derives from nothing).
					if (typeof deps.activeLineRanges !== 'function') return cm6.Decoration.none;
					const ranges = [];
					for (const range of deps.activeLineRanges()) {
						if (range === null || typeof range !== 'object') continue;
						const from = clampOffset(range.from, view.state.doc.length);
						ranges.push(activeLineMark.range(view.state.doc.lineAt(from).from));
					}
					return cm6.Decoration.set(ranges, true);
				}
			},
			{ decorations: (plugin) => plugin.decorations }
		);

		/** Tab per the plan: a literal tab in tabs mode, indentMore otherwise. */
		function tabIndent(view) {
			const indent = currentPlan.indent;
			if (indent.mode === 'tabs') {
				// A NON-EMPTY selection indents the selected lines (the
				// standard editor semantic). The old whole-range '\t'
				// replace DELETED the selected text — during the broken-era
				// selection desync each Tab press destroyed a wrong range
				// and the destroyed text never came back: the polluted
				// drafts this fix exists to prevent.
				if (!view.state.selection.main.empty) return cm6.indentMore(view);
				// A collapsed cursor: a literal tab through an
				// insertText-style transaction; the selection maps through
				// the change and lands after the byte.
				view.dispatch({
					changes: view.state.selection.ranges.map((range) => ({ from: range.from, to: range.to, insert: '\t' })),
				});
				return true;
			}
			return cm6.indentMore(view);
		}

		// The obligation listener: edits and selections are reported ONLY here
		// (the docChanged branch is the single onEdit call site).
		const reportChanges = cm6.EditorView.updateListener.of((update) => {
			if (update.docChanged) deps.onEdit(update.view.state.doc.toString());
			if (update.selectionSet) deps.onSelection(normalizedSelection(update.view));
		});

		const view = new cm6.EditorView({
			state: cm6.EditorState.create({
				doc: typeof docText === 'string' ? docText : '',
				extensions: [
					cm6.EditorView.theme(typeof deps.cm6BaseTheme === 'function' ? deps.cm6BaseTheme() : {}),
					cm6.EditorView.baseTheme(SHELL_BASE_THEME),
					cm6.drawSelection(),
					cm6.dropCursor(),
					cm6.rectangularSelection(),
					cm6.crosshairCursor(),
					cm6.history(),
					cm6.keymap.of([
						{ key: 'Tab', run: tabIndent },
						{ key: 'Shift-Tab', run: (view) => cm6.indentLess(view) },
						...cm6.historyKeymap,
						...cm6.defaultKeymap,
					]),
					reportChanges,
					decorationPlugin,
					lineNumbersComp.of(currentPlan.lineNumbers === true ? cm6.lineNumbers() : []),
					activeLineComp.of(currentPlan.activeLine === true ? activeLinePlugin : []),
					wrapComp.of(currentPlan.wrap === true ? cm6.EditorView.lineWrapping : []),
					whitespaceComp.of(anyWhitespace(currentPlan.whitespace) ? glyphLayerExtension() : []),
					rulerComp.of(currentPlan.ruler.enabled === true ? rulerLayerExtension() : []),
					scrollBeyondComp.of(currentPlan.scrollBeyondLastLine === true ? scrollBeyondTheme() : []),
					indentComp.of(cm6.indentUnit.of(indentUnitOf(currentPlan.indent))),
				],
			}),
			parent: host,
		});

		// Measure the pad once now (an already-laid-out host answers immediately;
		// a hidden one keeps the rule's fallback until the first geometry change).
		syncScrollBeyondPad(view);

		// TEMPORARY DIAGNOSTIC (the glyph-desync investigation — REMOVE once
		// the foreign writer is identified): a console handle exposing the
		// live DOM↔document sync state. The maintainer runs
		// `__dshEditorDebug.check()` in DevTools and pastes the result.
		host.__dshEditorDebug = {
			view,
			doc: () => view.state.doc.toString(),
			selection: () => view.state.selection.main,
			domLines: () => [...view.contentDOM.querySelectorAll('.cm-line')].map((d) => d.textContent),
			check() {
				const docLines = view.state.doc.toString().split('\n');
				const domLines = [...view.contentDOM.querySelectorAll('.cm-line')].map((d) => d.textContent);
				const firstDiff = docLines.findIndex((line, i) => domLines[i] !== line);
				const foreign = [];
				view.contentDOM.querySelectorAll('.cm-line').forEach((line, lineIndex) => {
					for (const node of line.childNodes) {
						const className = node.nodeType === 1 ? String(node.className || '') : '';
						const isCM = node.nodeType === 1 && (className.startsWith('cm-') || className.startsWith('dsh-editor-cm6'));
						if (node.nodeType === 1 && !isCM) {
							foreign.push({ line: lineIndex, class: className, text: (node.textContent || '').slice(0, 40), html: (node.outerHTML || '').slice(0, 120) });
						}
						if (node.nodeType === 1 && className === 'dsh-editor-cm6-glyph' && (node.textContent || '').length > 0) {
							foreign.push({ line: lineIndex, class: 'glyph-with-text', text: node.textContent.slice(0, 20) });
						}
					}
				});
				return {
					docLines: docLines.length,
					domLines: domLines.length,
					docLength: view.state.doc.length,
					domTextLength: view.contentDOM.textContent.length,
					firstDiffLine: firstDiff === -1 ? null : firstDiff,
					firstDiffDoc: firstDiff === -1 ? null : docLines[firstDiff].slice(0, 90),
					firstDiffDom: firstDiff === -1 ? null : domLines[firstDiff].slice(0, 90),
					foreignNodes: foreign,
					lastException: this.lastException || null,
				};
			},
			decorations() {
				const ranges = [];
				const length = view.state.doc.length;
				const spansBreak = (from, to) => {
					try {
						return view.state.doc.lineAt(from).number !== view.state.doc.lineAt(Math.min(to, length)).number;
					} catch (error) {
						return 'THROWS: ' + String(error.message || error);
					}
				};
				const collect = (set, source) => {
					if (!set || typeof set.between !== 'function') return;
					set.between(0, length, (from, to, value) => {
						ranges.push({
							source,
							from,
							to,
							spansBreak: to > from ? spansBreak(from, to) : false,
							class: value.class || '',
							widget: value.widget ? (value.widget.constructor && value.widget.constructor.name) || 'widget' : null,
							glyph: value.widget && value.widget.glyph !== undefined ? JSON.stringify(value.widget.glyph) : undefined,
						});
					});
				};
				collect(view.state.facet(cm6.EditorView.decorations), 'facet');
				const p1 = view.plugin(decorationPlugin);
				if (p1) collect(p1.decorations, 'decorationPlugin');
				const p2 = view.plugin(activeLinePlugin);
				if (p2) collect(p2.decorations, 'activeLinePlugin');
				return ranges;
			},
		};
		// Multiple keep-mounted tabs each hold a host handle; the window-level
		// alias points at the most recently mounted instance (fine for the
		// single-tab diagnosis flow).
		window.__dshEditorDebug = host.__dshEditorDebug;

		const reportScroll = () => {
			if (typeof deps.onScroll !== 'function') return;
			deps.onScroll({ top: view.scrollDOM.scrollTop, left: view.scrollDOM.scrollLeft });
		};
		view.scrollDOM.addEventListener('scroll', reportScroll, { passive: true });

		function reconfigure(nextPlan) {
			currentPlan = nextPlan;
			// Every live-toggle family re-dispatches its compartment in one
			// transaction; the decoration plugin reads the new slices during
			// the same update, so flips apply live.
			view.dispatch({
				effects: [
					lineNumbersComp.reconfigure(currentPlan.lineNumbers === true ? cm6.lineNumbers() : []),
					activeLineComp.reconfigure(currentPlan.activeLine === true ? activeLinePlugin : []),
					wrapComp.reconfigure(currentPlan.wrap === true ? cm6.EditorView.lineWrapping : []),
					whitespaceComp.reconfigure(anyWhitespace(currentPlan.whitespace) ? glyphLayerExtension() : []),
					rulerComp.reconfigure(currentPlan.ruler.enabled === true ? rulerLayerExtension() : []),
					scrollBeyondComp.reconfigure(currentPlan.scrollBeyondLastLine === true ? scrollBeyondTheme() : []),
					indentComp.reconfigure(cm6.indentUnit.of(indentUnitOf(currentPlan.indent))),
				],
			});
		}

		const handle = {
			/** TEMPORARY DIAGNOSTIC: identifies which view this handle drives. */
			viewId() {
				return view.dom.getAttribute('data-view-id') || `len${view.state.doc.length}`;
			},

			/** The live document text — the authoritative last-applied mirror state. */
			docText() {
				return view.state.doc.toString();
			},

			/** Restore the framework's saved scroll offsets once. */
			applyInitialScroll(target) {
				if (target === null || typeof target !== 'object') return;
				const top = typeof target.top === 'number' && Number.isFinite(target.top) ? target.top : 0;
				const left = typeof target.left === 'number' && Number.isFinite(target.left) ? target.left : 0;
				view.scrollDOM.scrollTo(left, top);
			},

			/** Claim a line navigation: cursor to the line start, target scrolled in. */
			navigateToLine(line) {
				const target = Math.max(1, Math.floor(Number(line)));
				const lineStart = view.state.doc.line(Math.min(target, view.state.doc.lines)).from;
				view.dispatch({
					selection: cm6.EditorSelection.cursor(lineStart),
					effects: cm6.EditorView.scrollIntoView(lineStart, { y: 'start' }),
				});
				return true;
			},

			/** Replace the whole document (a machine write), optionally selecting. */
			setContent(text, selection) {
				const next = typeof text === 'string' ? text : '';
				// TEMPORARY DIAGNOSTIC: the closest-to-CM6 record of a machine
				// write landing (or not) on THIS view.
				const __before = view.state.doc.toString();
				const next2 = next;
				const range = selection === null || typeof selection !== 'object' ? null : selection;
				view.dispatch({
					changes: { from: 0, to: view.state.doc.length, insert: next2 },
					selection: range === null ? undefined : cm6.EditorSelection.range(clampOffset(range.start, next2.length), clampOffset(range.end, next2.length)),
					// A machine write is not a user edit: keep it OUT of the
					// undo history so Ctrl+Z reverts the user's last edit,
					// never the framework's last write (M1 — the DOM seam's
					// programmatic writes were never in any history either).
					annotations: cm6.Transaction.addToHistory.of(false),
				});
				const __after = view.state.doc.toString();
				try {
					(window.__handleSetLog = window.__handleSetLog || []).push({
						t: Date.now(), beforeLen: __before.length, beforeTabs: (__before.match(/\t/g) || []).length,
						insertLen: next2.length, afterLen: __after.length, afterTabs: (__after.match(/\t/g) || []).length,
						attached: view.dom.isConnected,
					});
				} catch { /* diagnostics never break the write */ }
			},

			/** Mirror a machine selection into the view (skipping no-op writes). */
			mirrorMachineSelection(selection) {
				if (selection === null || typeof selection !== 'object') return;
				const length = view.state.doc.length;
				const start = clampOffset(selection.start, length);
				const end = clampOffset(selection.end, length);
				const current = view.state.selection.main;
				if (Math.min(current.from, current.to) === start && Math.max(current.from, current.to) === end) return;
				view.dispatch({
					selection: cm6.EditorSelection.range(start, end),
					// Same M1 discipline: a machine-driven selection is not
					// history either.
					annotations: cm6.Transaction.addToHistory.of(false),
				});
			},

			destroy() {
				view.destroy();
			},
		};

		return { view, reconfigure, handle };
	}

	return createCm6View;
}
