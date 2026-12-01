/**
 * The one-shot retry behind the highlight engine's tokenize-budget signal.
 *
 * The engine is callback-free (src/highlight/engine.js, "Degradation
 * discipline"): a budget blowout leaves `degraded = true` and
 * `degradedNotified = false` ON the session, commits nothing, and expects
 * whoever drives `update` to read the flags, mark `degradedNotified` and
 * retry once on the next frame. The legacy token layer did; the CM6
 * surface replaced it without that half, so a session whose first pass
 * blew — the first tokenize of a freshly loaded bundle is the slow one —
 * stayed plain until the next edit fed the engine again.
 *
 * `createDegradedRetry({ requestFrame, retry })` is that half as a pure
 * core (no React, no DOM — the component injects both seams):
 *
 * - `watch(session, text)` runs after every NORMAL `engine.update`. A
 *   fresh blowout (`degraded` and not yet notified) is marked notified and
 *   earns ONE frame; anything else is left alone.
 * - The frame calls `retry(session, text)` — the component re-runs
 *   `engine.update` and repaints. A blowout inside the retry is consumed
 *   (marked notified, never re-scheduled): the document stays plain until
 *   the next normal update, whose blowout is a new episode.
 * - At most one frame is ever pending. A second blowout inside the frame
 *   window rides the pending frame with the newest text; a session that
 *   recovered before the frame (an edit tokenized inside the budget) is
 *   not re-tokenized over the stale text.
 * - `cancel()` drops the pending retry (the session was disposed); the
 *   helper stays usable for the next session.
 *
 * Never throws: a missing or throwing frame seam degrades to "no retry",
 * a throwing retry leaves the episode consumed.
 *
 * @module @dybai/dsh-editor/cm6/degraded-retry
 */

/**
 * @param {object} [deps] - the injected seams.
 * @param {(fn: () => void) => any} [deps.requestFrame] - schedule `fn` on
 *   the next frame.
 * @param {(session: object, text: string) => void} [deps.retry] - re-run
 *   the tokenize for `session` over `text` and repaint.
 * @returns {{ watch: (session: any, text: string) => boolean, cancel: () => void }}
 */
export function createDegradedRetry(deps = {}) {
	const source = deps !== null && typeof deps === 'object' ? deps : {};
	const requestFrame = typeof source.requestFrame === 'function' ? source.requestFrame : null;
	const retry = typeof source.retry === 'function' ? source.retry : () => {};

	/** The session (and the text it blew on) the pending frame retries. */
	let pendingSession = null;
	let pendingText = '';
	/** Whether one frame is already scheduled (the single-pending-frame rule). */
	let framePending = false;

	function runFrame() {
		framePending = false;
		const session = pendingSession;
		const text = pendingText;
		pendingSession = null;
		pendingText = '';
		if (session === null) return; // cancelled
		// A later normal update already recovered the session: its rows are
		// the fresh ones, the saved text is stale.
		if (session.degraded !== true) return;
		try {
			retry(session, text);
		} catch {
			// the retry is as contained as the update it retries
		}
		// One retry per episode: a blowout inside the retry is consumed
		// here, so nothing reads it as a fresh one.
		if (session.degraded === true) session.degradedNotified = true;
	}

	/**
	 * Take a fresh blowout off the session.
	 * @param {any} session - the session `engine.update` just ran on.
	 * @param {string} text - the text that update was given.
	 * @returns {boolean} true when a retry is pending for this blowout.
	 */
	function watch(session, text) {
		if (session === null || typeof session !== 'object') return false;
		if (session.degraded !== true || session.degradedNotified !== false) return false;
		session.degradedNotified = true;
		if (requestFrame === null) return false;
		pendingSession = session;
		pendingText = text;
		if (framePending) return true;
		framePending = true;
		try {
			requestFrame(runFrame);
		} catch {
			framePending = false;
			pendingSession = null;
			pendingText = '';
			return false;
		}
		return true;
	}

	/** Drop the pending retry; a frame already scheduled becomes a no-op. */
	function cancel() {
		pendingSession = null;
		pendingText = '';
	}

	return { watch, cancel };
}
