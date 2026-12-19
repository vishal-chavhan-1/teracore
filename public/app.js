/* TeraCore front end — plain DOM, no framework. */

const $ = (sel, root = document) => root.querySelector(sel);
const output = $('#output');
const toasts = $('#toasts');

let lastResult = null;
let currentQuality = null;
let currentPlaylist = null;
let stallTimer = null;
let stallRetries = 0;
let qualityMode = 'auto'; // 'auto' adapts up/down; manual pick overrides
let autoCooldownUntil = 0;
let stablePlayingSince = 0;

const QUALITY_RUNGS = [360, 480, 720, 1080, 2160];
function qualityOptions(res) {
  const fromApi = res?.stream?.quality_options;
  if (Array.isArray(fromApi) && fromApi.length) return fromApi.map(Number);
  const w = Number(res?.file?.width) || 0; const h = Number(res?.file?.height) || 0;
  const short = w && h ? Math.min(w, h) : 0;
  if (!short) return [360, 480];
  const opts = QUALITY_RUNGS.filter((q) => q <= short);
  return opts.length ? opts : [360];
}
function playableWindow(res = lastResult) {
  const v = $('#player');
  const dur = Number(v?.duration) || Number(res?.file?.duration) || 0;
  const win = Number(res?.stream?.window_seconds) || 0;
  if (res?.stream?.anonymous_preview && win) return Math.min(dur || win, win);
  return dur;
}
function clampSeek(t, res = lastResult) {
  const max = playableWindow(res);
  const x = Math.max(0, Number(t) || 0);
  return max > 6 ? Math.min(x, max - 2) : x;
}

/* The visitor's own ndus cookie stays in this browser only. It is sent to
 * our API in a POST body (never a URL, never a log) and reused on every
 * resolve, playlist and download, so one paste survives reloads. */
const NDUS_KEY = 'teracore-ndus';

function savedCookie() {
  try { return localStorage.getItem(NDUS_KEY) || ''; } catch { return ''; }
}

function rememberCookie(value) {
  try {
    if (value) localStorage.setItem(NDUS_KEY, value);
    else localStorage.removeItem(NDUS_KEY);
  } catch { /* private mode: session-only */ }
}

function cookieField() {
  return String($('#ndus')?.value || '').trim() || savedCookie();
}

const esc = (v) =>
  String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

function icons() {
  if (window.lucide) window.lucide.createIcons();
}

/* Light/dark toggle — DaisyUI data-theme, persisted. */
function refreshCookieUi() {
  const saved = savedCookie();
  $('#ndus-saved')?.classList.toggle('hidden', !saved);
  $('#ndus-forget')?.classList.toggle('hidden', !saved);
  return saved;
}
function saveCookie() {
  const value = $('#ndus')?.value.trim() || '';
  if (value) rememberCookie(value);
  refreshCookieUi();
}

document.addEventListener('DOMContentLoaded', () => {
  const ndusInput = $('#ndus');
  if (ndusInput) {
    const saved = refreshCookieUi();
    if (saved && !ndusInput.value) ndusInput.value = saved;
    ndusInput.addEventListener('change', saveCookie);
    ndusInput.addEventListener('blur', saveCookie);
  }
  $('#ndus-forget')?.addEventListener('click', () => {
    try { localStorage.removeItem(NDUS_KEY); } catch { /* ignore */ }
    if (ndusInput) ndusInput.value = '';
    refreshCookieUi();
    toast('Saved cookie removed from this device', 'success');
  });
  $('#theme-toggle')?.addEventListener('click', () => {
    const next = document.documentElement.getAttribute('data-theme') === 'light'
      ? 'night' : 'light';
    document.documentElement.setAttribute('data-theme', next);
    try { localStorage.setItem('teracore-theme', next); } catch { /* ignore */ }
    toast(next === 'light' ? 'Light mode on' : 'Dark mode on');
  });
});

function toast(message, kind = 'info') {
  const el = document.createElement('div');
  const tones = {
    info: 'bg-neutral text-neutral-content',
    success: 'bg-success text-success-content',
    warning: 'bg-warning text-warning-content',
    error: 'bg-error text-error-content',
  };
  el.className = `rounded-box px-4 py-3 shadow-lg text-sm ${tones[kind] || tones.info}`;
  el.innerHTML = `<span>${esc(message)}</span>`;
  toasts.appendChild(el);
  setTimeout(() => el.remove(), 4500);
}

