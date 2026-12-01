/**
 * Tests for `src/cm6/degraded-retry.js` — the one-shot retry behind the
 * highlight engine's tokenize-budget signal.
 *
 * The engine is callback-free: a budget blowout leaves `degraded = true`,
 * `degradedNotified = false` on the session and commits nothing. Whoever
 * drives `engine.update` owns the other half of that contract — mark the
 * flag, retry ONCE on the next frame, stay plain when the retry blows too.
 * The CM6 surface dropped that half with the legacy token layer, so a
 * session whose first pass blew (a cold page load) stayed un-highlighted
 * until the next edit.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDegradedRetry } from './degraded-retry.js';
import { createCoreFacade } from '../vendor/shiki-core.js';
import { createEngine, EMPTY_LINES, TOKENIZE_BUDGET_MS } from '../highlight/engine.js';

/** A session in the engine's post-blowout state. */
function blownSession() {
	return { degraded: true, degradedNotified: false, lines: [] };
}

/** A frame seam that captures callbacks; `flush()` runs the captured batch. */
function frameQueue() {
	const frames = [];
	return {
		frames,
		requestFrame: (fn) => frames.push(fn),
		flush() {
			const batch = frames.splice(0, frames.length);
			for (const fn of batch) fn();
		},
	};
}

test('a healthy session schedules nothing', () => {
	const queue = frameQueue();
	const calls = [];
	const retry = createDegradedRetry({ requestFrame: queue.requestFrame, retry: (...args) => calls.push(args) });
	const session = { degraded: false, degradedNotified: false };
	assert.equal(retry.watch(session, 'text'), false);
	assert.equal(queue.frames.length, 0, 'no frame for a session that tokenized');
	assert.equal(session.degradedNotified, false, 'the flags are left alone');
	assert.deepEqual(calls, []);
});

test('a blown session is marked notified and retried once on the next frame — with the text that blew', () => {
	const queue = frameQueue();
	const calls = [];
	const retry = createDegradedRetry({
		requestFrame: queue.requestFrame,
		retry: (session, text) => {
			calls.push([session, text]);
			// the engine's successful update: flags clear, rows commit
			session.degraded = false;
			session.degradedNotified = false;
		},
	});
	const session = blownSession();
	assert.equal(retry.watch(session, 'the text'), true, 'the blowout was taken');
	assert.equal(session.degradedNotified, true, 'the driver marks the flag itself (the engine contract)');
	assert.equal(queue.frames.length, 1, 'ONE frame is scheduled');
	assert.deepEqual(calls, [], 'the retry never runs synchronously inside the blown update');
	queue.flush();
	assert.deepEqual(calls, [[session, 'the text']]);
	assert.equal(queue.frames.length, 0, 'a successful retry schedules nothing further');
});

test('a blowout during the retry stays plain: no second frame for the same episode', () => {
	const queue = frameQueue();
	let attempts = 0;
	const retry = createDegradedRetry({
		requestFrame: queue.requestFrame,
		retry: (session) => {
			attempts += 1;
			// the engine's blown update: degraded again, notified reset
			session.degraded = true;
			session.degradedNotified = false;
		},
	});
	const session = blownSession();
	retry.watch(session, 'text');
	queue.flush();
	assert.equal(attempts, 1);
	assert.equal(queue.frames.length, 0, 'the retry never re-schedules itself');
	assert.equal(session.degraded, true, 'the session stays degraded (plain ink)');
	assert.equal(session.degradedNotified, true, 'the retry blowout is consumed — nothing reads it as a fresh episode');
	queue.flush();
	assert.equal(attempts, 1, 'no retry storm');
});

test('the NEXT normal update that blows starts a new episode (one retry per blowout, not per session)', () => {
	const queue = frameQueue();
	let attempts = 0;
	const retry = createDegradedRetry({
		requestFrame: queue.requestFrame,
		retry: (session) => {
			attempts += 1;
			session.degraded = true;
			session.degradedNotified = false;
		},
	});
	const session = blownSession();
	retry.watch(session, 'first');
	queue.flush();
	assert.equal(attempts, 1);
	// a later edit: engine.update clears both flags at its top, blows again
	session.degraded = true;
	session.degradedNotified = false;
	assert.equal(retry.watch(session, 'second'), true);
	assert.equal(queue.frames.length, 1, 'the edit\'s blowout earns its own retry frame');
	queue.flush();
	assert.equal(attempts, 2);
});

test('at most one frame is pending: a second blowout in the frame window rides it, with the newest text', () => {
	const queue = frameQueue();
	const calls = [];
	const retry = createDegradedRetry({
		requestFrame: queue.requestFrame,
		retry: (session, text) => {
			calls.push(text);
			session.degraded = false;
		},
	});
	const session = blownSession();
	retry.watch(session, 'older');
	// an edit lands before the frame: update cleared the flags, blew again
	session.degraded = true;
	session.degradedNotified = false;
	assert.equal(retry.watch(session, 'newer'), true);
	assert.equal(queue.frames.length, 1, 'still ONE pending frame');
	queue.flush();
	assert.deepEqual(calls, ['newer'], 'one retry, over the text the view holds now');
});

