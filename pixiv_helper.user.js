// ==UserScript==
// @name         Pixiv 助手
// @namespace    http://tampermonkey.net/
// @version      1.0
// @name:en      Pixiv Helper
// @description:en Bookmark dialog, popular+no-manga default, mode chips, hover preview, new-tab open, keyboard nav, advanced search (+/-), settings panel
// @description  接管爱心的收藏/编辑窗口 + 默认热门且不含漫画 + 全年龄/R-18/混合 + 悬停预览 + 新标签页打开 + 键盘翻页 + 高级搜索(+/-) + 设置面板
// @author
// @match        https://www.pixiv.net/*
// @updateURL    https://raw.githubusercontent.com/HungryNeko/Pixiv_Helper/main/pixiv_helper.user.js
// @downloadURL  https://raw.githubusercontent.com/HungryNeko/Pixiv_Helper/main/pixiv_helper.user.js
// @grant        none
// ==/UserScript==

(function () {
'use strict';

/* ================= 语言：按浏览器语言自动切换 中文 / English ================= */
var ZH = /^zh/i.test(navigator.language || '');
function L(zh, en) { return ZH ? zh : en; }

/* ================= 基础工具 ================= */
function el(tag, style, text) {
    var e = document.createElement(tag);
    if (style) Object.assign(e.style, style);
    if (text != null) e.textContent = text;
    return e;
}

function ajaxJson(url) {
    return fetch(url, { credentials: 'same-origin' })
        .then(function (r) { return r.json(); })
        .then(function (j) {
            if (j.error) throw new Error(j.message || L('请求失败', 'Request failed'));
            return j;
        });
}

function toast(msg) {
    var t = el('div', {
        position: 'fixed', left: '50%', bottom: '80px', transform: 'translateX(-50%)',
        background: 'rgba(0,0,0,0.8)', color: '#fff', padding: '8px 18px',
        borderRadius: '18px', fontSize: '14px', zIndex: '10001'
    }, msg);
    document.body.appendChild(t);
    setTimeout(function () { t.remove(); }, 2000);
}

/* ================= 设置 ================= */
var FEATURES = [
    ['hot', L('搜索默认按热门排序', 'Search: popular first by default')],
    ['noManga', L('搜索默认不含漫画', 'Search: exclude manga by default')],
    ['modes', L('筛选行：全年龄 / R-18 / 混合', 'Filter row: All ages / R-18 / Mixed')],
    ['heart', L('点爱心：弹出收藏/编辑窗口', 'Heart: open bookmark/edit dialog')],
    ['preview', L('悬停预览原图，滚轮翻页', 'Hover preview of originals, wheel to flip pages')],
    ['newTab', L('点作品：在新标签页打开', 'Click a work: open in new tab')],
    ['keynav', L('作品页 ← → 键翻页', 'Artwork page: ← → keys to switch works')],
    ['adv', L('高级搜索：+必须含 / -排除', 'Advanced search: +must include / -exclude')]
];
var cfg = { hot: 1, noManga: 1, modes: 1, heart: 1, preview: 1, newTab: 1, keynav: 1, adv: 1, navSource: 'search' };
try { Object.assign(cfg, JSON.parse(localStorage.getItem('hs_cfg') || '{}')); } catch (e) { }
function saveCfg() { try { localStorage.setItem('hs_cfg', JSON.stringify(cfg)); } catch (e) { } }

/* ================= 当前作品 ================= */
function getWorkInfo() {
    var m = location.pathname.match(/\/artworks\/(\d+)/);
    if (m) return { type: 'illust', id: m[1] };
    if (/\/novel\/show\.php$/.test(location.pathname)) {
        var id = new URLSearchParams(location.search).get('id');
        if (id) return { type: 'novel', id: id };
    }
    return null;
}

/* ================= 收藏弹窗 ================= */
var dialogEl = null, dialogKey = null;

function closeDialog() {
    if (dialogEl) { dialogEl.remove(); dialogEl = null; }
    if (dialogKey) { document.removeEventListener('keydown', dialogKey, true); dialogKey = null; }
}

// 旧版收藏编辑页：带 token 的表单，已收藏时还能读到现有标签
function legacyUrl(work) {
    return work.type === 'novel'
        ? '/novel/bookmark_add.php?id=' + work.id
        : '/bookmark_add.php?type=illust&illust_id=' + work.id;
}

function formData(form, pageUrl) {
    var data = new URLSearchParams();
    Array.prototype.forEach.call(form.querySelectorAll('input,textarea,select'), function (i) {
        if (!i.name || i.type === 'submit' || i.type === 'button') return;
        if ((i.type === 'radio' || i.type === 'checkbox') && !i.checked) return;
        data.append(i.name, i.value);
    });
    return { url: new URL(form.getAttribute('action') || pageUrl, location.origin + pageUrl).href, data: data };
}

function loadLegacy(work) {
    var url = legacyUrl(work);
    return fetch(url, { credentials: 'same-origin' })
        .then(function (r) { return r.text(); })
        .then(function (html) {
            var doc = new DOMParser().parseFromString(html, 'text/html');
            var addForm = null, delForm = null;
            Array.prototype.forEach.call(doc.querySelectorAll('form'), function (f) {
                if (f.querySelector('input[name="del"]') && f.querySelector('input[name="book_id[]"]')) delForm = f;
                else if (f.querySelector('input[name="tag"]') && f.querySelector('input[name="tt"]')) addForm = f;
            });
            if (!addForm) throw new Error(L('读取收藏信息失败，请确认已登录', 'Failed to load bookmark info. Are you logged in?'));
            var tagInput = addForm.querySelector('input[name="tag"]');
            var checked = addForm.querySelector('input[name="restrict"]:checked');
            var commentInput = addForm.querySelector('input[name="comment"]');
            return {
                url: url, addForm: addForm, delForm: delForm,
                bookmarked: !!delForm,
                tags: (tagInput.value || '').split(/\s+/).filter(Boolean),
                restrict: checked ? Number(checked.value) : 0,
                comment: commentInput ? commentInput.value : ''
            };
        });
}

function workApi(work) {
    return ajaxJson((work.type === 'novel' ? '/ajax/novel/' : '/ajax/illust/') + work.id + '?lang=zh');
}

function bookmarkState(work) {
    return workApi(work).then(function (j) { return j.body && j.body.bookmarkData; });
}

function postForm(f) {
    return fetch(f.url, {
        method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8' },
        body: f.data.toString()
    }).then(function (r) { if (!r.ok) throw new Error(L('服务器返回 ', 'Server returned ') + r.status); });
}

// 标签字号：按使用次数缩放（和原版一样，用得多的更大）
function tagSize(cnt, max) {
    if (!max || !cnt) return 12;
    return Math.round(12 + 10 * Math.log(cnt + 1) / Math.log(max + 1));
}

function openBookmarkDialog(work, heart) {
    closeDialog();
    var isNovel = work.type === 'novel';
    var uid = window.dataLayer && window.dataLayer[0] && window.dataLayer[0].user_id;
    var workTags = [];              // 作品自带标签
    var myTags = [];                // [{tag,cnt}] 我用过的收藏标签，按次数从多到少
    var selected = new Set(), restrict = 0, comment = '', legacy = null, busy = false;

    var overlay = el('div', {
        position: 'fixed', top: '0', left: '0', right: '0', bottom: '0',
        background: 'rgba(0,0,0,0.5)', zIndex: '10000',
        display: 'flex', alignItems: 'center', justifyContent: 'center'
    });
    var card = el('div', {
        background: '#fff', color: '#222', borderRadius: '12px', padding: '16px',
        width: 'min(520px, 94vw)', maxHeight: '86vh', overflowY: 'auto',
        boxShadow: '0 8px 32px rgba(0,0,0,0.4)', fontSize: '14px', boxSizing: 'border-box'
    });
    overlay.appendChild(card);
    overlay.addEventListener('mousedown', function (e) { if (e.target === overlay) closeDialog(); });

    var title = el('div', { fontSize: '16px', fontWeight: 'bold', marginBottom: '12px' }, isNovel ? L('收藏小说', 'Bookmark novel') : L('收藏插画', 'Bookmark illustration'));
    card.appendChild(title);

    var seg = el('div', { display: 'flex', gap: '8px', marginBottom: '10px' });
    var segBtns = [[0, L('公开', 'Public')], [1, L('非公开', 'Private')]].map(function (s) {
        var b = el('button', { padding: '4px 14px', borderRadius: '14px', border: '1px solid #ccc', cursor: 'pointer', fontSize: '13px' }, s[1]);
        b.addEventListener('click', function () { restrict = s[0]; paintSeg(); });
        seg.appendChild(b);
        return b;
    });
    function paintSeg() {
        segBtns.forEach(function (b, i) {
            var on = (i === restrict);
            b.style.background = on ? '#007AFF' : '#f2f2f2';
            b.style.color = on ? '#fff' : '#333';
        });
    }
    card.appendChild(seg);

    var input = el('input', {
        width: '100%', boxSizing: 'border-box', padding: '6px 10px',
        border: '1px solid #ccc', borderRadius: '6px', fontSize: '14px', background: '#fff', color: '#222'
    });
    input.placeholder = L('搜索标签，回车新建（最多选 10 个）', 'Search tags, Enter to create (max 10)');
    card.appendChild(input);

    var secStyle = { fontSize: '12px', color: '#888', margin: '10px 0 4px' };
    var boxStyle = { display: 'flex', flexWrap: 'wrap', gap: '4px 8px', alignItems: 'baseline', maxHeight: '170px', overflowY: 'auto' };
    card.appendChild(el('div', secStyle, L('作品标签', 'Work tags')));
    var workBox = el('div', boxStyle);
    card.appendChild(workBox);
    card.appendChild(el('div', secStyle, L('我的收藏标签（越常用越大）', 'My bookmark tags (bigger = used more)')));
    var myBox = el('div', boxStyle);
    card.appendChild(myBox);

    var status = el('div', { minHeight: '18px', fontSize: '12px', margin: '8px 0 10px' });
    card.appendChild(status);
    function setStatus(msg, ok) {
        status.textContent = msg || '';
        status.style.color = ok ? '#1a7f37' : '#d33';
    }

    function mkBtn(text, bg, color) {
        return el('button', {
            padding: '6px 18px', borderRadius: '16px', border: 'none', cursor: 'pointer',
            fontSize: '14px', background: bg, color: color
        }, text);
    }
    var row = el('div', { display: 'flex', justifyContent: 'flex-end', gap: '8px' });
    var delBtn = mkBtn(L('取消收藏', 'Remove'), '#d33', '#fff');
    var closeBtn = mkBtn(L('关闭', 'Close'), '#eee', '#333');
    var saveBtn = mkBtn(L('收藏', 'Bookmark'), '#007AFF', '#fff');
    delBtn.style.display = 'none';
    saveBtn.disabled = true; saveBtn.style.opacity = '0.4';
    row.appendChild(delBtn); row.appendChild(closeBtn); row.appendChild(saveBtn);
    card.appendChild(row);

    function toggle(t) {
        if (selected.has(t)) selected.delete(t);
        else if (selected.size >= 10) { setStatus(L('最多选择 10 个标签', 'At most 10 tags'), false); return; }
        else selected.add(t);
        setStatus('');
        render();
    }

    function chip(t, size, bold) {
        var on = selected.has(t);
        var c = el('span', {
            padding: '1px 8px', borderRadius: '12px', cursor: 'pointer',
            fontSize: size + 'px', fontWeight: bold ? 'bold' : 'normal',
            border: '1px solid ' + (on ? '#007AFF' : 'transparent'),
            background: on ? '#007AFF' : '#f2f2f2', color: on ? '#fff' : '#333'
        }, t);
        c.addEventListener('click', function () { toggle(t); });
        return c;
    }

    function render() {
        var q = input.value.trim().toLowerCase();
        function match(t) { return selected.has(t) || !q || t.toLowerCase().indexOf(q) !== -1; }
        workBox.textContent = ''; myBox.textContent = '';
        var wl = workTags.filter(match);
        wl.forEach(function (t) { workBox.appendChild(chip(t, 13, false)); });
        if (!wl.length) workBox.appendChild(el('span', { color: '#aaa', fontSize: '12px' }, L('无', 'None')));
        var max = myTags.length ? myTags[0].cnt : 0;
        var ml = myTags.filter(function (o) { return match(o.tag); });
        ml.forEach(function (o) {
            var s = tagSize(o.cnt, max);
            myBox.appendChild(chip(o.tag, s, s >= 18));
        });
        if (!ml.length) myBox.appendChild(el('span', { color: '#aaa', fontSize: '12px' }, q ? L('没有匹配的，回车新建', 'No match, press Enter to create') : L('无', 'None')));
    }
    input.addEventListener('input', render);
    input.addEventListener('keydown', function (e) {
        if (e.key !== 'Enter' || e.isComposing) return;
        var v = input.value.trim().replace(/\s+/g, '_');
        if (!v) return;
        var lc = v.toLowerCase();
        var exact = myTags.filter(function (o) { return o.tag.toLowerCase() === lc; })[0];
        var name = exact ? exact.tag : (workTags.filter(function (t) { return t.toLowerCase() === lc; })[0] || v);
        if (!exact && workTags.indexOf(name) === -1) myTags.push({ tag: name, cnt: 0 });
        if (selected.size >= 10 && !selected.has(name)) { setStatus(L('最多选择 10 个标签', 'At most 10 tags'), false); return; }
        selected.add(name);
        input.value = '';
        setStatus('');
        render();
    });

    closeBtn.addEventListener('click', closeDialog);

    function finish(wantBookmarked, okMsg) {
        return bookmarkState(work).then(function (bd) {
            if (!!bd !== wantBookmarked) throw new Error(L('提交后状态没变，可能被 Pixiv 拒绝', 'State unchanged after submit; Pixiv may have rejected it'));
            paintHeart(heart, wantBookmarked);
            closeDialog(); toast(okMsg);
        });
    }

    saveBtn.addEventListener('click', function () {
        if (busy || !legacy) return;
        busy = true; setStatus(L('提交中…', 'Submitting…'), true);
        var f = formData(legacy.addForm, legacy.url);
        f.data.set('tag', Array.from(selected).join(' '));
        f.data.set('restrict', String(restrict));
        f.data.set('comment', comment);
        postForm(f).then(function () {
            return finish(true, legacy.bookmarked ? L('已更新收藏', 'Bookmark updated') : L('已收藏', 'Bookmarked'));
        }).catch(function (e) {
            setStatus(e.message, false);
        }).then(function () { busy = false; });
    });

    delBtn.addEventListener('click', function () {
        if (busy || !legacy || !legacy.delForm) return;
        busy = true; setStatus(L('提交中…', 'Submitting…'), true);
        postForm(formData(legacy.delForm, legacy.url)).then(function () {
            return finish(false, L('已取消收藏', 'Bookmark removed'));
        }).catch(function (e) {
            setStatus(e.message, false);
        }).then(function () { busy = false; });
    });

    dialogEl = overlay;
    dialogKey = function (e) { if (e.key === 'Escape') closeDialog(); };
    document.addEventListener('keydown', dialogKey, true);
    document.body.appendChild(overlay);
    paintSeg();
    render();
    input.focus();

    setStatus(L('加载中…', 'Loading…'), true);
    var tagsReq = uid
        ? ajaxJson('/ajax/user/' + uid + '/' + (isNovel ? 'novels' : 'illusts') + '/bookmark/tags?lang=zh').catch(function () { return null; })
        : Promise.resolve(null);
    var infoReq = workApi(work).catch(function () { return null; });
    Promise.all([loadLegacy(work), tagsReq, infoReq]).then(function (res) {
        if (dialogEl !== overlay) return;
        legacy = res[0];
        var skip = ['未分類', '未分类', 'Uncategorized'];

        // 我的收藏标签：公开+非公开的次数相加，按次数从多到少
        var sum = {};
        if (res[1] && res[1].body) {
            (res[1].body.public || []).concat(res[1].body.private || []).forEach(function (t) {
                if (skip.indexOf(t.tag) === -1) sum[t.tag] = (sum[t.tag] || 0) + (t.cnt || 0);
            });
        }
        legacy.tags.forEach(function (t) { if (!(t in sum)) sum[t] = 1; });
        myTags = Object.keys(sum).map(function (t) { return { tag: t, cnt: sum[t] }; })
            .sort(function (a, b) { return b.cnt - a.cnt || (a.tag < b.tag ? -1 : 1); });

        // 作品自带标签
        var wt = res[2] && res[2].body && res[2].body.tags && res[2].body.tags.tags;
        workTags = (wt || []).map(function (o) { return o.tag; });

        legacy.tags.forEach(function (t) { selected.add(t); });
        restrict = legacy.restrict;
        comment = legacy.comment;
        title.textContent = (isNovel ? L('小说', 'Novel') : L('插画', 'Illustration')) + (legacy.bookmarked ? L('：编辑收藏', ': edit bookmark') : L('：添加收藏', ': add bookmark'));
        saveBtn.textContent = legacy.bookmarked ? L('保存修改', 'Save') : L('收藏', 'Bookmark');
        saveBtn.disabled = false; saveBtn.style.opacity = '1';
        delBtn.style.display = legacy.bookmarked ? '' : 'none';
        setStatus('');
        paintSeg();
        render();
    }).catch(function (e) {
        if (dialogEl === overlay) setStatus(e.message, false);
    });
}

/* ================= 接管原生爱心按钮 / 新标签页打开 ================= */
function findHeart(target) {
    var btn = target && target.closest ? target.closest('button,a') : null;
    if (!btn) return null;
    var svg = btn.querySelector('svg[viewBox="0 0 32 32"]');
    if (!svg) return null;
    var ps = svg.querySelectorAll('path');
    for (var i = 0; i < ps.length; i++) {
        if (/M21,5\.5/.test(ps[i].getAttribute('d') || '')) return btn;
    }
    return null;
}

function workFromLink(a) {
    var path = a.pathname || '', m = path.match(/^\/artworks\/(\d+)/);
    if (m) return { type: 'illust', id: m[1] };
    if (path === '/novel/show.php') {
        var id = new URLSearchParams(a.search).get('id');
        if (id) return { type: 'novel', id: id };
    }
    return null;
}

function workOfHeart(btn) {
    var href = btn.tagName === 'A' ? btn.getAttribute('href') || '' : '';
    var m = href.match(/illust_id=(\d+)/);
    if (m) return { type: 'illust', id: m[1] };
    m = href.match(/bookmark_add\.php\?id=(\d+)/);
    if (m && /novel/.test(href)) return { type: 'novel', id: m[1] };
    // 往上找只含一个作品的容器（缩略图卡片）；找不到就是当前作品页的大爱心
    var node = btn.parentElement;
    for (var i = 0; i < 6 && node; i++, node = node.parentElement) {
        var links = node.querySelectorAll('a[href^="/artworks/"],a[href^="/novel/show.php"]');
        var ids = {}, last = null, n = 0;
        Array.prototype.forEach.call(links, function (a) {
            var w = workFromLink(a);
            if (w && !ids[w.type + w.id]) { ids[w.type + w.id] = 1; n++; last = w; }
        });
        if (n === 1) return last;
        if (n > 1) break;
    }
    return getWorkInfo();
}

// 弹窗改完后，只改那颗心的颜色，不换图标
function paintHeart(btn, on) {
    if (!btn || !btn.isConnected) return;
    var svg = btn.querySelector('svg');
    if (!svg) return;
    var inner = svg.querySelector('path[class*="charcoal"]');
    svg.style.color = on ? '#ff4060' : '#1f1f1f';
    if (inner) inner.style.fill = on ? '#ff4060' : '';
}

document.addEventListener('click', function (e) {
    var heart = findHeart(e.target);
    if (heart) {
        if (!cfg.heart) return;
        var work = workOfHeart(heart);
        if (!work) return;
        e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation();
        openBookmarkDialog(work, heart);
        return;
    }
    if (!cfg.newTab || e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
    var a = e.target.closest ? e.target.closest('a[href]') : null;
    if (!a || a.target === '_blank' || a.origin !== location.origin) return;
    var w = workFromLink(a);
    if (!w) return;
    var cur = getWorkInfo();
    if (cur && cur.type === w.type && cur.id === w.id) return;
    e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation();
    window.open(a.href, '_blank');
}, true);

/* ================= 搜索：默认热门 + 不含漫画 ================= */
var SEARCH_RE = /^\/(?:[a-z]{2}(?:_[a-z]{2})?\/)?(?:search|tags\/[^/]+\/(?:artworks|illustrations|manga|ugoira|novels))\/?$/;
var NAV_TYPE = (performance.getEntriesByType('navigation')[0] || {}).type;
var lastHref = null, lastKey = null;

// 搜索参数：标签页(/tags/词/artworks)的关键词在路径里，这里统一补成 q / type
function searchParams() {
    var p = new URLSearchParams(location.search);
    var m = location.pathname.match(/\/tags\/([^/]+)\/(artworks|illustrations|manga|ugoira|novels)\/?$/);
    if (m) {
        if (!p.has('q')) { try { p.set('q', decodeURIComponent(m[1])); } catch (e) { p.set('q', m[1]); } }
        if (!p.has('type')) p.set('type', { artworks: 'artwork', illustrations: 'illust', manga: 'manga', ugoira: 'ugoira', novels: 'novel' }[m[2]]);
    }
    return p;
}
function isSearchPage() { return SEARCH_RE.test(location.pathname); }
function searchKey() {
    var p = new URLSearchParams(location.search);
    return location.pathname + '|' + (p.get('q') || '');
}

function onUrlChange() {
    if (location.href === lastHref) return;
    lastHref = location.href;

    var key = searchKey();
    var changed = (key !== lastKey);
    // 首次加载：仅"新打开"才自动改（F5 刷新/前进后退不动，免得覆盖手动选的）
    var allowAuto = (lastKey === null) ? (NAV_TYPE === 'navigate') : changed;
    lastKey = key;
    if (changed) { hidePreview(); closeDialog(); }

    if (allowAuto && isSearchPage()) {
        var p = new URLSearchParams(location.search), path = location.pathname, mod = false;
        if (cfg.hot && !p.has('order')) { p.set('order', 'popular_d'); mod = true; }
        if (cfg.noManga) {
            var t = p.get('type');
            if (/^\/search\/?$/.test(path) && (!t || t === 'artwork')) { p.set('type', 'illust_ugoira'); mod = true; }
            if (/\/tags\/[^/]+\/artworks\/?$/.test(path)) { path = path.replace(/\/artworks\/?$/, '/illustrations'); mod = true; }
        }
        if (mod) {
            location.replace(path + '?' + p.toString() + location.hash);
            return;
        }
    }
    updateUI();
}

['pushState', 'replaceState'].forEach(function (fn) {
    var orig = history[fn];
    history[fn] = function () {
        var ret = orig.apply(this, arguments);
        setTimeout(onUrlChange, 0);
        return ret;
    };
});
window.addEventListener('popstate', onUrlChange);

/* ================= 搜索：全年龄 / R-18 / 混合（放进页面自带筛选行） ================= */
// 混合 = 网址里不带 mode（Pixiv 默认就是混合，没有 mode=all）
var MODES = [['safe', L('全年龄', 'All ages')], ['r18', 'R-18'], ['all', L('混合', 'Mixed')]];

function modeHref(mode) {
    var p = new URLSearchParams(location.search);
    if (mode === 'all') p.delete('mode'); else p.set('mode', mode);
    p.delete('p'); p.delete('r');
    if (!p.has('order')) p.set('order', 'date_d');  // 保持当前"最新"排序，不被自动改成热门
    return location.pathname + '?' + p.toString();
}

function ensureModeChips() {
    var anyChip = document.querySelector('a[data-ga4-label="suggest_chip"]:not([data-hs])');
    var box = anyChip && anyChip.parentElement;
    if (!box) return;
    var show = cfg.modes && isSearchPage();
    Array.prototype.forEach.call(box.querySelectorAll('a[data-ga4-label="suggest_chip"]:not([data-hs])'), function (a) {
        var id = a.getAttribute('data-ga4-entity-id') || '';
        if (!/all-ages|r-?18/i.test(id)) return;
        if (show) { a.style.display = 'none'; a.setAttribute('data-hs-hid', '1'); }
        else if (a.getAttribute('data-hs-hid')) { a.style.display = ''; a.removeAttribute('data-hs-hid'); }
    });
    var mine = box.querySelectorAll('a[data-hs]');
    if (!show) { Array.prototype.forEach.call(mine, function (a) { a.remove(); }); return; }
    if (mine.length !== MODES.length) {
        Array.prototype.forEach.call(mine, function (a) { a.remove(); });
        MODES.forEach(function (m) {
            var a = anyChip.cloneNode(true);
            a.setAttribute('data-hs', m[0]);
            a.removeAttribute('data-ga4-entity-id');
            a.removeAttribute('data-hs-hid');
            a.style.display = '';
            var b = a.querySelector('button');
            if (b) b.textContent = m[1];
            a.addEventListener('click', function (e) {
                e.preventDefault();
                location.href = modeHref(m[0]);
            });
            box.appendChild(a);
        });
    }
    var cur = new URLSearchParams(location.search).get('mode') || 'all';
    Array.prototype.forEach.call(box.querySelectorAll('a[data-hs]'), function (a) {
        var on = a.getAttribute('data-hs') === cur;
        a.setAttribute('href', modeHref(a.getAttribute('data-hs')));
        var b = a.querySelector('button');
        if (b) { b.style.color = on ? '#0096fa' : ''; b.style.backgroundColor = on ? 'rgba(0,150,250,0.15)' : ''; }
    });
}

/* ================= 高级搜索：+必须含 / -排除 ================= */
function normT(s) { return String(s).normalize('NFKC').toLowerCase(); }

function parseQ(q) {
    var r = { pos: [], neg: [], req: [] };
    (q || '').split(/\s+/).filter(Boolean).forEach(function (t) {
        if (t.length > 1 && t[0] === '-') r.neg.push(t.slice(1));
        else if (t.length > 1 && t[0] === '+') { r.req.push(t.slice(1)); r.pos.push(t.slice(1)); }
        else r.pos.push(t);
    });
    return r;
}

function searchApi(search, p) {
    var type = search.get('type') || 'artwork';
    var Q = parseQ(search.get('q'));
    var word = Q.pos.concat(Q.neg.map(function (x) { return '-' + x; })).join(' ');
    var path = type === 'manga' ? 'manga' : (type === 'artwork' ? 'artworks' : 'illustrations');
    var ps = new URLSearchParams();
    search.forEach(function (v, k) {
        if (['q', 'type', 's_mode', 'p', 'r', 'word'].indexOf(k) === -1) ps.set(k, v);
    });
    if (!ps.has('mode')) ps.set('mode', 'all');      // 接口要求必须带，网址里不用
    if (!ps.has('csw')) ps.set('csw', '0');
    var sm = search.get('s_mode') || 'tag';
    ps.set('s_mode', sm === 'tag_full' ? 's_tag_full' : (sm === 'tag_tc' ? 's_tc' : 's_tag'));
    if (path === 'illustrations') ps.set('type', 'illust_and_ugoira');
    ps.set('p', p);
    ps.set('lang', 'zh');
    return '/ajax/search/' + path + '/' + encodeURIComponent(word) + '?' + ps.toString();
}

function passes(item, Q, sm) {
    var tags = (item.tags || []).map(normT), i;
    for (i = 0; i < Q.neg.length; i++) {
        if (tags.indexOf(normT(Q.neg[i])) !== -1) return false;
    }
    for (i = 0; i < Q.req.length; i++) {
        var r = normT(Q.req[i]);
        if (sm === 'tag_full') { if (tags.indexOf(r) === -1) return false; }
        else if (!tags.some(function (t) { return t.indexOf(r) !== -1; })) return false;
    }
    return true;
}

// 取第 p 页，返回过滤后的作品；more=false 表示已经没有更多了
function fetchFiltered(search, p) {
    var Q = parseQ(search.get('q')), sm = search.get('s_mode') || 'tag';
    if (!Q.pos.length) return Promise.reject(new Error(L('至少需要一个不带 - 的关键词', 'At least one keyword without - is required')));
    return ajaxJson(searchApi(search, p)).then(function (j) {
        var d = j.body.illustManga || j.body.illust || j.body.manga || { data: [] };
        var raw = (d.data || []).filter(function (x) { return x && x.id; });
        return { items: raw.filter(function (x) { return passes(x, Q, sm); }), more: raw.length > 0 };
    });
}

function advWanted() {
    if (!cfg.adv || !isSearchPage()) return false;
    var p = searchParams();
    if (p.get('type') === 'novel') return false;
    return /(^|\s)[-+]\S/.test(p.get('q') || '');
}

var HEART_SVG = '<svg viewBox="0 0 32 32" width="32" height="32" style="display:block"><path fill="currentColor" d="\nM21,5.5 C24.8659932,5.5 28,8.63400675 28,12.5 C28,18.2694439 24.2975093,23.1517313 17.2206059,27.1100183\nC16.4622493,27.5342993 15.5379984,27.5343235 14.779626,27.110148 C7.70250208,23.1517462 4,18.2694529 4,12.5\nC4,8.63400691 7.13400681,5.5 11,5.5 C12.829814,5.5 14.6210123,6.4144028 16,7.8282366\nC17.3789877,6.4144028 19.170186,5.5 21,5.5 Z"></path><path class="hs-charcoal" fill="#e8e8e8" d="M16,11.3317089 C15.0857201,9.28334665 13.0491506,7.5 11,7.5\nC8.23857625,7.5 6,9.73857647 6,12.5 C6,17.4386065 9.2519779,21.7268174 15.7559337,25.3646328\nC15.9076021,25.4494645 16.092439,25.4494644 16.2441073,25.3646326 C22.7480325,21.7268037 26,17.4385986 26,12.5\nC26,9.73857625 23.7614237,7.5 21,7.5 C18.9508494,7.5 16.9142799,9.28334665 16,11.3317089 Z"></path></svg>';

var adv = { w: 0, key: null, box: null, grid: null, msg: null, sentinel: null, io: null, search: null, page: 0, done: false, loading: false, ids: [], seen: {} };

function advKey() {
    var p = searchParams();
    p.delete('r'); p.delete('p');
    return location.pathname + '?' + p.toString();
}

function nativeList() {
    var sel = 'a[data-ga4-label="thumbnail_link"]';
    var links = Array.prototype.filter.call(document.querySelectorAll(sel), function (a) { return !a.closest('#hs-adv'); });
    if (links.length < 2) return null;
    // 往上找，第一个装着（几乎）所有缩略图的容器就是结果网格
    for (var n = links[0].parentElement, i = 0; n && i < 10; n = n.parentElement, i++) {
        if (n.querySelectorAll(sel).length >= links.length * 0.8) return n;
    }
    return null;
}

function hideNative(ul) {
    ul.style.display = 'none'; ul.setAttribute('data-hs-hid', '1');
    Array.prototype.forEach.call(document.querySelectorAll('nav'), function (n) {
        if (n.closest('#hs-adv') || !(ul.compareDocumentPosition(n) & Node.DOCUMENT_POSITION_FOLLOWING)) return;
        if (n.querySelector('a[href*="p="]')) { n.style.display = 'none'; n.setAttribute('data-hs-hid', '1'); }
    });
}

function teardownAdv() {
    if (adv.io) adv.io.disconnect();
    if (adv.box) adv.box.remove();
    adv.box = adv.grid = adv.msg = adv.sentinel = adv.io = null;
    adv.key = null; adv.loading = false;
    Array.prototype.forEach.call(document.querySelectorAll('[data-hs-hid]'), function (n) {
        if (n.tagName === 'A') return;     // 筛选行小按钮归 ensureModeChips 管
        n.style.display = ''; n.removeAttribute('data-hs-hid');
    });
}

function advCard(it) {
    var card = el('div', { position: 'relative', minWidth: '0' });
    var href = '/artworks/' + it.id;
    var wrap = el('div', { position: 'relative' });
    var a = el('a', { display: 'block', position: 'relative' });
    a.href = href;
    var img = el('img', {
        width: '100%', aspectRatio: '1 / 1', objectFit: 'cover', display: 'block',
        borderRadius: '8px', background: '#333'
    });
    img.src = it.url; img.loading = 'lazy'; img.alt = it.title || '';
    a.appendChild(img);
    if (it.xRestrict) a.appendChild(el('span', {
        position: 'absolute', top: '6px', left: '6px', background: '#ff4060', color: '#fff',
        fontSize: '10px', fontWeight: 'bold', padding: '1px 6px', borderRadius: '8px'
    }, it.xRestrict === 2 ? 'R-18G' : 'R-18'));
    if (it.pageCount > 1) a.appendChild(el('span', {
        position: 'absolute', top: '6px', right: '6px', background: 'rgba(0,0,0,0.6)', color: '#fff',
        fontSize: '10px', padding: '1px 6px', borderRadius: '8px'
    }, String(it.pageCount)));
    wrap.appendChild(a);

    var heart = el('button', {
        position: 'absolute', right: '4px', bottom: '4px', width: '32px', height: '32px', padding: '0',
        border: 'none', background: 'transparent', cursor: 'pointer'
    });
    heart.type = 'button';
    heart.innerHTML = HEART_SVG;
    wrap.appendChild(heart);
    card.appendChild(wrap);
    paintHeart(heart, !!it.bookmarkData);

    var t = el('a', { display: 'block', fontWeight: 'bold', fontSize: '14px', marginTop: '6px', color: 'inherit', textDecoration: 'none', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }, it.title || '');
    t.href = href;
    card.appendChild(t);
    var u = el('a', { display: 'block', fontSize: '12px', opacity: '.7', color: 'inherit', textDecoration: 'none', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }, it.userName || '');
    u.href = '/users/' + it.userId;
    card.appendChild(u);
    return card;
}

function advLoadMore() {
    if (adv.loading || adv.done || !adv.box) return;
    adv.loading = true;
    var key = adv.key, got = 0, reqs = 0;
    adv.msg.textContent = L('加载中…', 'Loading…');
    (function step() {
        if (adv.key !== key) return;
        if (got >= 60 || reqs >= 12) { adv.loading = false; adv.msg.textContent = ''; recordCtx(); return; }
        reqs++;
        adv.page++;
        fetchFiltered(adv.search, adv.page).then(function (r) {
            if (adv.key !== key) return;
            r.items.forEach(function (it) {
                if (adv.seen[it.id]) return;
                adv.seen[it.id] = 1; adv.ids.push(it.id); got++;
                adv.grid.appendChild(advCard(it));
            });
            if (!r.more) {
                adv.done = true; adv.loading = false;
                adv.msg.textContent = adv.ids.length ? L('没有更多了', 'No more results') : L('没有符合条件的作品', 'No matching works');
                recordCtx();
                return;
            }
            step();
        }).catch(function (e) {
            if (adv.key !== key) return;
            adv.loading = false;
            adv.msg.textContent = e.message + L('（滚动可重试）', ' (scroll to retry)');
            adv.page--;
        });
    })();
}

function startAdv(key, ul) {
    adv.key = key;
    adv.search = searchParams();
    adv.page = 0; adv.done = false; adv.loading = false; adv.ids = []; adv.seen = {};
    var Q = parseQ(adv.search.get('q'));
    var w = ul.getBoundingClientRect().width;      // 和原来的结果网格一样宽、居中
    if (w > 200) adv.w = w;
    adv.box = el('div', { margin: '16px auto', width: '100%', maxWidth: (adv.w || 1000) + 'px' });
    adv.box.id = 'hs-adv';
    var info = L('高级搜索：', 'Advanced search: ') + (Q.pos.length ? L('包含 ', 'include ') + Q.pos.join(L('、', ', ')) : '') +
        (Q.neg.length ? L('　排除 ', '  exclude ') + Q.neg.join(L('、', ', ')) : '') + L('　（每批自动补满 60 张，滚动加载）', '  (fills ~60 per batch, scroll to load more)');
    adv.box.appendChild(el('div', { fontSize: '12px', opacity: '.7', marginBottom: '10px' }, info));
    adv.grid = el('div', { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(160px, 1fr))', gap: '24px 16px' });
    adv.box.appendChild(adv.grid);
    adv.msg = el('div', { textAlign: 'center', padding: '16px', fontSize: '13px', opacity: '.7' });
    adv.box.appendChild(adv.msg);
    adv.sentinel = el('div', { height: '1px' });
    adv.box.appendChild(adv.sentinel);
    ul.parentNode.insertBefore(adv.box, ul.nextSibling);
    adv.io = new IntersectionObserver(function (es) {
        if (es[0].isIntersecting) advLoadMore();
    }, { rootMargin: '800px' });
    adv.io.observe(adv.sentinel);
    advLoadMore();
}

function ensureAdv() {
    if (!advWanted()) { if (adv.box || document.querySelector('[data-hs-hid]:not(a)')) teardownAdv(); return; }
    var ul = nativeList();
    if (!ul && !adv.box) return;
    var key = advKey();
    if (adv.box && adv.key !== key) teardownAdv();
    if (!adv.box) { if (!ul) return; startAdv(key, ul); }
    else if (!adv.box.isConnected && ul) ul.parentNode.insertBefore(adv.box, ul.nextSibling);
    if (ul && ul.style.display !== 'none') hideNative(ul);
}

/* ================= 翻页上下文（搜索结果 / 作者作品） ================= */
function readCtx() {
    try { return JSON.parse(localStorage.getItem('hs_ctx') || 'null'); } catch (e) { return null; }
}

var ctxTimer = null;
function recordCtx() {
    if (!isSearchPage() || searchParams().get('type') === 'novel') return;
    var ids = [], page;
    var p = searchParams();
    if (advWanted()) {
        if (!adv.ids.length) return;
        ids = adv.ids.slice(); page = adv.page;
    } else {
        var ul = nativeList();
        if (!ul) return;
        var seen = {};
        Array.prototype.forEach.call(ul.querySelectorAll('a[href^="/artworks/"]'), function (a) {
            var w = workFromLink(a);
            if (w && !seen[w.id]) { seen[w.id] = 1; ids.push(w.id); }
        });
        page = Number(p.get('p') || 1);
    }
    if (!ids.length) return;
    p.delete('r'); p.delete('p');
    try { localStorage.setItem('hs_ctx', JSON.stringify({ qs: p.toString(), page: page, ids: ids, ts: Date.now() })); } catch (e) { }
}
function scheduleCtx() {
    if (ctxTimer) return;
    ctxTimer = setTimeout(function () { ctxTimer = null; recordCtx(); }, 400);
}

var authorCache = {};
function authorList(work) {
    return workApi(work).then(function (j) {
        var uid = j.body.userId;
        if (authorCache[uid]) return authorCache[uid];
        return ajaxJson('/ajax/user/' + uid + '/profile/all?lang=zh').then(function (r) {
            var ids = Object.keys(r.body.illusts || {}).concat(Object.keys(r.body.manga || {}));
            ids.sort(function (a, b) { return Number(b) - Number(a); });   // 新→旧
            return (authorCache[uid] = ids);
        });
    });
}

// 返回 { kind, ids, idx, ctx }
function navInfo(work) {
    var ctx = readCtx();
    var inSearch = ctx && ctx.ids.indexOf(work.id) !== -1;
    if (cfg.navSource === 'search' && inSearch) {
        return Promise.resolve({ kind: 'search', ids: ctx.ids, idx: ctx.ids.indexOf(work.id), ctx: ctx });
    }
    return authorList(work).then(function (ids) {
        return { kind: 'author', ids: ids, idx: ids.indexOf(work.id), ctx: null,
                 fallback: cfg.navSource === 'search' };
    });
}

function extendSearch(ctx) {
    var search = new URLSearchParams(ctx.qs), tries = 0, fresh = [];
    return (function loop() {
        tries++;
        return fetchFiltered(search, ctx.page + 1).then(function (r) {
            ctx.page++;
            r.items.forEach(function (it) {
                if (ctx.ids.indexOf(it.id) === -1) { ctx.ids.push(it.id); fresh.push(it.id); }
            });
            if (!fresh.length && r.more && tries < 8) return loop();
            try { localStorage.setItem('hs_ctx', JSON.stringify(ctx)); } catch (e) { }
            return fresh;
        });
    })();
}

var navBusy = false;
function stepWork(dir) {
    var work = getWorkInfo();
    if (!work || work.type !== 'illust' || navBusy) return;
    navBusy = true;
    navInfo(work).then(function (info) {
        var i = info.idx + dir;
        if (info.idx < 0) { toast(L('当前作品不在列表里', 'This work is not in the list')); return; }
        if (i < 0) { toast(L('已经是第一个', 'Already the first')); return; }
        if (i >= info.ids.length) {
            if (info.kind !== 'search') { toast(L('已经是最后一个', 'Already the last')); return; }
            toast(L('加载下一页…', 'Loading next page…'));
            return extendSearch(info.ctx).then(function (fresh) {
                if (!fresh.length) { toast(L('没有更多了', 'No more results')); return; }
                location.assign('/artworks/' + fresh[0]);
            });
        }
        location.assign('/artworks/' + info.ids[i]);
    }).catch(function (e) { toast(e.message); }).then(function () {
        setTimeout(function () { navBusy = false; }, 300);
    });
}

// 在 window 捕获阶段最先接管 ←/→，并吞掉 Pixiv 自带的翻页（作者作品），只走我们的逻辑
function arrowKey(e) {
    if (!cfg.keynav || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return false;
    if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || dialogEl) return false;
    var t = e.target;
    if (t && (/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.isContentEditable)) return false;
    if (document.querySelector('[role="dialog"]')) return false;
    var w = getWorkInfo();
    return !!(w && w.type === 'illust');
}
['keydown', 'keyup', 'keypress'].forEach(function (type) {
    window.addEventListener(type, function (e) {
        if (!arrowKey(e)) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        e.stopPropagation();
        if (type === 'keydown' && !e.repeat) stepWork(e.key === 'ArrowRight' ? 1 : -1);
    }, true);
});

/* ================= 右下角：运行指示 + 设置 + 翻页来源提示 ================= */
var gear = el('button', {
    position: 'fixed', right: '14px', bottom: '14px', zIndex: '10002',
    width: '30px', height: '30px', borderRadius: '50%', border: 'none', padding: '0',
    background: '#3a3a3a', color: '#fff', fontSize: '14px', fontWeight: 'bold', cursor: 'pointer',
    boxShadow: '0 2px 6px rgba(0,0,0,0.35)', opacity: '0.75'
}, 'P');
gear.title = L('Pixiv 助手：运行中（点击打开设置）', 'Pixiv Helper: running (click for settings)');
gear.appendChild(el('span', {
    position: 'absolute', top: '-1px', right: '-1px', width: '9px', height: '9px',
    borderRadius: '50%', background: '#2ecc71', border: '1px solid #fff'
}));
gear.addEventListener('mouseenter', function () { gear.style.opacity = '1'; });
gear.addEventListener('mouseleave', function () { gear.style.opacity = '0.75'; });
document.body.appendChild(gear);

var panel = el('div', {
    position: 'fixed', right: '14px', bottom: '52px', zIndex: '10002', display: 'none',
    background: '#2b2b2b', color: '#eee', borderRadius: '10px', padding: '12px 14px',
    boxShadow: '0 6px 24px rgba(0,0,0,0.5)', fontSize: '13px', minWidth: '230px'
});
panel.appendChild(el('div', { fontWeight: 'bold', marginBottom: '8px' }, L('Pixiv 助手 · 运行中', 'Pixiv Helper · running')));
FEATURES.forEach(function (f) {
    var lab = el('label', { display: 'flex', alignItems: 'center', gap: '8px', padding: '3px 0', cursor: 'pointer' });
    var cb = document.createElement('input');
    cb.type = 'checkbox'; cb.checked = !!cfg[f[0]];
    cb.addEventListener('change', function () { cfg[f[0]] = cb.checked ? 1 : 0; saveCfg(); applyCfg(); });
    lab.appendChild(cb);
    lab.appendChild(document.createTextNode(f[1]));
    panel.appendChild(lab);
});
var srcRow = el('div', { display: 'flex', alignItems: 'center', gap: '8px', padding: '6px 0 2px' });
srcRow.appendChild(document.createTextNode(L('← → 翻页范围：', '← → range: ')));
var srcSel = document.createElement('select');
[['search', L('刚才的搜索结果', 'Last search results')], ['author', L("作者的作品", "Author's works")]].forEach(function (o) {
    var op = document.createElement('option'); op.value = o[0]; op.textContent = o[1];
    srcSel.appendChild(op);
});
srcSel.value = cfg.navSource;
srcSel.addEventListener('change', function () { cfg.navSource = srcSel.value; saveCfg(); applyCfg(); });
srcRow.appendChild(srcSel);
panel.appendChild(srcRow);
document.body.appendChild(panel);

gear.addEventListener('click', function (e) {
    e.stopPropagation();
    panel.style.display = panel.style.display === 'none' ? 'block' : 'none';
});
document.addEventListener('mousedown', function (e) {
    if (panel.style.display !== 'none' && !panel.contains(e.target) && e.target !== gear) panel.style.display = 'none';
});

var hud = el('div', {
    position: 'fixed', right: '14px', bottom: '52px', zIndex: '10001', display: 'none',
    background: 'rgba(0,0,0,0.65)', color: '#fff', borderRadius: '12px', padding: '3px 10px',
    fontSize: '12px', cursor: 'pointer'
});
hud.title = L('点击切换翻页范围（搜索结果 / 作者作品）', 'Click to switch range (search results / author works)');
hud.addEventListener('click', function () {
    cfg.navSource = cfg.navSource === 'search' ? 'author' : 'search';
    srcSel.value = cfg.navSource; saveCfg(); updateHud();
});
document.body.appendChild(hud);

var hudToken = 0;
function updateHud() {
    var w = getWorkInfo(), tk = ++hudToken;
    if (!cfg.keynav || !w || w.type !== 'illust') { hud.style.display = 'none'; return; }
    navInfo(w).then(function (info) {
        if (tk !== hudToken) return;
        var name = info.kind === 'search' ? L('搜索结果', 'Search') : (info.fallback ? L('作者作品（不在搜索结果里）', "Author's works (not in search)") : L('作者作品', "Author's works"));
        hud.textContent = '← ' + name + (info.idx >= 0 ? ' ' + (info.idx + 1) + '/' + info.ids.length : '') + ' →';
        hud.style.display = 'block';
    }).catch(function () { if (tk === hudToken) hud.style.display = 'none'; });
}

function applyCfg() {
    if (!cfg.preview) hidePreview();
    ensureModeChips();
    ensureAdv();
    updateHud();
}

function updateUI() {
    ensureModeChips();
    ensureAdv();
    updateHud();
}

var uiTimer = null;
new MutationObserver(function () {
    if (uiTimer) return;
    uiTimer = setTimeout(function () { uiTimer = null; ensureModeChips(); ensureAdv(); scheduleCtx(); }, 120);
}).observe(document.body, { childList: true, subtree: true });

/* ================= 悬停预览（贴着缩略图显示，滚轮翻页） ================= */
var PREVIEW = { original: true, delay: 150 };
var pvLink = null, pvTimer = null, pvHideTimer = null, pvToken = 0, pvPages = [], pvIdx = 0;
var pvAnim = null, pvUrls = [];

var pvBox = el('div', {
    position: 'fixed', top: '0', height: '100vh', display: 'none',
    alignItems: 'center', zIndex: '9998', pointerEvents: 'none'
});
var pvImg = el('img', {
    maxWidth: '100%', maxHeight: '96vh', objectFit: 'contain',
    borderRadius: '8px', boxShadow: '0 4px 16px rgba(0,0,0,0.5)',
    background: '#fff', pointerEvents: 'none'
});
var pvTag = el('div', {
    position: 'absolute', top: '12px', padding: '2px 8px', borderRadius: '10px',
    background: 'rgba(0,0,0,0.6)', color: '#fff', fontSize: '12px', display: 'none'
});
pvBox.appendChild(pvImg);
pvBox.appendChild(pvTag);
document.body.appendChild(pvBox);

function pvGetId(a) {
    var m = a.pathname.match(/\/artworks\/(\d+)/);
    if (!m || a.origin !== location.origin) return null;
    if (location.pathname.indexOf('/artworks/' + m[1]) !== -1) return null;
    return m[1];
}

function stopAnim() {
    clearTimeout(pvAnim); pvAnim = null;
    pvUrls.forEach(function (u) { URL.revokeObjectURL(u); });
    pvUrls = [];
}

function hidePreview() {
    stopAnim();
    clearTimeout(pvTimer);
    clearTimeout(pvHideTimer);
    pvToken++;
    pvLink = null;
    pvPages = [];
    pvBox.style.display = 'none';
    pvImg.removeAttribute('src');
}

function pvPlace(a) {
    // 预览图只放在缩略图的左边或右边的空地里，大小不超过那块空地，绝不盖住缩略图本身
    var r = a.getBoundingClientRect();
    var vw = document.documentElement.clientWidth;
    var gap = 8;
    var rightSpace = vw - r.right - gap, leftSpace = r.left - gap;
    if (rightSpace >= vw * 0.35 || rightSpace >= leftSpace) {
        pvBox.style.left = (r.right + gap) + 'px';
        pvBox.style.right = 'auto';
        pvBox.style.width = Math.max(rightSpace, 50) + 'px';
        pvBox.style.justifyContent = 'flex-start';
        pvImg.style.maxWidth = Math.max(rightSpace, 50) + 'px';
        pvTag.style.right = '12px'; pvTag.style.left = '';
    } else {
        pvBox.style.left = '0';
        pvBox.style.right = 'auto';
        pvBox.style.width = Math.max(leftSpace, 50) + 'px';
        pvBox.style.justifyContent = 'flex-end';
        pvImg.style.maxWidth = Math.max(leftSpace, 50) + 'px';
        pvTag.style.left = '12px'; pvTag.style.right = '';
    }
}

function pvRender() {
    pvImg.src = pvPages[pvIdx];
    pvTag.textContent = (pvIdx + 1) + '/' + pvPages.length;
    pvTag.style.display = pvPages.length > 1 ? 'block' : 'none';
    pvBox.style.display = 'flex';
    for (var i = 1; i <= 2 && pvIdx + i < pvPages.length; i++) {
        new Image().src = pvPages[pvIdx + i];
    }
}

// 动图(ugoira)：下载帧压缩包，解开后按每帧延迟轮播
function unzip(buf) {
    var dv = new DataView(buf), u8 = new Uint8Array(buf), i = u8.length - 22;
    while (i >= 0 && dv.getUint32(i, true) !== 0x06054b50) i--;
    if (i < 0) return Promise.reject(new Error(L('压缩包格式不对', 'Bad zip format')));
    var count = dv.getUint16(i + 10, true), p = dv.getUint32(i + 16, true), jobs = [], dec = new TextDecoder();
    for (var k = 0; k < count; k++) {
        var method = dv.getUint16(p + 10, true), csize = dv.getUint32(p + 20, true);
        var nl = dv.getUint16(p + 28, true), el2 = dv.getUint16(p + 30, true), cl = dv.getUint16(p + 32, true);
        var lo = dv.getUint32(p + 42, true), name = dec.decode(u8.subarray(p + 46, p + 46 + nl));
        var ds = lo + 30 + dv.getUint16(lo + 26, true) + dv.getUint16(lo + 28, true);
        jobs.push(unzipOne(name, method, u8.subarray(ds, ds + csize)));
        p += 46 + nl + el2 + cl;
    }
    return Promise.all(jobs).then(function (list) {
        var files = {};
        list.forEach(function (o) { files[o[0]] = o[1]; });
        return files;
    });
}
function unzipOne(name, method, data) {
    if (method === 0) return Promise.resolve([name, data]);
    var ds = new DecompressionStream('deflate-raw');
    return new Response(new Blob([data]).stream().pipeThrough(ds)).arrayBuffer().then(function (b) { return [name, new Uint8Array(b)]; });
}

function playUgoira(id, token) {
    ajaxJson('/ajax/illust/' + id + '/ugoira_meta?lang=zh').then(function (j) {
        var m = j.body;
        if (token !== pvToken || !m || !m.frames || !m.frames.length) return;
        return fetch(m.originalSrc || m.src).then(function (r) { return r.arrayBuffer(); })
            .then(unzip).then(function (files) {
                if (token !== pvToken) return;
                var type = m.mime_type || 'image/jpeg';
                pvUrls = m.frames.map(function (f) { return URL.createObjectURL(new Blob([files[f.file]], { type: type })); });
                var n = 0;
                (function tick() {
                    if (token !== pvToken) return;
                    pvImg.src = pvUrls[n];
                    var d = m.frames[n].delay || 100;
                    n = (n + 1) % pvUrls.length;
                    pvAnim = setTimeout(tick, d);
                })();
            });
    }).catch(function () { });   // 不是动图（接口报错）就保持静态原图
}

function showPreview(id, token, a) {
    fetch('/ajax/illust/' + id + '/pages', { credentials: 'same-origin' })
        .then(function (r) { return r.json(); })
        .then(function (j) {
            if (token !== pvToken || j.error || !j.body || !j.body.length) return;
            pvPages = j.body.map(function (p) {
                return PREVIEW.original ? p.urls.original : p.urls.regular;
            });
            pvIdx = 0;
            pvPlace(a);
            pvRender();
            if (pvPages.length === 1) playUgoira(id, token);
        })
        .catch(function () { });
}

document.addEventListener('mouseover', function (e) {
    if (!cfg.preview) return;
    var a = e.target.closest ? e.target.closest('a[href]') : null;
    if (a && a === pvLink) return;
    var id = a && pvGetId(a);
    if (!id) { if (pvLink) hidePreview(); return; }   // 鼠标不在原图上（包括在预览图上）就收起
    hidePreview();
    pvLink = a;
    var token = pvToken;
    pvTimer = setTimeout(function () { showPreview(id, token, a); }, PREVIEW.delay);
});

document.addEventListener('wheel', function (e) {
    if (!cfg.preview || pvBox.style.display === 'none' || pvPages.length < 2) return;
    if (!pvLink || !pvLink.contains(e.target)) return;   // 只有鼠标在搜索图上才翻页
    e.preventDefault();
    var n = pvPages.length;
    pvIdx = (pvIdx + (e.deltaY > 0 ? 1 : -1) + n) % n;
    pvRender();
}, { passive: false });

window.addEventListener('scroll', function () {
    if (pvBox.style.display !== 'none') hidePreview();
}, true);

/* ================= 启动 ================= */
window.__hs = { cfg: cfg, parseQ: parseQ, passes: passes, searchApi: searchApi };
onUrlChange();
})();
