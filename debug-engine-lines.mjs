// Engine line-model probe: feed the REAL engine the tab-edited text and
// dump how it splits lines + the token row offsets vs CM6's line model.
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';

const dom = new JSDOM('<html></html>');
globalThis.window = dom.window;
globalThis.document = dom.window.document;

const FILE = 'D:\\workspace\\package.json';
const clean = readFileSync(FILE, 'utf8').replace(/\r\n/g, '\n');
// The tab-edited draft (from the live view's docHead: tabs on lines 2-3):
const tabbed = clean.split('\n').map((l, i) => (i === 1 || i === 2 ? '\t\t\t' + l : l)).join('\n');
console.log('tabbed length:', tabbed.length, '| lines:', tabbed.split('\n').length);
console.log('tabbed line 2:', JSON.stringify(tabbed.split('\n')[1]));
console.log('tabbed line 3:', JSON.stringify(tabbed.split('\n')[2]));

const { cm6 } = await import('./src/vendor/cm6-core.js');
const cm6State = cm6.EditorState.create({ doc: tabbed });
console.log('CM6 lines:', cm6State.doc.lines);
for (let n = 1; n <= 4; n++) {
	const l = cm6State.doc.line(n);
	console.log(`CM6 line ${n}: from=${l.from} to=${l.to} text=${JSON.stringify(l.text.slice(0, 30))}`);
}

const { createCoreFacade } = await import('./src/vendor/shiki-core.js');
const langData = await import('./src/vendor/lang-data.js');
const engineMod = await import('./src/highlight/engine.js');

const engine = engineMod.createEngine({
	core: createCoreFacade(),
	loadGroup: async () => langData,
	log: { warn: () => {}, error: () => {}, info: () => {}, debug: () => {} },
});
await engine.ready('json');
const session = engine.createSession('json');
const rows = engine.update(session, tabbed);
console.log('engine rows:', rows.length);

// The row structure: rows[i] should be tokens for doc line i+1.
for (let i = 0; i < Math.min(4, rows.length); i++) {
	const row = rows[i];
	if (!row) { console.log(`row[${i}] = undefined/null`); continue; }
	const lineText = (tabbed.split('\n')[i] || '');
	console.log(`row[${i}] (doc line ${i + 1}, text len ${lineText.length}): ${row.length} tokens`);
	for (const t of row.slice(0, 4)) console.log(`   [${t.start}, ${t.end}) ${JSON.stringify((t.content || '').slice(0, 24))} color=${JSON.stringify(t.color)} style=${t.fontStyle}`);
}

// The component's mapping: docLine.from + token.start for row 2 (doc line 3):
const docLine3 = cm6State.doc.line(3);
const row2 = rows[2];
if (row2 && row2.length) {
	const t = row2[0];
	console.log(`component mapping for row[2]: from=${docLine3.from} + start=${t.start} => ${docLine3.from + t.start}, to=${docLine3.from + t.end}`);
}
