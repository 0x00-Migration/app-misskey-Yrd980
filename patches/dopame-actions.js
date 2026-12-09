/*
 * Dopame actions bridge for Misskey.
 *
 * Loaded by packages/backend/src/server/web/views/base.tsx as
 *   <script type="module" src="/vite/dopame-actions.js"></script>
 *
 * Handlers run in the page, so they use the signed-in account's token from
 * localStorage and call Misskey's own same-origin API. The runtime grants the
 * `acde:actions` module because acde.config.jsonc declares these actions.
 */

import { actions } from 'acde:actions';
import { open } from 'acde:open';

function currentToken() {
	try {
		const account = JSON.parse(window.localStorage.getItem('account') ?? 'null');
		if (account && typeof account.token === 'string' && account.token.length > 0) {
			return account.token;
		}
	} catch {
		// fall through
	}
	return null;
}

async function api(endpoint, body) {
	const token = currentToken();
	if (token == null) {
		const err = new Error('Not signed in. Sign in to Misskey first.');
		err.code = 'not_signed_in';
		throw err;
	}

	const res = await fetch(`/api/${endpoint}`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({ i: token, ...body }),
	});

	const data = await res.json().catch(() => null);
	if (!res.ok) {
		const e = data && typeof data === 'object' ? data.error : null;
		const err = new Error((e && e.message) || `Misskey API returned HTTP ${res.status}`);
		err.code = (e && e.code) || `http_${res.status}`;
		throw err;
	}
	return data;
}

function ok(output) {
	return { ok: true, output };
}

function fail(err) {
	return {
		error: {
			code: (err && err.code) || 'action_failed',
			message: (err && err.message) || String(err),
		},
	};
}

function requireText(text) {
	if (typeof text !== 'string' || text.trim().length === 0) {
		const err = new Error('`text` must be a non-empty string.');
		err.code = 'invalid_text';
		throw err;
	}
	return text;
}

actions.handle('create_note', async (args) => {
	try {
		const text = requireText(args && args.text);
		const visibility = typeof args.visibility === 'string' ? args.visibility : 'public';
		const cw = typeof args.cw === 'string' && args.cw.length > 0 ? args.cw : null;
		const res = await api('notes/create', { text, visibility, cw });
		const note = res.createdNote;
		return ok({ id: note.id, text: note.text, visibility: note.visibility, createdAt: note.createdAt });
	} catch (err) {
		return fail(err);
	}
});

actions.handle('reply_note', async (args) => {
	try {
		const text = requireText(args && args.text);
		const noteId = typeof args.noteId === 'string' ? args.noteId : '';
		if (noteId.length === 0) {
			const err = new Error('`noteId` must be a non-empty string.');
			err.code = 'invalid_note_id';
			throw err;
		}
		const visibility = typeof args.visibility === 'string' ? args.visibility : 'public';
		const res = await api('notes/create', { text, visibility, replyId: noteId });
		const note = res.createdNote;
		return ok({ id: note.id, text: note.text, replyId: note.replyId, createdAt: note.createdAt });
	} catch (err) {
		return fail(err);
	}
});

actions.handle('react_note', async (args) => {
	try {
		const noteId = typeof args.noteId === 'string' ? args.noteId : '';
		if (noteId.length === 0) {
			const err = new Error('`noteId` must be a non-empty string.');
			err.code = 'invalid_note_id';
			throw err;
		}
		const reaction = typeof args.reaction === 'string' && args.reaction.length > 0 ? args.reaction : '👍';
		await api('notes/reactions/create', { noteId, reaction });
		return ok({ noteId, reaction });
	} catch (err) {
		return fail(err);
	}
});

actions.handle('follow_user', async (args) => {
	try {
		const username = typeof args.username === 'string' ? args.username.trim() : '';
		if (username.length === 0) {
			const err = new Error('`username` must be a non-empty string.');
			err.code = 'invalid_username';
			throw err;
		}
		const host = typeof args.host === 'string' && args.host.length > 0 ? args.host : null;
		const user = await api('users/show', { username, host });
		await api('following/create', { userId: user.id });
		return ok({ id: user.id, username: user.username, host: user.host, name: user.name });
	} catch (err) {
		return fail(err);
	}
});

actions.handle('get_timeline', async (args) => {
	try {
		const requested = Number(args && args.limit);
		const limit = Number.isInteger(requested) ? Math.min(Math.max(requested, 1), 50) : 10;
		const notes = await api('notes/timeline', { limit });
		return ok(notes.map(note => ({
			id: note.id,
			text: note.text,
			cw: note.cw,
			createdAt: note.createdAt,
			username: note.user && note.user.username,
			name: note.user && note.user.name,
			reactions: note.reactions,
		})));
	} catch (err) {
		return fail(err);
	}
});

actions.handle('open_window', async () => {
	try {
		// Multiple windows need all four: manifest multiple=true, own id in
		// capabilities.open, a declared request kind, and newWindow: true.
		const result = await open('misskey', { kind: 'open-window' }, { newWindow: true, size: [1100, 720] });
		return ok({
			opened: true,
			instance: result && result.instance != null ? result.instance : null,
			window: result && result.window != null ? result.window : null,
		});
	} catch (err) {
		return fail(err);
	}
});
