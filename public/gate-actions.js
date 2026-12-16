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

// Gate-page copy (generated from patches/dopame-actions.js): wrap handlers
// so loading.html does not navigate away mid-call, and wait for the backend
// to be ready before calling through (cold action calls).
try {
  const _dopameHandle = actions.handle.bind(actions);
  async function _dopameWaitForBackend() {
    if (typeof window.__dopameWhenReady === 'function') { await window.__dopameWhenReady(); return; }
    for (;;) {
      try {
        const r = await fetch('/__dopame_ready', { cache: 'no-store' });
        if (r.ok) { const j = await r.json(); if (j && j.ready) return; }
      } catch (e) {}
      await new Promise((r) => setTimeout(r, 200));
    }
  }
  actions.handle = (name, handler) => _dopameHandle(name, async (args, call) => {
    window.__dopameBusy = (window.__dopameBusy || 0) + 1;
    try { await _dopameWaitForBackend(); return await handler(args, call); }
    finally { window.__dopameBusy = Math.max(0, (window.__dopameBusy || 1) - 1); }
  });
} catch (e) { console.error('gate wrap failed', e); }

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

	let res;
	try {
		res = await fetch(`/api/${endpoint}`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ i: token, ...body }),
		});
	} catch {
		const err = new Error('Could not reach the Misskey backend.');
		err.code = 'network_error';
		throw err;
	}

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

function requireArgs(args) {
	if (args == null) return {};
	if (typeof args !== 'object' || Array.isArray(args)) {
		const err = new Error('Arguments must be a JSON object.');
		err.code = 'invalid_args';
		throw err;
	}
	return args;
}

function requireText(text) {
	if (typeof text !== 'string' || text.trim().length === 0) {
		const err = new Error('`text` must be a non-empty string.');
		err.code = 'invalid_text';
		throw err;
	}
	return text;
}

function requireId(value, name, code) {
	if (typeof value !== 'string' || value.trim().length === 0) {
		const err = new Error(`\`${name}\` must be a non-empty string.`);
		err.code = code;
		throw err;
	}
	return value.trim();
}

const VISIBILITIES = new Set(['public', 'home', 'followers']);

function requireVisibility(value) {
	if (value == null) return 'public';
	if (typeof value !== 'string' || !VISIBILITIES.has(value)) {
		const err = new Error('`visibility` must be one of public, home, followers.');
		err.code = 'invalid_visibility';
		throw err;
	}
	return value;
}

actions.handle('create_note', async (args) => {
	try {
		args = requireArgs(args);
		const text = requireText(args.text);
		const visibility = requireVisibility(args.visibility);
		if (args.cw != null && typeof args.cw !== 'string') {
			const err = new Error('`cw` must be a string when provided.');
			err.code = 'invalid_cw';
			throw err;
		}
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
		args = requireArgs(args);
		const text = requireText(args.text);
		const noteId = requireId(args.noteId, 'noteId', 'invalid_note_id');
		const visibility = requireVisibility(args.visibility);
		const res = await api('notes/create', { text, visibility, replyId: noteId });
		const note = res.createdNote;
		return ok({ id: note.id, text: note.text, replyId: note.replyId, createdAt: note.createdAt });
	} catch (err) {
		return fail(err);
	}
});

actions.handle('react_note', async (args) => {
	try {
		args = requireArgs(args);
		const noteId = requireId(args.noteId, 'noteId', 'invalid_note_id');
		if (typeof args.reaction !== 'string' || args.reaction.trim().length === 0) {
			const err = new Error('`reaction` must be a non-empty string.');
			err.code = 'invalid_reaction';
			throw err;
		}
		const reaction = args.reaction.trim();
		await api('notes/reactions/create', { noteId, reaction });
		return ok({ noteId, reaction });
	} catch (err) {
		return fail(err);
	}
});

actions.handle('follow_user', async (args) => {
	try {
		args = requireArgs(args);
		const username = typeof args.username === 'string' ? args.username.trim() : '';
		if (username.length === 0 || /\s/.test(username)) {
			const err = new Error('`username` must be a non-empty username without spaces.');
			err.code = 'invalid_username';
			throw err;
		}
		if (args.host != null && typeof args.host !== 'string') {
			const err = new Error('`host` must be a string when provided.');
			err.code = 'invalid_host';
			throw err;
		}
		const host = typeof args.host === 'string' && args.host.trim().length > 0 ? args.host.trim() : null;
		const user = await api('users/show', { username, host });
		await api('following/create', { userId: user.id });
		return ok({ id: user.id, username: user.username, host: user.host, name: user.name });
	} catch (err) {
		return fail(err);
	}
});

