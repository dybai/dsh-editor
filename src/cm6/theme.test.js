/**
 * Tests for `src/cm6/theme.js` — the CM6 theme pure core: the shiki
 * fontStyle bit table and the base `EditorView.theme` rule object.
 *
 * Both seams are pure data: `fontStyleClasses` is asserted over the full
 * 0–7 bit combination table, and `cm6BaseTheme` is asserted on its
 * selector keys, its declaration values and — the palette contract — on
 * every CSS custom property it references.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fontStyleClasses, cm6BaseTheme } from './theme.js';

const TOK_ITALIC = 'dsh-editor-cm6-tok-i';
const TOK_BOLD = 'dsh-editor-cm6-tok-b';
const TOK_UNDERLINE = 'dsh-editor-cm6-tok-u';

/** The exhaustive vscode-textmate bit table: i before b before u. */
const FONT_STYLE_TABLE = [
	[0, []],
	[1, [TOK_ITALIC]],
	[2, [TOK_BOLD]],
	[3, [TOK_ITALIC, TOK_BOLD]],
	[4, [TOK_UNDERLINE]],
	[5, [TOK_ITALIC, TOK_UNDERLINE]],
	[6, [TOK_BOLD, TOK_UNDERLINE]],
	[7, [TOK_ITALIC, TOK_BOLD, TOK_UNDERLINE]],
];

test('fontStyleClasses maps every fontStyle bit combination in i-b-u order', () => {
	for (const [fontStyle, expected] of FONT_STYLE_TABLE) {
		assert.deepEqual(fontStyleClasses(fontStyle), expected, `fontStyle ${fontStyle}`);
	}
});

test('fontStyleClasses ignores bits outside the three textmate fontStyle flags', () => {
	assert.deepEqual(fontStyleClasses(8), [], 'bit 8 is not a fontStyle flag');
	assert.deepEqual(fontStyleClasses(9), [TOK_ITALIC], 'only the italic bit survives');
	assert.deepEqual(fontStyleClasses(255), [TOK_ITALIC, TOK_BOLD, TOK_UNDERLINE], 'unknown high bits add no class');
});

test('fontStyleClasses returns a fresh array each call', () => {
	const first = fontStyleClasses(7);
	const second = fontStyleClasses(7);
	assert.notEqual(first, second, 'callers may not mutate shared state through one returned array');
	first.push('dsh-editor-cm6-tok-x');
	assert.deepEqual(second, [TOK_ITALIC, TOK_BOLD, TOK_UNDERLINE], 'mutating one result leaves later results untouched');
});

/** Serialize a style-object spec value the way style-mod compiles it
 * (camelCase property keys become dashed CSS properties at generation). */
function declarationsOf(styleObject) {
	return Object.entries(styleObject)
		.map(([prop, value]) => `${prop.replace(/[A-Z]/g, (letter) => '-' + letter.toLowerCase())}: ${value};`)
		.join(' ');
}

test('cm6BaseTheme returns a plain selector → style-object map (the style-mod spec format)', () => {
	const theme = cm6BaseTheme();
	assert.equal(typeof theme, 'object');
	assert.ok(theme !== null && !Array.isArray(theme), 'the theme is a plain object, not an array');
	const entries = Object.entries(theme);
	assert.ok(entries.length > 0, 'the theme carries rules');
	for (const [selector, styleObject] of entries) {
		assert.ok(selector.length > 0, 'every rule has a selector key');
		assert.equal(typeof styleObject, 'object', `"${selector}" maps to a style OBJECT — declaration strings explode into invalid CSS under style-mod's for..in`);
		assert.ok(styleObject !== null && !Array.isArray(styleObject), `"${selector}" maps to a plain style object`);
		const keys = Object.keys(styleObject);
		assert.ok(keys.length > 0, `"${selector}" carries at least one style property`);
		for (const prop of keys) {
			assert.doesNotMatch(prop, /^\d+$/, `"${selector}" property keys are CSS properties, not character indices`);
		}
	}
	const gated = Object.keys(theme).filter((selector) => selector.includes('&light') || selector.includes('&dark'));
	assert.deepEqual(gated, [], 'DSH variables switch with the app theme; the theme never gates on CM6 dark/light');
});