function fmtBytes(n) {
  if (n === null || n === undefined) return '—';
  const x = Number(n);
  if (!Number.isFinite(x)) return '—';
  if (x < 1024) return `${x} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = x;
  let i = -1;
  do { v /= 1024; i += 1; } while (v >= 1024 && i < units.length - 1);
  return `${v.toFixed(1)} ${units[i]}`;
}

async function copy(text, label = 'Copied') {
  try {
    await navigator.clipboard.writeText(text);
    toast(label, 'success');
  } catch {
    toast('Clipboard blocked by the browser', 'warning');
  }
}

/* ───────────────────────── render ───────────────────────── */

function errorHint(res) {
  const errno = Number(res.error?.errno);
  if (errno === 460030) {
    return 'This share looks deleted or expired (errno 460030). Check the link, or ask the sender for a fresh one.';
  }
  if (errno === -1 || res.status === 502) {
    return 'Network failure reaching TeraBox mirrors — the share may still exist. Wait a minute and try again.';
  }
  if (errno === -2) {
    return 'TeraBox throttled the request (no share data returned). Wait a minute and retry.';
  }
  if (res.status === 429) return 'Too many requests — wait a minute and try again.';
  return 'Check the link, or confirm the share is still public.';
}

function renderError(res, link) {
  output.innerHTML = `
    <div class="card border border-error/40 bg-base-100 shadow-xl">
      <div class="card-body gap-3">
        <div class="flex items-center gap-3">
          <span class="grid size-10 place-items-center rounded-lg bg-error/15 text-error">
            <i data-lucide="circle-x" class="size-5"></i>
          </span>
          <div>
            <h2 class="card-title text-base">Could not resolve that link</h2>
            <p class="text-sm text-base-content/60 font-mono break-all">${esc(link)}</p>
          </div>
          <span class="badge badge-error badge-outline ml-auto">${esc(res.status ?? '?')}</span>
        </div>
        <p class="rounded-box bg-error/10 px-4 py-3 text-sm text-error">
          ${esc(res.error?.message || res.error?.errmsg || 'unknown error')}
        </p>
        <p class="text-xs text-base-content/50">${errorHint(res)}</p>
      </div>
    </div>`;
  icons();
}

function stat(label, value) {
  return `<div class="stat px-4 py-3">
      <div class="stat-title text-[11px] uppercase tracking-wide">${esc(label)}</div>
      <div class="stat-value text-lg font-semibold leading-tight">${esc(value)}</div>
    </div>`;
}

/* ── file explorer helpers ── */
function fileIcon(x) {
  if (x.is_dir) return ['folder', 'text-warning'];
  const ext = String(x.name || '').split('.').pop().toLowerCase();
  const cat = x.category_name || '';
  if (cat === 'video' || ['mp4','mkv','webm','mov','avi','flv','wmv','m4v','3gp','ts'].includes(ext)) return ['file-video', 'text-primary'];
  if (cat === 'image' || ['jpg','jpeg','png','gif','webp','bmp','svg','heic'].includes(ext)) return ['file-image', 'text-success'];
  if (cat === 'audio' || ['mp3','wav','flac','aac','ogg','m4a'].includes(ext)) return ['file-audio', 'text-secondary'];
  if (ext === 'pdf') return ['file-text', 'text-error'];
  if (['zip','rar','7z','tar','gz','xz'].includes(ext)) return ['file-archive', 'text-warning'];
  if (['doc','docx','txt','md','rtf','odt'].includes(ext)) return ['file-text', 'text-info'];
  if (['xls','xlsx','csv'].includes(ext)) return ['file-spreadsheet', 'text-success'];
  if (['ppt','pptx'].includes(ext)) return ['file-presentation', 'text-error'];
  if (['js','ts','py','java','c','cpp','html','css','json','sh'].includes(ext)) return ['file-code', 'text-accent'];
  if (['apk','exe','msi','dmg'].includes(ext)) return ['package', 'text-secondary'];
  return ['file', 'text-base-content/50'];
}
function fileType(x) {
  if (x.is_dir) return 'Folder';
  const ext = String(x.name || '').split('.').pop();
  return ext && ext !== x.name ? ext.toUpperCase() + ' file' : (x.category_name || 'File');
}
/* Build explorer entries for a directory from flat file paths. */
function explorerEntries(files, dir) {
  const folders = new Map(); const here = [];
  for (const x of files) {
    const parts = String(x.path || x.name || '').split('/').filter(Boolean);
    if (!parts.length) continue;
    const rel = dir ? parts.slice(dir.split('/').filter(Boolean).length) : parts;
    // only entries under current dir
    if (dir && parts.slice(0, dir.split('/').filter(Boolean).length).join('/') !== dir.replace(/^\/|\/$/g, '')) continue;
    if (rel.length > 1) {
      const name = rel[0];
      if (!folders.has(name)) folders.set(name, { name, is_dir: true, path: (dir || '') + '/' + name, size: 0, count: 0 });
      const fo = folders.get(name); fo.size += x.size || 0; fo.count += 1;
    } else if (rel.length === 1) here.push(x);
  }
  return [...folders.values(), ...here];
}
function renderExplorer(res, dir = '') {
  const files = res.files || [];
  const entries = explorerEntries(files, dir);
  const crumbs = dir.split('/').filter(Boolean);
  const crumbHtml = [`<li><button data-dir="" class="gap-1"><i data-lucide="home" class="size-3.5"></i>Home</button></li>`]
    .concat(crumbs.map((c, i) => `<li><button data-dir="${esc('/' + crumbs.slice(0, i + 1).join('/'))}">${esc(c)}</button></li>`)).join('');
  const rows = entries.map((x) => {
    const [icon, tone] = fileIcon(x);
    const isPrimary = !x.is_dir && res.file && x.fs_id === res.file.fs_id;
    const dl = x.download_url || (isPrimary ? res.proxy?.download : '');
    return `<tr class="${x.is_dir ? 'cursor-pointer hover' : 'hover'}" ${x.is_dir ? `data-open-dir="${esc(x.path)}"` : ''}>
      <td class="min-w-0"><span class="flex min-w-0 items-center gap-2">
        <i data-lucide="${icon}" class="size-5 shrink-0 ${tone}"></i>
        <span class="truncate font-medium" title="${esc(x.name)}">${esc(x.name)}</span>
        ${x.is_dir ? `<span class="badge badge-ghost badge-xs shrink-0">${x.count} item${x.count === 1 ? '' : 's'}</span>` : ''}
      </span></td>
      <td class="whitespace-nowrap text-xs">${esc(x.size_human || fmtBytes(x.size))}</td>
      <td class="hidden whitespace-nowrap text-xs sm:table-cell">${esc((x.modified_at || x.created_at || '').slice(0, 10) || '—')}</td>
      <td class="hidden whitespace-nowrap text-xs md:table-cell">${esc(fileType(x))}</td>
      <td class="w-10 text-right">${dl ? `<a href="${esc(dl)}" class="btn btn-ghost btn-xs btn-square" title="Download" aria-label="Download ${esc(x.name)}"><i data-lucide="download" class="size-4"></i></a>` : ''}</td>
    </tr>`;
  }).join('');
  return `
    <div class="flex flex-wrap items-center justify-between gap-2 border-b border-base-300 px-4 py-3">
      <h3 class="card-title text-base gap-2"><i data-lucide="folder-open" class="size-4 text-warning"></i> Files</h3>
      <div class="breadcrumbs max-w-full overflow-x-auto text-sm"><ul>${crumbHtml}</ul></div>
    </div>
    <div class="overflow-x-auto">
      <table class="table table-sm w-full">
        <thead><tr><th>Name</th><th>Size</th><th class="hidden sm:table-cell">Modified</th><th class="hidden md:table-cell">Type</th><th></th></tr></thead>
        <tbody>${rows || '<tr><td colspan="5" class="text-center text-sm text-base-content/50">This folder is empty</td></tr>'}</tbody>
      </table>
    </div>`;
}

/** TeraBox's verify_v2 gate belongs to the visitor's browser. We do not solve
 *  it; we explain it and proxy the link they get after passing it. */
function verifyPanel(res) {
  const share = res.query?.canonical_url || '';
  return `
    <div class="card card-border border-warning/40 bg-warning/5 shadow-sm">
      <div class="card-body gap-3">
        <h3 class="card-title text-base gap-2"><i data-lucide="shield-alert" class="size-4 text-warning"></i> TeraBox check: verify_v2</h3>
        <p class="text-sm text-base-content/70">TeraBox wants a browser check before it hands out this file's direct link. That check is theirs — no server-side solver here. Do it once in your browser, paste the link you get, and this server streams it (Range + resume).</p>
        <ol class="ml-5 list-decimal space-y-1 text-xs text-base-content/70">
          <li>Open the share page and let the browser finish the check.</li>
          <li>Start the download there, then right-click the file link → <b>Copy link address</b>.</li>
          <li>Paste it below.</li>
        </ol>
        <div class="flex flex-wrap items-center gap-2">
          ${share ? `<a href="${esc(share)}" target="_blank" rel="noopener" class="btn btn-outline btn-xs gap-1"><i data-lucide="external-link" class="size-3"></i> Open share page</a>` : ''}
          <span class="text-xs text-base-content/40">or add your own ndus above and resolve again</span>
        </div>
        <label class="input input-sm w-full min-w-0">
          <i data-lucide="link" class="size-4 opacity-50"></i>
          <input id="dlink-input" type="url" spellcheck="false" class="min-w-0 grow" placeholder="https://d.terabox.com/file/…" />
        </label>
        <div class="flex flex-wrap items-center gap-2">
          <button id="dlink-btn" class="btn btn-primary btn-sm gap-2"><i data-lucide="shield-check" class="size-4"></i> Make proxied link</button>
          <a id="dlink-out" class="btn btn-success btn-sm gap-2 hidden"></a>
        </div>
        <p id="dlink-status" class="text-xs text-base-content/50"></p>
      </div>
    </div>`;
}

function wireDlinkPanel(res) {
  const input = $('#dlink-input');
  const btn = $('#dlink-btn');
  if (!input || !btn) return;
  const status = $('#dlink-status');
  btn.addEventListener('click', async () => {
    const url = input.value.trim();
    if (!url) { toast('Paste the download link first', 'warning'); return; }
    btn.classList.add('btn-disabled');
    if (status) status.textContent = 'Checking the link…';
    try {
      const r = await fetch('/api/fetch', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ url, filename: res.file?.name, cookie: cookieField() || undefined }),
      });
      const data = await r.json();
      if (!data.success) {
        const msg = data.error?.message || 'link rejected';
        if (status) status.textContent = msg;
        toast(msg, 'error');
        return;
      }
      const out = $('#dlink-out');
      out.href = data.download;
      out.innerHTML = '<i data-lucide="download" class="size-4"></i> Download via proxy';
      out.classList.remove('hidden');
      icons();
      if (status) status.textContent = `Signed proxy link ready — valid ${Math.round((data.expires_in || 3600) / 60)} min, resumes with Range.`;
    } catch (err) {
      if (status) status.textContent = err.message;
      toast(`proxy link failed: ${err.message}`, 'error');
    } finally {
      btn.classList.remove('btn-disabled');
    }
  });
}

function renderResult(res) {
  lastResult = res;
  currentQuality = Number(res.stream?.quality_served) || null;
  currentPlaylist = res.proxy?.playlist || null;
  const f = res.file || {};
  const s = res.share || {};
  const stream = res.stream || {};
  const proxy = res.proxy || {};
  const thumbUrl = proxy.thumbnail || f.thumbnail || '';

  const badges = [];
  if (res.status === 200) badges.push(`<span class="badge badge-success badge-sm gap-1"><i data-lucide="check" class="size-3"></i>200</span>`);
  if (f.category_name) badges.push(`<span class="badge badge-ghost badge-sm">${esc(f.category_name)}</span>`);
  if (stream.quality_served) badges.push(`<span id="quality-badge" class="badge badge-primary badge-sm">${esc(stream.quality_served)}p</span>`);
  const isPreview = Boolean(stream.anonymous_preview);
  if (isPreview) badges.push(`<span class="badge badge-warning badge-sm">Preview ${esc(Math.round(stream.window_seconds || 30))}s / ${esc(f.duration_hms || '')}</span>`);

  output.innerHTML = `
    <div class="min-w-0 space-y-6">
      <div class="card overflow-hidden border border-base-300 bg-base-100 shadow-2xl lg:card-side">
        <div class="w-full shrink-0 lg:w-[28rem]">
          <figure id="stage" class="relative aspect-video w-full overflow-hidden bg-black">
            ${thumbUrl ? `<img id="stage-thumb" src="${esc(thumbUrl)}" alt="" class="absolute inset-0 h-full w-full object-cover" onerror="this.remove()" />` : ''}
            <span id="stage-overlay" class="absolute inset-0 grid place-items-center bg-gradient-to-t from-black/50 via-transparent to-black/10">
              <button id="thumb-play" type="button" aria-label="Play video"
                      class="btn btn-primary btn-circle btn-lg shadow-2xl transition-transform hover:scale-110">
                <i data-lucide="play" class="size-7"></i>
              </button>
            </span>
            <!-- Plain div wrapper: Tailwind "hidden" does not hide the
                 <video-player> custom element (its own display wins), so
                 the skin covered the thumbnail and swallowed the play tap
                 before any source was set. A div hides reliably. -->
            <div id="player-wrap" class="absolute inset-0 hidden">
              <video-player class="block h-full w-full">
                <video-neutral-skin style="display: block; width: 100%; aspect-ratio: 16 / 9; --media-controls-before-start: visible;">
                  <hlsjs-video id="player" playsinline poster="${esc(thumbUrl)}"><a href="https://videojs.org/help">Video player not working?</a></hlsjs-video>
                </video-neutral-skin>
              </video-player>
            </div>
          </figure>
          <div class="space-y-3 bg-base-200 p-3">
            <div class="grid grid-cols-4 gap-2">
              <button type="button" data-skip="-20" class="btn btn-outline h-11 min-h-11 gap-1 px-1 text-sm font-semibold" aria-label="Back 20 seconds"><i data-lucide="rotate-ccw" class="size-4"></i>20s</button>
              <button type="button" data-skip="-10" class="btn btn-outline h-11 min-h-11 gap-1 px-1 text-sm font-semibold" aria-label="Back 10 seconds"><i data-lucide="rotate-ccw" class="size-4"></i>10s</button>
              <button type="button" data-skip="10" class="btn btn-outline h-11 min-h-11 gap-1 px-1 text-sm font-semibold" aria-label="Forward 10 seconds">10s<i data-lucide="rotate-cw" class="size-4"></i></button>
              <button type="button" data-skip="20" class="btn btn-outline h-11 min-h-11 gap-1 px-1 text-sm font-semibold" aria-label="Forward 20 seconds">20s<i data-lucide="rotate-cw" class="size-4"></i></button>
            </div>
            <div class="grid grid-cols-2 gap-2 sm:grid-cols-3">
              <label class="block">
                <span class="mb-1 block text-xs font-semibold text-base-content/70">Quality</span>
                <select id="player-quality" class="select h-11 min-h-11 w-full text-base">
                  <option value="auto" selected>Auto</option>
                  ${qualityOptions(res).map((q, i, arr) =>
                    `<option value="${q}">${q}p${i === arr.length - 1 ? ' (max)' : ''}</option>`).join('')}
                </select>
              </label>
              <label class="block">
                <span class="mb-1 block text-xs font-semibold text-base-content/70">Speed</span>
                <select id="player-speed" class="select h-11 min-h-11 w-full text-base">
                  ${[0.5, 0.75, 1, 1.25, 1.5, 2].map((v) =>
                    `<option value="${v}" ${v === 1 ? 'selected' : ''}>${v}×</option>`).join('')}
                </select>
              </label>
              <label class="col-span-2 block sm:col-span-1">
                <span class="mb-1 block text-xs font-semibold text-base-content/70">Enhance picture</span>
                <span class="flex h-11 min-h-11 cursor-pointer items-center justify-between rounded-lg border border-base-300 bg-base-100 px-3">
                  <span class="text-sm">Sharpen</span>
                  <input id="player-enhance" type="checkbox" class="toggle toggle-primary" />
                </span>
              </label>
            </div>
          </div>
        </div>
        <div class="card-body min-w-0 gap-4">
          <div class="flex flex-wrap items-start justify-between gap-3">
            <h2 class="card-title min-w-0 text-lg break-all sm:text-xl">${esc(f.name || '—')}</h2>
            <div class="flex flex-wrap items-center gap-1">${badges.join('')}</div>
          </div>
          <div class="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-base-content/60">
            <span class="inline-flex items-center gap-1"><i data-lucide="user-round" class="size-3.5"></i>${esc(s.author?.username || 'unknown')}</span>
            <span class="inline-flex items-center gap-1"><i data-lucide="globe" class="size-3.5"></i>${esc(s.country || '—')}</span>
            <span class="inline-flex items-center gap-1"><i data-lucide="calendar" class="size-3.5"></i>${esc((s.created_at || '').slice(0, 10) || '—')}</span>
            <span class="inline-flex items-center gap-1"><i data-lucide="timer" class="size-3.5"></i>${esc(res.elapsed_ms ?? '?')} ms</span>
          </div>
          <div class="stats stats-vertical w-full border border-base-300 bg-base-200 sm:stats-horizontal">
            ${stat('Size', f.size_human || fmtBytes(f.size))}
            ${stat('Duration', f.duration_hms || '—')}
            ${stat('Resolution', f.width && f.height ? `${f.width}×${f.height}` : '—')}
            ${stat('Files', String(s.files_total ?? (res.files || []).length))}
          </div>
          <div class="card-actions flex-wrap items-center gap-2">
            <button id="play-btn" class="btn btn-primary btn-sm gap-2">
              <i data-lucide="play" class="size-4"></i> Play stream
            </button>
            ${proxy.download ? `<a href="${esc(proxy.download)}" class="btn btn-secondary btn-sm gap-2"><i data-lucide="download" class="size-4"></i> ${isPreview ? 'Download preview' : 'Download'}</a>` : ''}
            ${res.download_url ? `<a href="${esc(res.download_url)}" class="btn btn-accent btn-sm gap-2"><i data-lucide="zap" class="size-4"></i> Direct file</a>` : ''}
          </div>
          <p id="quality-note" class="text-xs text-base-content/50">Stream quality served: ${esc(stream.quality_served ?? '—')}p${isPreview ? ` — without sign-in TeraBox only serves a ~${esc(Math.round(stream.window_seconds || 30))}s preview. For the full video, add your own ndus cookie above and resolve again.` : ''}</p>
        </div>
      </div>

      ${res.verify_required ? verifyPanel(res) : ''}

      <div class="card card-border min-w-0 overflow-hidden bg-base-100 shadow-sm">
        <div id="explorer">${renderExplorer(res)}</div>
      </div>
    </div>`;

  icons();
  wireDlinkPanel(res);
  const startInline = () => {
    $('#stage-thumb')?.classList.add('hidden');
    $('#stage-overlay')?.classList.add('hidden');
    $('#player-wrap')?.classList.remove('hidden');
    const key = `teracore-pos:${res.file?.name || res.query?.surl || 'video'}`;
    let saved = 0;
    try { saved = Number(localStorage.getItem(key) || 0); } catch { saved = 0; }
    const win = playableWindow(res);
    const resumeAt = saved > 5 && (!win || saved < win - 5) ? saved : 0;
    currentQuality = Number(stream.quality_served) || null;
    currentPlaylist = proxy.playlist;
    play(proxy.playlist, { seekTo: resumeAt, resumeToast: resumeAt > 0 });
  };
  $('#play-btn')?.addEventListener('click', startInline);
  $('#thumb-play')?.addEventListener('click', startInline);
  wirePlayerControls(res);
  const wireExplorer = () => {
    output.querySelectorAll('[data-open-dir]').forEach((row) => {
      row.addEventListener('click', () => {
        $('#explorer').innerHTML = renderExplorer(res, row.dataset.openDir);
        icons(); wireExplorer();
      });
    });
    output.querySelectorAll('[data-dir]').forEach((btn) => {
      btn.addEventListener('click', () => {
        $('#explorer').innerHTML = renderExplorer(res, btn.dataset.dir);
        icons(); wireExplorer();
      });
    });
  };
  wireExplorer();
  output.scrollIntoView({ behavior: 'smooth', block: 'start' });
}


function syncQualityUi(served) {
  const sel = $('#player-quality');
  if (sel && served && qualityMode !== 'auto') sel.value = String(served);
  const badge = $('#quality-badge');
  if (badge && served) badge.textContent = qualityMode === 'auto' ? `Auto • ${served}p` : `${served}p`;
  const note = $('#quality-note');
  if (note && served) note.textContent = `Stream quality served: ${served}p`;
  currentQuality = served || currentQuality;
}

function wirePlayerControls(res) {
  const video = $('#player');
  if (!video) return;
  document.querySelectorAll('[data-skip]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const delta = Number(btn.dataset.skip) || 0;
      video.currentTime = clampSeek(video.currentTime + delta, res);
    });
  });
  const key = `teracore-pos:${res.file?.name || res.query?.surl || 'video'}`;

  $('#player-enhance')?.addEventListener('change', (e) => {
    video.style.filter = e.target.checked ? 'contrast(1.08) saturate(1.15) brightness(1.02)' : '';
    toast(e.target.checked ? 'Enhance on (sharpen filter)' : 'Enhance off');
  });
  $('#player-speed')?.addEventListener('change', (e) => {
    video.playbackRate = Number(e.target.value) || 1;
  });
  video.addEventListener('ratechange', () => {
    const sel = $('#player-speed');
    if (sel && Number(sel.value) !== video.playbackRate) sel.value = String(video.playbackRate);
  });
  // One switch path for manual picks and Auto adaptation.
  async function switchQuality(want, { auto = false } = {}) {
    const link = (lastResult || res).query?.canonical_url;
    if (!link || !want || want === currentQuality) return false;
    const prevQuality = currentQuality;
    const prevPlaylist = currentPlaylist;
    const at = video.currentTime || 0;
    const wasPlaying = !video.paused;
    const sel = $('#player-quality');
    if (sel) sel.disabled = true;
    toast(auto ? `Auto quality: switching to ${want}p…` : `Switching to ${want}p…`);
    try {
      const r = await fetch('/api/resolve', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ url: link, quality: want, dlink: false, cookie: cookieField() || undefined }),
      });
      const data = await r.json();
      if (data.success && data.proxy?.playlist) {
        const served = Number(data.stream?.quality_served) || want;
        lastResult = data;
        currentPlaylist = data.proxy.playlist;
        syncQualityUi(served);
        if (served !== want) toast(`${want}p is not supported for this video — Auto playing ${served}p`, 'warning');
        play(data.proxy.playlist, {
          seekTo: at, autoplay: wasPlaying,
          onFail: () => {
            toast(`Could not load ${served}p — back to ${prevQuality}p`, 'warning');
            currentPlaylist = prevPlaylist;
            syncQualityUi(prevQuality);
            play(prevPlaylist, { seekTo: at, autoplay: wasPlaying });
          },
        });
        return true;
      }
      syncQualityUi(prevQuality);
      toast(data.error?.message || 'quality not available', 'warning');
      return false;
    } catch (err) {
      syncQualityUi(prevQuality);
      toast(`quality switch failed: ${err.message}`, 'error');
      return false;
    } finally {
      if (sel) sel.disabled = false;
      autoCooldownUntil = Date.now() + 30000;
      stablePlayingSince = 0;
    }
  }
  video._switchQuality = switchQuality;

  $('#player-quality')?.addEventListener('change', async (e) => {
    if (e.target.value === 'auto') {
      qualityMode = 'auto';
      syncQualityUi(currentQuality);
      toast('Auto quality on — it will go up or down with your connection');
      return;
    }
    qualityMode = 'manual';
    await switchQuality(Number(e.target.value));
    syncQualityUi(currentQuality);
  });

  // Auto adaptation: stall -> step down; 45s stable + healthy buffer -> step up.
  video.addEventListener('playing', () => { if (!stablePlayingSince) stablePlayingSince = Date.now(); });
  video.addEventListener('waiting', () => { stablePlayingSince = 0; });
  setInterval(async () => {
    if (qualityMode !== 'auto' || video.paused || video.ended) return;
    if (Date.now() < autoCooldownUntil || !stablePlayingSince) return;
    if (Date.now() - stablePlayingSince < 45000) return;
    const opts = qualityOptions(lastResult || res);
    const idx = opts.indexOf(currentQuality);
    const bufferedAhead = video.buffered.length
      ? video.buffered.end(video.buffered.length - 1) - video.currentTime : 0;
    if (idx >= 0 && idx < opts.length - 1 && bufferedAhead > 20) {
      await switchQuality(opts[idx + 1], { auto: true });
    }
  }, 10000);

  video.addEventListener('timeupdate', () => {
    if (video.currentTime > 5 && !video.ended) {
      try { localStorage.setItem(key, String(Math.floor(video.currentTime))); } catch { /* ignore */ }
    }
  });
  video.addEventListener('ended', () => {
    try { localStorage.removeItem(key); } catch { /* ignore */ }
  });

  // Stall watchdog: retry once, then hand back to the caller's fallback.
  const armStall = () => {
    clearTimeout(stallTimer);
    stallTimer = setTimeout(() => {
      if (video.paused || video.ended || video.readyState >= 3) return;
      if (stallRetries < 1 && video.engine) {
        stallRetries += 1;
        toast('Buffering… retrying stream', 'warning');
        try { video.engine.startLoad(); } catch { /* ignore */ }
        armStall();
      } else if (video._onFail) {
        const fail = video._onFail; video._onFail = null; fail();
      } else if (qualityMode === 'auto' && video._switchQuality) {
        const opts = qualityOptions(lastResult);
        const idx = opts.indexOf(currentQuality);
        if (idx > 0) video._switchQuality(opts[idx - 1], { auto: true });
        else toast('Stream is buffering — check your connection', 'warning');
      } else {
        toast('Stream is buffering — check your connection or pick a lower quality', 'warning');
      }
    }, 8000);
  };
  video.addEventListener('waiting', armStall);
  video.addEventListener('stalled', armStall);
  video.addEventListener('playing', () => { clearTimeout(stallTimer); stallRetries = 0; });

}

function play(url, { seekTo = 0, autoplay = true, resumeToast = false, onFail = null } = {}) {
  const video = $('#player');
  if (!video || !url) return;
  video._onFail = onFail;

  const target = clampSeek(seekTo);
  let seeked = false;
  const applySeek = () => {
    if (seeked) return;
    seeked = true;
    // No resume target: still must start playback here — the immediate
    // play() below runs before hls.js has attached and silently rejects.
    const t = clampSeek(target);
    if (t > 1) {
      video.currentTime = t;
      if (resumeToast) {
        video.addEventListener('seeked', () => {
          if (Math.abs(video.currentTime - t) < 3) {
            toast(`Resumed at ${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`);
          }
        }, { once: true });
      }
    }
    if (autoplay) video.play().catch(() => {});
  };
  // Always wait for the NEW source's metadata before seeking.
  video.addEventListener('loadedmetadata', applySeek, { once: true });
  video.addEventListener('canplay', applySeek, { once: true });
  video.addEventListener('error', () => {
    if (video._onFail) { const f = video._onFail; video._onFail = null; f(); }
    else toast('Stream error — try again or pick a lower quality', 'error');
  }, { once: true });

  // Video.js hlsjs-video media: structured source, our playlist has no
  // .m3u8 extension so the type is explicit. Clear first so re-loading
  // the same URL (fallback) really reloads.
  video.removeAttribute('src');
  video.source = { src: url, type: 'application/vnd.apple.mpegurl' };
  if (autoplay && !target) video.play().catch(() => {});
}

/* ───────────────────────── actions ───────────────────────── */

let busy = false;

async function resolve(link) {
  saveCookie();
  if (busy) return;
  if (!link) {
    toast('Paste a TeraBox share link first', 'warning');
    return;
  }
  busy = true;
  const btn = $('#resolve-btn');
  const label = $('#resolve-btn-label');
  btn.classList.add('btn-disabled');
  label.textContent = 'Resolving';

  try {
    const res = await fetch('/api/resolve', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        url: link,
        quality: Number($('#quality').value),
        recursive: $('#recursive').checked,
        dlink: $('#want-dlink').checked,
        cookie: cookieField() || undefined,
      }),
    });
    const data = await res.json();
    if (!data.success) renderError(data, link);
    else {
      renderResult(data);
      if (data.verify_required) {
        toast('TeraBox asked for a browser check (verify_v2) — use the panel below, or add a fresh ndus', 'warning');
      } else if (data.stream?.anonymous_preview) {
        toast('Preview only — add your ndus cookie for the full video', 'warning');
      } else if (cookieField()) {
        toast('Signed-in session accepted — full video unlocked');
      }
    }
  } catch (err) {
    toast(`request failed: ${err.message}`, 'error');
  } finally {
    busy = false;
    label.textContent = 'Resolve';
    btn.classList.remove('btn-disabled');
  }
}

$('#resolve-form').addEventListener('submit', (event) => {
  event.preventDefault();
  resolve($('#link').value.trim());
});

/** Report the host's own NDUS session honestly: configured is a claim,
 *  verified is proof. Unverified/preview sessions never say "full video". */
async function showSessionState() {
  try {
    const res = await fetch('/api/health', { headers: { accept: 'application/json' } });
    const health = await res.json();
    const session = health?.session;
    if (!session?.configured) return;
    const note = $('#session-note');
    if (!note) return;
    note.classList.remove('hidden');
    note.classList.add('flex');

    const badge = note.querySelector('.badge');
    const text = $('#session-text');
    if (session.verified === true) {
      if (badge) { badge.className = 'badge badge-success badge-sm badge-soft'; badge.textContent = 'server session'; }
      if (text) text.textContent = 'Full video + full download enabled — the ndus box is optional.';
    } else if (session.verified === false) {
      if (badge) { badge.className = 'badge badge-warning badge-sm badge-soft'; badge.textContent = 'session rejected'; }
      if (text) text.textContent = `Host session was rejected (${session.detail || 'cookie expired'}) — paste your own ndus below for full video.`;
    } else {
      if (badge) { badge.className = 'badge badge-info badge-sm badge-soft'; badge.textContent = 'session unverified'; }
      if (text) text.textContent = 'Host session configured, not checked yet — resolve once to verify.';
    }
  } catch { /* anonymous mode: the cookie guide below still applies */ }
}

document.addEventListener('DOMContentLoaded', () => {
  icons();
  const ndus = $('#ndus');
  if (ndus && !ndus.value) ndus.value = savedCookie();
  ndus?.addEventListener('change', () => rememberCookie(ndus.value.trim()));
  showSessionState();
});
icons();



/* Motion + UX layer: staggered reveals, segmented quality, staged loading,
   drag-and-drop, paste-anywhere, scroll progress, active nav. Plain DOM,
   transform/opacity only, and everything checks prefers-reduced-motion. */
(function motionSystem() {
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const finePointer = window.matchMedia('(pointer: fine)').matches;

  /* --- scroll reveals, staggered within each row --- */
  const revealTargets = document.querySelectorAll(
    'main section:not(#resolve) .card, main section:not(#resolve) h2, main section:not(#resolve) .stats'
  );
  revealTargets.forEach((el, i) => {
    el.classList.add('reveal');
    el.style.setProperty('--d', `${(i % 3) * 110}ms`);
  });
  if ('IntersectionObserver' in window && !reduced) {
    const io = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) { entry.target.classList.add('is-visible'); io.unobserve(entry.target); }
      }
    }, { threshold: 0.12, rootMargin: '0px 0px -40px 0px' });
    revealTargets.forEach((el) => io.observe(el));
  } else {
    revealTargets.forEach((el) => el.classList.add('is-visible'));
  }

  /* --- header shrink, scroll progress, back-to-top (one rAF loop) --- */
  const header = document.querySelector('header');
  const progress = $('#scroll-progress');
  const toTop = $('#to-top');
  let ticking = false;
  function onScroll() {
    const y = window.scrollY;
    header?.classList.toggle('is-scrolled', y > 24);
    toTop?.classList.toggle('show', y > 700);
    if (progress) {
      const max = document.documentElement.scrollHeight - window.innerHeight;
      progress.style.transform = `scaleX(${max > 0 ? Math.min(y / max, 1) : 0})`;
    }
    ticking = false;
  }
  window.addEventListener('scroll', () => {
    if (!ticking) { ticking = true; requestAnimationFrame(onScroll); }
  }, { passive: true });
  onScroll();
  toTop?.addEventListener('click', () =>
    window.scrollTo({ top: 0, behavior: reduced ? 'auto' : 'smooth' }));

  /* --- active nav link follows the section on screen --- */
  const navLinks = [...document.querySelectorAll('.menu a[href^="#"]')];
  if ('IntersectionObserver' in window && navLinks.length) {
    const byId = new Map(navLinks.map((a) => [a.getAttribute('href').slice(1), a]));
    const spy = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) {
          navLinks.forEach((a) => a.classList.remove('is-active'));
          byId.get(entry.target.id)?.classList.add('is-active');
        }
      }
    }, { rootMargin: '-35% 0px -55% 0px' });
    byId.forEach((_, id) => { const s = document.getElementById(id); if (s) spy.observe(s); });
  }

  /* --- segmented quality picker: sliding pill, select stays the source --- */
  const qualitySelect = $('#quality');
  const seg = document.querySelector('.quality-seg');
  if (seg && qualitySelect) {
    const pill = seg.querySelector('.seg-pill');
    const buttons = [...seg.querySelectorAll('button[data-quality]')];
    const movePill = (btn) => {
      if (!pill || !btn) return;
      pill.style.width = `${btn.offsetWidth}px`;
      pill.style.transform = `translateX(${btn.offsetLeft - 3}px)`;
    };
    const sync = () => {
      const active = buttons.find((b) => b.dataset.quality === qualitySelect.value) || buttons[1];
      buttons.forEach((b) => b.setAttribute('aria-pressed', String(b === active)));
      movePill(active);
    };
    buttons.forEach((btn) => btn.addEventListener('click', () => {
      qualitySelect.value = btn.dataset.quality;
      sync();
    }));
    window.addEventListener('resize', sync);
    requestAnimationFrame(sync);
  }

  /* --- staged loading while resolving --- */
  const form = $('#resolve-form');
  const progressBox = $('#resolve-progress');
  const stageText = $('#resolve-stage');
  const resolveBtn = $('#resolve-btn');
  const stages = ['Contacting the mirror…', 'Reading the share…', 'Preparing the stream…', 'Almost there…'];
  let stageTimer = null;
  function startStages() {
    if (!progressBox) return;
    let i = 0;
    stageText.textContent = stages[0];
    progressBox.classList.add('show');
    clearInterval(stageTimer);
    stageTimer = setInterval(() => {
      i = Math.min(i + 1, stages.length - 1);
      stageText.textContent = stages[i];
    }, 1100);
  }
  function stopStages() {
    clearInterval(stageTimer);
    progressBox?.classList.remove('show');
  }
  form?.addEventListener('submit', startStages);
  if (resolveBtn && 'MutationObserver' in window) {
    new MutationObserver(() => {
      if (!resolveBtn.classList.contains('btn-disabled')) stopStages();
    }).observe(resolveBtn, { attributes: true, attributeFilter: ['class'] });
  }

  /* --- paste / clear / Ctrl+K --- */
  const linkInput = $('#link');
  $('#paste-btn')?.addEventListener('click', async () => {
    try {
      const text = (await navigator.clipboard.readText()).trim();
      if (!text) { toast('Clipboard is empty', 'warning'); return; }
      linkInput.value = text;
      linkInput.focus();
      toast('Link pasted — press Resolve');
    } catch {
      linkInput.focus();
      toast('Clipboard blocked by the browser — paste with Ctrl+V', 'warning');
    }
  });
  $('#clear-btn')?.addEventListener('click', () => {
    linkInput.value = '';
    linkInput.focus();
  });
  document.addEventListener('keydown', (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
      event.preventDefault();
      linkInput?.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'center' });
      linkInput?.focus({ preventScroll: true });
    }
  });

  /* --- paste anywhere, drag-and-drop a link onto the card --- */
  const looksLikeShare = (text) => /terabox|terashare|1024tera|nephobox|mirrobox|momerybox|tibibox|dumbox|4funbox|\/s\/[A-Za-z0-9_-]{6,}/i.test(text || '');
  document.addEventListener('paste', (event) => {
    const tag = document.activeElement?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    const text = event.clipboardData?.getData('text')?.trim();
    if (text && looksLikeShare(text)) {
      linkInput.value = text;
      linkInput.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'center' });
      linkInput.focus({ preventScroll: true });
      toast('Link pasted — press Resolve');
    }
  });
  if (form) {
    ['dragenter', 'dragover'].forEach((name) => form.addEventListener(name, (event) => {
      event.preventDefault();
      form.classList.add('is-dragover');
    }));
    ['dragleave', 'drop'].forEach((name) => form.addEventListener(name, (event) => {
      event.preventDefault();
      form.classList.remove('is-dragover');
    }));
    form.addEventListener('drop', (event) => {
      const text = (event.dataTransfer?.getData('text') || '').trim();
      const match = text.match(/https?:\/\/\S+/);
      if (match) {
        linkInput.value = match[0];
        linkInput.focus();
        toast('Link dropped in — press Resolve');
      }
    });
  }

  /* --- magnetic resolve button, kept subtle --- */
  if (resolveBtn && finePointer && !reduced) {
    resolveBtn.addEventListener('mousemove', (event) => {
      const r = resolveBtn.getBoundingClientRect();
      const x = (event.clientX - r.left) / r.width - 0.5;
      const y = (event.clientY - r.top) / r.height - 0.5;
      resolveBtn.style.transform = `translate(${(x * 5).toFixed(1)}px, ${(y * 4 - 1).toFixed(1)}px)`;
    });
    resolveBtn.addEventListener('mouseleave', () => { resolveBtn.style.transform = ''; });
  }
})();