actions.handle('get_timeline', async (args) => {
	try {
		args = requireArgs(args);
		let limit = 10;
		if (args.limit !== undefined) {
			if (!Number.isInteger(args.limit) || args.limit < 1 || args.limit > 50) {
				const err = new Error('`limit` must be an integer between 1 and 50.');
				err.code = 'invalid_limit';
				throw err;
			}
			limit = args.limit;
		}
		const notes = await api('notes/timeline', { limit });
		return ok({
			notes: notes.map(note => ({
				id: note.id,
				text: note.text,
				cw: note.cw,
				createdAt: note.createdAt,
				username: note.user && note.user.username,
				name: note.user && note.user.name,
				reactions: note.reactions || {},
			})),
		});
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

// --- External links -------------------------------------------------------
// Dopame OS opens http(s) links of other origins and mailto: links with the
// system's default handler (openFiles capability) instead of navigating this
// window away. Same-origin links are left to Misskey's SPA router.
(function installExternalLinks() {
	const nativeOpen = window.open;
	function externalUrl(href) {
		try {
			const url = new URL(String(href), location.href);
			if (url.protocol === 'mailto:') return url.href;
			if ((url.protocol === 'http:' || url.protocol === 'https:') && url.origin !== location.origin) return url.href;
		} catch {
			// not a URL
		}
		return null;
	}
	function openOutside(url) {
		Promise.resolve()
			.then(() => open({ kind: 'open-link', url }))
			.catch((err) => {
				console.warn('[dopame] could not open link ' + url + ': ' + (err && err.message));
				try {
					nativeOpen.call(window, url, '_blank');
				} catch (e) {
					console.warn('[dopame] window.open failed: ' + (e && e.message));
				}
			});
	}
	function onLinkClick(button) {
		return function (event) {
			if (event.defaultPrevented || event.button !== button) return;
			if (event.ctrlKey || event.shiftKey || event.altKey || event.metaKey) return;
			const a = event.target && event.target.closest ? event.target.closest('a[href]') : null;
			if (!a || a.hasAttribute('download')) return;
			const url = externalUrl(a.href);
			if (!url) return;
			event.preventDefault();
			openOutside(url);
		};
	}
	document.addEventListener('click', onLinkClick(0));
	document.addEventListener('auxclick', onLinkClick(1));
	window.open = function (url, ...rest) {
		const external = url ? externalUrl(url) : null;
		if (!external) return nativeOpen.apply(window, [url, ...rest]);
		openOutside(external);
		return null;
	};
})();

// --- Chart data cache & accessible canvas summaries ----------------------
// Chart.js keeps its instances private; cache the JSON responses the admin
// charts fetch so each canvas can get a readable aria-label with real numbers.
const chartData = (window.__dopameChartData = window.__dopameChartData || {});
(function interceptChartFetch() {
	if (window.__dopameFetchPatched) return;
	window.__dopameFetchPatched = true;
	const original = window.fetch.bind(window);
	window.fetch = function (input, init) {
		return original(input, init).then((res) => {
			try {
				const raw = typeof input === 'string' ? input : (input && input.url) || '';
				const url = new URL(raw, location.href);
				const path = url.pathname + url.search;
				let key = null;
				if (path.startsWith('/api/charts/active-users')) key = 'activeUsers';
				else if (path.startsWith('/api/charts/ap-request')) key = 'apRequest';
				else if (path.startsWith('/api/charts/federation')) key = 'federation';
				else if (path.startsWith('/api/charts/notes')) key = 'notes';
				else if (path.startsWith('/api/charts/users')) key = 'users';
				else if (path.startsWith('/api/retention')) key = 'retention';
				else if (path.startsWith('/api/stats')) key = 'stats';
				if (key && res && res.ok && typeof res.clone === 'function') {
					res.clone().json().then((data) => {
						chartData[key] = data;
						scheduleLabels();
					}).catch(() => {});
				}
			} catch {
				// never interfere with app requests
			}
			return res;
		});
	};
})();

function lastValue(values) {
	if (!Array.isArray(values) || values.length === 0) return 0;
	const v = values[values.length - 1];
	return typeof v === 'number' ? v : 0;
}

function chartDescription(title) {
	const t = (title || '').trim();
	const active = chartData.activeUsers;
	const retention = chartData.retention;
	const ap = chartData.apRequest;
	const federation = chartData.federation;
	if (/^Heatmap$/i.test(t) || /热力图/.test(t)) {
		const values = active && Array.isArray(active.readWrite) ? active.readWrite : [];
		if (values.length === 0) return '活跃用户热力图：暂无数据';
		const max = Math.max(...values.map((v) => Number(v) || 0));
		const total = values.reduce((sum, v) => sum + (Number(v) || 0), 0);
		return `活跃用户热力图：${values.length} 天数据，最近一天 ${lastValue(values)}，峰值 ${max}，合计 ${total}`;
	}
	if (/Active users/i.test(t)) {
		const values = active && Array.isArray(active.readWrite) ? active.readWrite : [];
		if (values.length === 0) return '活跃用户折线图：暂无数据';
		const max = Math.max(...values.map((v) => Number(v) || 0));
		return `活跃用户折线图：${values.length} 天数据，最近一天 ${lastValue(values)}，峰值 ${max}`;
	}
	if (/Retention/i.test(t)) {
		if (!Array.isArray(retention) || retention.length === 0) return '留存率图表：暂无数据';
		const first = retention[0];
		const users = first && typeof first.users === 'number' ? first.users : 0;
		const days = retention.length;
		return `留存率图表：${days} 天队列，首个队列 ${users} 名用户`;
	}
	if (/Ap requests/i.test(t)) {
		if (!ap) return 'ActivityPub 请求图表：暂无数据';
		return `ActivityPub 请求图表：最近一天入站 ${lastValue(ap.inboxReceived)}，投递成功 ${lastValue(ap.deliverSucceeded)}，投递失败 ${lastValue(ap.deliverFailed)}`;
	}
	if (/Federation/i.test(t)) {
		if (!federation) return '联邦图表：暂无数据';
		return `联邦图表：最近一天订阅 ${lastValue(federation.sub)}，发布 ${lastValue(federation.pub)}`;
	}
	if (!t) return '统计图表';
	if (/queue/i.test(t)) return `${t} 队列状态图表`;
	return `${t} 图表`;
}

function labelCanvases(root) {
	for (const canvas of root.querySelectorAll('canvas')) {
		if (canvas.width < 100 || canvas.height < 40) continue;
		let title = '';
		const item = canvas.closest('.item');
		if (item) {
			const head = item.querySelector('header, h1, h2, h3, h4, [class*="header"], [class*="title"]');
			if (head) title = (head.innerText || '').trim().split('\n')[0].slice(0, 40);
			if (!title) title = (item.innerText || '').trim().split('\n')[0].slice(0, 40);
		}
		if (!title) {
			let node = canvas.parentElement;
			for (let depth = 0; depth < 7 && !title && node; depth++) {
				const head = node.querySelector(':scope > header, :scope > h1, :scope > h2, :scope > h3, :scope > h4, :scope > [class*="header"], :scope > [class*="title"]');
				if (head) title = (head.innerText || '').trim().split('\n')[0].slice(0, 40);
				if (!title) {
					const lines = (node.innerText || '').trim().split('\n').map((s) => s.trim()).filter(Boolean);
					if (lines.length > 0) title = lines[0].slice(0, 40);
				}
				node = node.parentElement;
			}
		}
		const label = chartDescription(title);
		canvas.setAttribute('role', 'img');
		if (canvas.getAttribute('aria-label') !== label) canvas.setAttribute('aria-label', label);
	}
}

// --- Semantic labels -----------------------------------------------------
// Misskey renders many icon-only buttons as <i class="ti ti-..."> without an
// accessible name. The Dopame semantic tree needs a name for each control, so
// add aria-label from the icon class. This runs in the page and does not change
// what the button does.
const ICON_LABELS = {
	'ti-arrow-back-up': '回复',
	'ti-repeat': '转发',
	'ti-plus': '添加',
	'ti-minus': '移除',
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
	'ti-photo-plus': '上传图片',
	'ti-cloud-download': '从网盘选择文件',
	'ti-chart-arrows': '投票',
	'ti-mood-happy': '表情',
	'ti-plug': '插件',
	'ti-mood-sad': '表情',
	'ti-file-upload': '上传文件',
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
	'ti-circle-arrow-up': '向上箭头',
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
	'ti-picture-in-picture': '画中画',
	'ti-player-stop': '停止',
	'ti-player-track-next': '下一个',
	'ti-rocket-off': '火箭（关闭）',
	'ti-user-circle': '用户头像',
	'ti-volume-3': '音量调大',

};


function labelInputs(root) {
	for (const el of root.querySelectorAll('input, textarea, select')) {
		const type = (el.getAttribute('type') || '').toLowerCase();
		if (type === 'hidden' || type === 'file' || type === 'checkbox' || type === 'radio' || type === 'submit' || type === 'button') continue;
		if (el.getAttribute('aria-label') || el.getAttribute('title') || el.getAttribute('placeholder') || el.getAttribute('aria-labelledby')) continue;
		if (el.labels && el.labels.length > 0) continue;
		let name = '';
		let node = el.parentElement;
		for (let depth = 0; depth < 4 && !name && node && node.parentElement; depth++) {
			const parent = node.parentElement;
			for (let sib = node.previousElementSibling; sib; sib = sib.previousElementSibling) {
				const text = (sib.innerText || '').trim().split('\n').map((s) => s.trim()).find(Boolean);
				if (text && text.length <= 40 && !/[。！？!?]$/.test(text)) { name = text; break; }
			}
			node = parent;
		}
		if (!name && el.id) {
			const lab = root.querySelector('label[for="' + el.id + '"]');
			if (lab) name = (lab.innerText || '').trim();
		}
		if (!name) {
			const scope = el.closest('form, [role="search"], [role="dialog"], section, main');
			const scopeText = scope ? (scope.innerText || '').slice(0, 300) : '';
			if (type === 'search' || /搜索|检索|search/i.test(scopeText)) name = '搜索内容';
			else if (type === 'password') name = '密码';
			else if (type === 'email') name = '电子邮件';
			else if (type === 'url') name = '链接地址';
			else if (type === 'number') name = '数字输入';
			else if (el.tagName === 'TEXTAREA') name = '文本输入';
			else if (el.tagName === 'SELECT') name = '选择项';
			else name = '文本输入';
		}
		el.setAttribute('aria-label', name);
	}
}

function iconContextLabel(el, cls) {
	const path = location.pathname;
	if (cls === 'ti-plus' || cls === 'ti-minus') {
		const verb = cls === 'ti-plus' ? '添加' : '移除';
		if (path === '/admin/users') {
			const parent = el.parentElement;
			if (parent) {
				const buttons = Array.from(parent.querySelectorAll(':scope > button'));
				const idx = buttons.indexOf(el);
				if (idx >= 0 && buttons.length === 3) return ['搜索用户', '添加用户', '查找用户'][idx];
			}
			return `${verb}用户`;
		}
		if (path.startsWith('/admin/emoji')) return `${verb}表情符号`;
		if (path.startsWith('/admin/announcements')) return `${verb}公告`;
		if (path.startsWith('/admin/relays')) return `${verb}中继`;
		if (path.startsWith('/admin/roles')) return `${verb}角色`;
		if (path.startsWith('/admin/')) return verb;
		const noteContext = el.closest('[class*="reaction"], [class*="Reaction"], [class*="emoji"], [class*="note"], [class*="Note"]');
		if (noteContext) return cls === 'ti-plus' ? '添加回应' : '移除回应';
		return verb;
	}
	if (cls === 'ti-search' && path === '/admin/users') {
		const parent = el.parentElement;
		if (parent) {
			const buttons = Array.from(parent.querySelectorAll(':scope > button'));
			const idx = buttons.indexOf(el);
			if (idx >= 0 && buttons.length === 3) return ['搜索用户', '添加用户', '查找用户'][idx];
		}
	}
	return null;
}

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
		if (cls) el.setAttribute('aria-label', iconContextLabel(el, cls) || ICON_LABELS[cls] || cls.replace(/^ti-/, '').replace(/-/g, ' '));
	}
	for (const img of root.querySelectorAll('button img[alt=""]')) {
		const btn = img.closest('button');
		if (btn && !btn.getAttribute('aria-label') && !btn.closest('menu, [role="menu"], [role="menuitem"]') && !(btn.innerText || '').trim()) btn.setAttribute('aria-label', '服务器首页');
	}
	labelInputs(root);
	labelCanvases(root);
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