test('the editor font is the host code font stack — the variable the host actually defines', () => {
	// `--dsw-font-mono` is defined by NO host stylesheet: the old
	// `var(--dsw-font-mono, ui-monospace, monospace)` always resolved to its
	// fallback, which a zh-CN Windows maps to NSimSun. NSimSun ships a single
	// weight, so every bold token was SYNTHESIZED (double-struck, one extra
	// pixel of advance per glyph) — the blurry markdown bold. The host's own
	// code blocks read `--ds-font-family-code` (real bold faces, CJK fallback).
	const theme = cm6BaseTheme();
	const family = 'var(--ds-font-family-code, ui-monospace, monospace)';
	assert.equal(theme['&'].fontFamily, family, 'the wrapper takes the host code font stack');
	assert.equal(theme['.cm-scroller'].fontFamily, family, 'the code text takes the host code font stack');
	const declarations = Object.values(theme).map((styleObject) => declarationsOf(styleObject)).join('\n');
	assert.doesNotMatch(declarations, /--dsw-font-mono/, 'the undefined variable is gone from the theme');
});

test('the theme references only dsw alias and font variables (no shiki vars)', () => {
	const allowed = /^--(?:dsw-alias-[\w-]+|ds-font-family-code|shiki-[\w-]+)$/;
	const declarations = Object.values(cm6BaseTheme())
		.map((styleObject) => declarationsOf(styleObject))
		.join('\n');
	const referenced = [...declarations.matchAll(/--[\w-]+/g)].map((match) => match[0]);
	assert.ok(referenced.length > 0, 'the theme references DSH variables');
	for (const name of referenced) {
		assert.match(name, allowed, `"${name}" is not a DSH alias or font variable`);
	}
	assert.doesNotMatch(declarations, /--shiki-/, 'token colours are decoration inline styles, not theme rules');
});