test('a session that recovered before the frame is not re-tokenized', () => {
	const queue = frameQueue();
	const calls = [];
	const retry = createDegradedRetry({ requestFrame: queue.requestFrame, retry: (session, text) => calls.push(text) });
	const session = blownSession();
	retry.watch(session, 'blown text');
	// an edit lands before the frame and tokenizes inside the budget
	session.degraded = false;
	session.degradedNotified = false;
	assert.equal(retry.watch(session, 'edited text'), false);
	queue.flush();
	assert.deepEqual(calls, [], 'the stale text is never fed back over the fresh rows');
});

test('an already-notified blowout is not taken twice', () => {
	const queue = frameQueue();
	const retry = createDegradedRetry({ requestFrame: queue.requestFrame, retry: () => {} });
	const session = { degraded: true, degradedNotified: true };
	assert.equal(retry.watch(session, 'text'), false);
	assert.equal(queue.frames.length, 0);
});

test('cancel() drops the pending retry (the session went away) and the helper stays usable', () => {
	const queue = frameQueue();
	const calls = [];
	const retry = createDegradedRetry({
		requestFrame: queue.requestFrame,
		retry: (session, text) => {
			calls.push(text);
			session.degraded = false;
		},
	});
	retry.watch(blownSession(), 'gone');
	retry.cancel();
	queue.flush();
	assert.deepEqual(calls, [], 'the frame of a cancelled retry is a no-op');
	const next = blownSession();
	assert.equal(retry.watch(next, 'next'), true, 'a new session\'s blowout is taken after a cancel');
	queue.flush();
	assert.deepEqual(calls, ['next']);
});

test('defensive: garbage sessions, a missing or throwing frame seam and a throwing retry never throw', () => {
	const none = createDegradedRetry({});
	assert.doesNotThrow(() => {
		assert.equal(none.watch(null, 'x'), false);
		assert.equal(none.watch(undefined, 'x'), false);
		assert.equal(none.watch('session', 'x'), false);
	});
	const unframed = blownSession();
	assert.doesNotThrow(() => none.watch(unframed, 'x'));
	assert.equal(unframed.degradedNotified, true, 'without a frame seam the blowout is still consumed (plain ink, no retry)');

	let throwFrames = true;
	const frames = [];
	const flaky = createDegradedRetry({
		requestFrame: (fn) => {
			if (throwFrames) throw new Error('no frames');
			frames.push(fn);
		},
		retry: () => {
			throw new Error('retry failed');
		},
	});
	assert.doesNotThrow(() => flaky.watch(blownSession(), 'x'));
	// a throwing seam must not leave the single-frame latch stuck
	throwFrames = false;
	const session = blownSession();
	assert.equal(flaky.watch(session, 'y'), true);
	assert.equal(frames.length, 1, 'the latch was released after the failed schedule');
	assert.doesNotThrow(() => frames[0]());
	assert.equal(session.degradedNotified, true, 'a throwing retry leaves the episode consumed');
});

test('against the REAL engine: a first pass that blows the budget is tokenized by the retry frame', async () => {
	// The clock blows the budget on the first pass only (the cold-load
	// shape: the first tokenize of a freshly loaded bundle is slow, the
	// second is not).
	let slow = true;
	let tick = 0;
	const engine = createEngine({
		core: createCoreFacade(),
		loadGroup: () => Promise.reject(new Error('no groups in this test')),
		log: {},
		now: () => (slow ? (tick += TOKENIZE_BUDGET_MS + 1) : 0),
	});
	await engine.ready('javascript');
	const session = engine.createSession('javascript');
	const queue = frameQueue();
	let repaints = 0;
	const retry = createDegradedRetry({
		requestFrame: queue.requestFrame,
		retry: (target, text) => {
			engine.update(target, text);
			repaints += 1;
		},
	});
	const text = 'const a = 1;\nconst b = 2;\nconst c = 3;';

	// the component's feed: update, then hand the session to the retry
	assert.equal(engine.update(session, text), EMPTY_LINES, 'the first pass blows');
	assert.equal(session.degraded, true);
	retry.watch(session, text);
	assert.equal(session.lines.length, 0, 'nothing is committed by the blown pass');

	slow = false;
	queue.flush();
	assert.equal(session.degraded, false, 'the retry pass fit the budget');
	assert.equal(session.lines.length, 3, 'every line is tokenized');
	assert.ok(session.lines[0].length > 0);
	assert.equal(repaints, 1, 'one retry, one repaint');
	assert.equal(queue.frames.length, 0);
});

test('against the REAL engine: a document that always blows gets exactly two passes, then stays plain', async () => {
	let tick = 0;
	let passes = 0;
	const core = createCoreFacade();
	const engine = createEngine({
		core,
		loadGroup: () => Promise.reject(new Error('no groups in this test')),
		log: {},
		now: () => (tick += TOKENIZE_BUDGET_MS + 1),
	});
	await engine.ready('javascript');
	const session = engine.createSession('javascript');
	const queue = frameQueue();
	const retry = createDegradedRetry({
		requestFrame: queue.requestFrame,
		retry: (target, text) => {
			passes += 1;
			engine.update(target, text);
		},
	});
	const text = 'const a = 1;\nconst b = 2;';
	passes += 1;
	engine.update(session, text);
	retry.watch(session, text);
	queue.flush();
	queue.flush();
	assert.equal(passes, 2, 'the normal pass and ONE retry');
	assert.equal(session.degraded, true);
	assert.equal(session.degradedNotified, true);
	assert.equal(queue.frames.length, 0, 'no frame is left pending');
});
