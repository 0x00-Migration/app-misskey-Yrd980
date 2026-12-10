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

// --- Semantic labels -----------------------------------------------------
// Misskey renders many icon-only buttons as <i class="ti ti-..."> without an
// accessible name. The Dopame semantic tree needs a name for each control, so
// add aria-label from the icon class. This runs in the page and does not change
// what the button does.
const ICON_LABELS = {
	'ti-arrow-back-up': '回复',
	'ti-repeat': '转发',
	'ti-plus': '添加回应',
	'ti-minus': '移除回应',
	'ti-dots': '更多操作',
	'ti-refresh': '刷新',
	'ti-bolt': '快捷操作',
	'ti-eye-off': '隐藏',
	'ti-eye': '显示',
	'ti-heart': '回应',
	'ti-star': '收藏',
	'ti-bell': '通知',
	'ti-settings': '设置',
	'ti-settings-2': '设置',
	'ti-adjustments': '调整',
	'ti-pencil': '编辑',
	'ti-photo': '图片',
	'ti-file': '文件',
	'ti-folder': '文件夹',
	'ti-list': '列表',
	'ti-grid': '网格',
	'ti-layout': '布局',
	'ti-language': '语言',
	'ti-palette': '主题',
	'ti-moon': '深色主题',
	'ti-sun': '浅色主题',
	'ti-info-circle': '信息',
	'ti-help-circle': '帮助',
	'ti-alert-triangle': '警告',
	'ti-external-link': '打开链接',
	'ti-arrow-left': '返回',
	'ti-arrow-right': '前进',
	'ti-chevrons-left': '上一页',
	'ti-chevrons-right': '下一页',
	'ti-zoom-in': '放大',
	'ti-zoom-out': '缩小',
	'ti-bookmark': '收藏',
	'ti-bookmark-off': '取消收藏',
	'ti-user-plus': '关注',
	'ti-user-minus': '取消关注',
	'ti-user-off': '屏蔽',
	'ti-flag': '举报',
	'ti-ban': '屏蔽',
	'ti-mail': '邮件',
	'ti-message': '消息',
	'ti-qrcode': '二维码',
	'ti-camera': '相机',
	'ti-microphone': '麦克风',
	'ti-database': '数据库',
	'ti-shield': '安全',
	'ti-key': '密钥',
	'ti-cloud': '云端',
	'ti-search': '搜索',
	'ti-edit': '编辑',
	'ti-trash': '删除',
	'ti-upload': '上传',
	'ti-send': '发送',
	'ti-menu': '菜单',
	'ti-grid-dots': '更多！',
	'ti-x': '关闭',
	'ti-close': '关闭',
	'ti-chevron-down': '展开',
	'ti-chevron-up': '收起',
	'ti-chevron-left': '上一条',
	'ti-chevron-right': '下一条',
	'ti-link': '链接',
	'ti-copy': '复制',
	'ti-download': '下载',
	'ti-share': '分享',
	'ti-user': '用户',
	'ti-home': '首页',
	'ti-world': '发现',
	'ti-hash': '频道',
	'ti-clock': '时间',
	'ti-calendar': '日历',
	'ti-filter': '筛选',
	'ti-sort': '排序',
	'ti-pin': '固定',
	'ti-lock': '锁定',
	'ti-unlock': '解锁',
	'ti-check': '确定',
	'ti-arrow-up': '上移',
	'ti-arrow-down': '下移',
	'ti-arrows-maximize': '最大化',
	'ti-arrows-minimize': '还原',
	'ti-player-play': '播放',
	'ti-player-pause': '暂停',
	'ti-volume': '音量',
	'ti-muted': '静音',
	// Post-form visibility selectors and navbar items that were rendered
	// after this script first ran (second window), so they stayed nameless.
	'ti-planet': '公开',
	'ti-universe': '主页可见',
	'ti-whirl': '仅关注者',
	'ti-paperclip': '网盘',
	'ti-messages': '消息',
	'ti-speakerphone': '公告',
	'ti-devices': '切换界面',
	'ti-dashboard': '控制面板',
	'ti-antenna': '天线',
	'ti-device-tv': '频道',
	'ti-layout-grid': '网格',
	'ti-rocket': '启动',
	'ti-sparkles': '亮点',
	'ti-ghost': '匿名',
	'ti-at': '提及',
	'ti-mail-opened': '私信',
	'ti-file-plus': '新建文件',
	'ti-pencil-plus': '新建',
	'ti-chevron-left-right': '调整',
	'ti-hash-plus': '新建频道',
	// Added 2026-12-11 from evaluate harness button-context audit: ti-* icons
	// inside button/link elements in .vue templates that had no mapping.
	// (ti-device-tv and ti-grid-dots already exist above with contextual
	// labels, so they are not repeated here.)
	'ti-arrow-down-left': '左下箭头',
	'ti-arrow-down-right': '右下箭头',
	'ti-arrow-up-left': '左上箭头',
	'ti-arrow-up-right': '右上箭头',
	'ti-arrows-sort': '排序切换',
	'ti-bolt-filled': '闪电操作',
	'ti-bolt-off': '关闭闪电',
	'ti-brand-x': 'X',
	'ti-bulb-off': '无灵感',
	'ti-calendar-clock': '日历时钟',
	'ti-calendar-time': '日程时间',
	'ti-calendar-x': '取消日程',
	'ti-camera-rotate': '旋转相机',
	'ti-caret-down': '下拉',
	'ti-chart-arrows': '趋势图表',
	'ti-circle-arrow-up': '向上箭头',
	'ti-cloud-download': '云端下载',
	'ti-corner-up-left': '左上回转',
	'ti-corner-up-right': '右上回转',
	'ti-crop-landscape': '横向裁剪',
	'ti-crop-portrait': '纵向裁剪',
	'ti-device-floppy': '保存',
	'ti-device-usb': 'USB 设备',
	'ti-dots-circle-horizontal': '更多选项',
	'ti-eye-exclamation': '注意查看',
	'ti-focus-2': '对焦',
	'ti-folder-symlink': '链接文件夹',
	'ti-heart-filled': '喜欢',
	'ti-heart-off': '取消喜欢',
	'ti-hourglass-empty': '等待中',
	'ti-lock-open': '解锁',
	'ti-menu-2': '菜单',
	'ti-mood-happy': '开心表情',
	'ti-photo-plus': '添加图片',
	'ti-picture-in-picture': '画中画',
	'ti-player-stop': '停止',
	'ti-player-track-next': '下一个',
	'ti-rocket-off': '火箭（关闭）',
	'ti-user-circle': '用户头像',
	'ti-volume-3': '音量调大',
};