test('the content rule mirrors .dsh-editor-area font metrics and palette', () => {
	const theme = cm6BaseTheme();
	assert.ok('&' in theme, 'the & rule styles the editor wrapper');
	const content = declarationsOf(theme['&']);
	assert.match(content, /font-family: var\(--ds-font-family-code/, 'the host code family is the first choice');
	assert.match(content, /font-size: 13px/, 'the textarea size is mirrored');
	assert.match(content, /line-height: 1\.5/, 'the textarea line height is mirrored');
	assert.match(content, /tab-size: 4/, 'the textarea tab size is mirrored');
	assert.match(content, /background: var\(--dsw-alias-bg-base\)/, 'the editor takes the base background');
	assert.match(content, /color: var\(--dsw-alias-label-primary\)/, 'the editor takes the primary label colour');
});

test('the scroller re-declares the font metrics the CM6 base theme hard-codes', () => {
	// CM6's base theme sets monospace/1.4 on .cm-scroller, which defeats
	// inheritance from `&`; the scroller rule is what actually mirrors the
	// textarea metrics on the code text.
	const scroller = declarationsOf(cm6BaseTheme()['.cm-scroller']);
	assert.ok(scroller.length > 0, 'the scroller rule exists');
	assert.match(scroller, /font-family: var\(--ds-font-family-code/, 'the host code family reaches the code text');
	assert.match(scroller, /line-height: 1\.5/, 'the textarea line height reaches the code text');
});

test('the focused editor drops the CM6 base outline', () => {
	const focused = declarationsOf(cm6BaseTheme()['&.cm-focused']);
	assert.ok(focused.length > 0, 'the focused wrapper rule exists');
	assert.match(focused, /outline: none/, 'the base theme dotted focus outline is suppressed');
});

test('the selection rules repaint the selection layer with the 30% brand active tint', () => {
	const theme = cm6BaseTheme();
	const mix = 'color-mix(in srgb, var(--dsw-alias-brand-primary) 30%, transparent)';
	assert.ok(theme['.cm-selectionBackground'] !== undefined, 'drawSelection renders the .cm-selectionBackground layer');
	assert.match(declarationsOf(theme['.cm-selectionBackground']), new RegExp(`background: ${mix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`), 'the selection layer carries the active-tint brand mix');
	const focused = Object.entries(theme).filter(
		([selector]) => selector.includes('cm-focused') && selector.includes('cm-selectionBackground'),
	);
	assert.equal(focused.length, 1, 'exactly one focused selection variant exists');
	assert.match(declarationsOf(focused[0][1]), /background: color-mix/, 'the focused selection variant carries the same brand mix');
});

test('gutter, active line and line number rules use the alias palette', () => {
	const theme = cm6BaseTheme();
	const gutters = declarationsOf(theme['.cm-gutters']);
	assert.match(gutters, /background: var\(--dsw-alias-bg-layer-1\)/, 'the gutter sits on layer 1');
	assert.match(gutters, /color: var\(--dsw-alias-label-secondary\)/, 'gutter text uses the secondary label');
	assert.match(gutters, /border-right: 1px solid var\(--dsw-alias-border-l1\)/, 'the gutter separator is border-l1');
	assert.match(
		declarationsOf(theme['.cm-activeLine']),
		/background: color-mix\(in srgb, var\(--dsw-alias-brand-primary\) 12%, transparent\);/,
		'the active line is a faint brand wash',
	);
	assert.match(declarationsOf(theme['.cm-lineNumbers']), /color: var\(--dsw-alias-label-secondary\)/, 'line numbers use the secondary label');
});

test('the token fontStyle classes carry their bold, italic and underline styles', () => {
	const theme = cm6BaseTheme();
	assert.match(declarationsOf(theme['.dsh-editor-cm6-tok-b']), /font-weight: bold/, 'bold class sets bold weight');
	assert.match(declarationsOf(theme['.dsh-editor-cm6-tok-i']), /font-style: italic/, 'italic class sets italic style');
	assert.match(declarationsOf(theme['.dsh-editor-cm6-tok-u']), /text-decoration: underline/, 'underline class sets underline');
});

test('the theme generates REAL css through the vendored style-mod (regression: the 1.0.0 string-spec mangling)', async () => {
	// The 1.0.0 regression: style-mod's spec format is nested OBJECTS
	// ({prop: value}); declaration-STRING values are iterated by index via
	// `for..in`, exploding into invalid CSS bodies like `{0: d; 1: i; ...}`
	// that the browser drops wholesale — leaving the glyph SVGs unstyled at
	// the replaced-element default (300×150) and every wash/font class dead.
	// This test runs the actual vendored machinery so a spec-format drift can
	// never ship as silently-dead CSS again.
	const { cm6 } = await import('../vendor/cm6-core.js');
	const state = cm6.EditorState.create({ extensions: [cm6.EditorView.theme(cm6BaseTheme())] });
	const rules = state.facet(cm6.EditorView.styleModule).map((m) => m.getRules()).join('\n');
	assert.ok(rules.includes('dsh-editor-cm6-tok-b'), 'the token bold class rule is generated');
	assert.doesNotMatch(rules, /\{\s*\d+:/, 'no rule body carries the per-character fingerprint of a string spec');
	assert.match(rules, /font-size: 13px;/, 'the editor metrics compile to real declarations');
	assert.match(rules, /font-weight: bold;/, 'the bold token style compiles to real declarations');
	assert.match(rules, /background: var\(--dsw-alias-bg-base\);/, 'the editor surface palette compiles to real declarations');
	assert.match(rules, /color-mix\(in srgb, var\(--dsw-alias-brand-primary\) 30%, transparent\);/, 'the selection active tint compiles to real declarations');
});