function labelIcons(root) {
	for (const el of root.querySelectorAll('button, [role="button"], a[href]')) {
		// Use innerText (rendered text), not textContent: Misskey hides its
		// tooltip text in display:none children, which textContent would
		// report as a name the semantic tree cannot read.
		const existing = (el.getAttribute('aria-label') || el.getAttribute('title') || el.innerText || '').trim();
		if (existing) continue;
		const icon = el.querySelector('i[class*="ti-"]');
		if (!icon) continue;
		const cls = Array.from(icon.classList).find((c) => c.startsWith('ti-') && c !== 'ti-fw');
		if (cls && ICON_LABELS[cls]) el.setAttribute('aria-label', ICON_LABELS[cls]);
	}
	for (const img of root.querySelectorAll('button img[alt=""]')) {
		const btn = img.closest('button');
		if (btn && !btn.getAttribute('aria-label')) btn.setAttribute('aria-label', '服务器首页');
	}
}

let labelScheduled = false;
function scheduleLabels() {
	if (labelScheduled) return;
	labelScheduled = true;
	setTimeout(() => {
		labelScheduled = false;
		labelIcons(document);
	}, 100);
}

labelIcons(document);
// The Dopame runtime's MutationObserver instances may lack observe() (see
// fix.md F-039): guard it, and always keep a periodic rescan as fallback so
// controls rendered after this script ran (e.g. the navbar of a second
// window) still get names.
try {
	new MutationObserver(scheduleLabels).observe(document.body, { childList: true, subtree: true });
} catch {
	// fall through to the interval below
}
setInterval(() => labelIcons(document), 2000);
