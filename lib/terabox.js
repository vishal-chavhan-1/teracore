/**
 * TeraCore core — TeraBox share resolver.
 *
 * Captured from the live fe-v5-web-share bundle and replayed exactly:
 *
 *   metadata   -> SSR `window.__INITIAL_STATE__.pinia.share.shareInfo`
 *   folder list-> GET /share/list?shorturl=1<surl>&dir=/&root=1&page=..&num=100
 *   video meta -> GET /share/mediameta?uk=&shareid=&fid=&timestamp=&jsToken=
 *   stream     -> GET /share/streaming?...&sign=HMAC_SHA1(key,"0"+"dubox"+browserid+ts)
 *   direct link-> GET /share/download?... (gated: errno 400310 "need verify_v2")
 *
 * No dependencies. Node >= 18 (fetch, AbortSignal.timeout, getSetCookie).
 */

import crypto from 'node:crypto';

export const API_HOST = 'https://www.terabox.com';
export const SHARE_PAGE = 'https://www.terabox.com/sharing/link';

/** HMAC key hard-coded in the share bundle (function ba(e, s="iuuPc...")). */
export const SIGN_KEY = 'iuuPc64E4Fhn0rTXEzrnbLph0o5qyEEa';
export const SIGN_PREFIX = '0dubox';
export const APP_ID = '250528';
export const CHANNEL = 'dubox';

export const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

/** A share token that is not captcha-gated on a given egress answers with dlink. */
export const STREAM_HOSTS = [
  'https://www.terabox.com',
  'https://www.terabox.app',
  'https://www.1024tera.com',
  'https://www.1024terabox.com',
];

/** Share pages are served by these hosts; a mirror domain just redirects here. */
export const PAGE_HOSTS = [
  'https://www.terabox.com',
  'https://www.terabox.app',
  'https://www.1024tera.com',
  'https://www.1024terabox.com',
];

export const QUALITY_TYPES = {
  360: 'M3U8_FLV_264_360',
  480: 'M3U8_FLV_264_480',
  720: 'M3U8_AUTO_720',
  1080: 'M3U8_AUTO_1080',
  2160: 'M3U8_AUTO_4K',
};

export const QUALITY_RUNGS = [360, 480, 720, 1080, 2160];

/** Real renditions for a source: never offer above the source's short side
 *  (1280x720 -> max 720, portrait 720x1280 -> max 720). Unknown size = 480 cap. */
export function qualityOptionsForSource(width, height) {
  const w = Number(width) || 0; const h = Number(height) || 0;
  const short = w && h ? Math.min(w, h) : 0;
  if (!short) return [360, 480];
  const opts = QUALITY_RUNGS.filter((q) => q <= short);
  return opts.length ? opts : [360];
}

export function capQuality(requested, width, height) {
  const opts = qualityOptionsForSource(width, height);
  const want = Number(requested) || 480;
  const ok = opts.filter((q) => q <= want);
  return ok.length ? ok[ok.length - 1] : opts[0];
}

export const CATEGORY_NAMES = {
  1: 'video',
  2: 'image',
  3: 'document',
  4: 'document',
  5: 'archive',
  6: 'audio',
  7: 'other',
};

/** errno -> [http status, reason] */
export const ERRNO_MAP = {
  0: [200, 'ok'],
  '-6': [401, 'login required'],
  105: [404, 'share not found'],
  112: [404, 'share not found'],
  116: [404, 'share not found'],
  140: [404, 'share not found'],
  118: [403, 'no permission'],
  121: [413, 'too many files'],
  130: [403, 'quality not available for anonymous session'],
  400141: [403, 'stream needs a verified session'],
  400310: [403, 'captcha verification required (verify_v2)'],
  460030: [404, 'share deleted or expired'],
  '-2': [502, 'upstream returned no share page (rate limited or blocked)'],
  '-1': [502, 'network failure reaching TeraBox mirrors'],
};

/** Every domain that serves /s/<id> share links. */
export const KNOWN_DOMAINS = new Set([
  'terabox.com', 'www.terabox.com', 'terabox.app', 'www.terabox.app',
  'terabox.net', 'terabox.jp', 'terabox.fun', 'terabox.space', 'terabox.club',
  'terabox.link', 'terabox.download', 'teraboxdownload.com', 'teraboxshare.com',
  'teraboxurl.com', 'teraboxlink.com', 'terasharelink.com', '1024tera.com',
  'www.1024tera.com', '1024terabox.com', 'www.1024terabox.com', '1024terabox.app',
  'dumbox.com', '4funbox.com', 'mirrobox.com', 't.terabox.com',
  'freeterabox.com', 'teraboxdownloads.com', 'teraboxpro.com', 'terabox.xyz',
  'terabox.me', 'terabox.site', 'terabox.online',
  // verified 2026-12-13: each 302-redirects to a real mirror share page
  'terasharefile.com', 'www.terasharefile.com',
  'terafileshare.com', 'www.terafileshare.com',
  'nephobox.com', 'www.nephobox.com',
  'teraboxapp.com', 'www.teraboxapp.com',
  'momerybox.com', 'www.momerybox.com',
  'tibibox.com', 'www.tibibox.com',
]);

const SURL_RE = /\/s\/([0-9A-Za-z_-]+)/;
const TOKEN_RE = /^[0-9A-Za-z_-]{8,}$/;

// ---------------------------------------------------------------------------
// formatting helpers
// ---------------------------------------------------------------------------

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function humanSize(num) {
  if (num === null || num === undefined || num === '') return null;
  const n = Number(num);
  if (!Number.isFinite(n)) return null;
  if (n < 1024) return `${n} B`;
  const units = ['KB', 'MB', 'GB', 'TB', 'PB'];
  let val = n;
  let i = -1;
  do {
    val /= 1024;
    i += 1;
  } while (val >= 1024 && i < units.length - 1);
  return val < 1000 ? `${val.toFixed(1)} ${units[i]}` : `${Math.round(val)} ${units[i]}`;
}

export function iso(ts) {
  const n = Number(ts);
  if (!Number.isFinite(n) || n <= 0) return null;
  return new Date(n * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

export function hms(seconds) {
  const n = Number(seconds);
  if (!Number.isFinite(n) || n <= 0) return null;
  const total = Math.round(n);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (x) => String(x).padStart(2, '0');
  return h ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

/** HMAC-SHA1 hex, identical to the site's HmacSHA1(x, KEY).toString(). */
export function hmacSign(message, key = SIGN_KEY) {
  return crypto.createHmac('sha1', key).update(message, 'utf8').digest('hex');
}

// ---------------------------------------------------------------------------
// link parsing
// ---------------------------------------------------------------------------

export class LinkError extends Error {}

/**
 * Return the raw share token (may keep the leading "1" that /s/ paths carry).
 * Accepts every known domain, /s/<id>, ?surl=..., /wap/share/filelist?surl=...
 * and bare tokens.
 */
export function parseLink(text) {
  if (!text) throw new LinkError('empty link');
  let t = String(text).trim().replace(/^["']+|["']+$/g, '');
  if (!t) throw new LinkError('empty link');

  if (!t.includes('://') && !t.includes('/')) {
    if (TOKEN_RE.test(t)) return t;
    throw new LinkError(`not a share token: ${t}`);
  }

  if (!t.includes('://')) t = `https://${t}`;

  let url;
  try {
    url = new URL(t);
  } catch {
    throw new LinkError(`cannot parse link: ${t}`);
  }

  for (const key of ['surl', 'shorturl', 's']) {
    const raw = (url.searchParams.get(key) || '').trim();
    if (!raw) continue;
    const m = SURL_RE.exec(`/s/${raw}`);
    return m ? m[1] : raw;
  }

  const m = SURL_RE.exec(url.pathname);
  if (m) return m[1];

  const tail = url.pathname.replace(/\/+$/, '').split('/').pop() || '';
  if (TOKEN_RE.test(tail)) return tail;

  const host = (url.hostname || '').toLowerCase();
  if (host && !KNOWN_DOMAINS.has(host)) throw new LinkError(`unsupported domain: ${host}`);
  throw new LinkError(`no share id in link: ${t}`);
}

/** A /s/ token is "1" + surl; accept the raw surl too. Try the raw form first:
 *  the "1"-prefixed page can render an empty shareInfo shell while the raw one
 *  carries the real payload. */
export function surlCandidates(token) {
  if (token.startsWith('1') && token.length > 12) return [token.slice(1), token];
  return [token];
}

export function canonicalUrl(surl) {
  return `${API_HOST}/s/1${surl}`;
}

// ---------------------------------------------------------------------------
// SSR state parsing
// ---------------------------------------------------------------------------

const STATE_RE = /window\.__INITIAL_STATE__\s*=\s*/;

export function parseInitialState(html) {
  const m = STATE_RE.exec(html);
  if (!m) throw new Error('__INITIAL_STATE__ missing');
  const start = html.indexOf('{', m.index + m[0].length);
  if (start < 0) throw new Error('__INITIAL_STATE__ missing');

  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = start; i < html.length; i += 1) {
    const ch = html[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') inStr = true;
    else if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        const state = JSON.parse(html.slice(start, i + 1));
        const info = state?.pinia?.share?.shareInfo;
        if (!info || typeof info !== 'object') throw new Error('shareInfo missing');
        return info;
      }
    }
  }
  throw new Error('unterminated __INITIAL_STATE__');
}

export function parseJsToken(html) {
  let m = /fn%28%22([0-9A-Fa-f]{40,})%22%29/.exec(html);
  if (m) return m[1];
  let decoded = html;
  try {
    decoded = decodeURIComponent(html);
  } catch {
    /* html may contain a stray % sequence */
  }
  m = /fn\("([0-9A-Fa-f]{40,})"\)/.exec(decoded);
  return m ? m[1] : null;
}

// ---------------------------------------------------------------------------
// client
// ---------------------------------------------------------------------------

export class TeraboxError extends Error {
  constructor(errno, message, status) {
    const mapped = ERRNO_MAP[String(errno)] || [502, 'upstream error'];
    super(`errno ${errno}: ${message}`);
    this.name = 'TeraboxError';
    this.errno = Number(errno);
    this.detail = message;
    this.status = status || mapped[0];
    this.reason = mapped[1];
  }
}

/**
 * Accept whatever the user pastes: bare ndus value, `ndus=<value>`, or a
 * whole Cookie header copied from devtools. Returns just the value.
 */
export function normalizeNdus(input) {
  if (!input) return null;
  let t = String(input).trim().replace(/^cookie:\s*/i, '');
  const m = /(?:^|;\s*)ndus=([^;\s]+)/i.exec(t);
  if (m) t = m[1];
  t = t.replace(/^["']+|["';]+$/g, '').trim();
  return t || null;
}

class CookieJar {
  constructor() {
    this.map = new Map();
  }

  set(name, value) {
    if (name) this.map.set(name, value);
  }

  get(name) {
    return this.map.get(name) || '';
  }

  absorb(res) {
    let list = typeof res.headers.getSetCookie === 'function'
      ? res.headers.getSetCookie()
      : [];
    if (!list.length) {
      // Some runtimes fold Set-Cookie into one header. Split on commas that
      // start a new cookie (a comma inside Expires= is followed by a space
      // and a day name, not by name=).
      const folded = res.headers.get('set-cookie');
      if (folded) list = folded.split(/,(?=[^;,\s]+?=)/);
    }
    for (const raw of list) {
      const pair = String(raw).split(';')[0];
      const i = pair.indexOf('=');
      if (i > 0) this.set(pair.slice(0, i).trim(), pair.slice(i + 1).trim());
    }
  }

  header() {
    return [...this.map].map(([k, v]) => `${k}=${v}`).join('; ');
  }
}

export class TeraboxClient {
  constructor({ timeout = 30, retries = 3, delay = 1.2, proxies, cookies } = {}) {
    this.timeout = timeout;
    this.retries = Math.max(1, retries);
    this.delay = delay;
    this.jar = new CookieJar();
    this.proxies = proxies || null;
    this.jsToken = null;
    this.shareInfo = {};
    this.surl = null;
    this.referer = SHARE_PAGE;
    this.origin = API_HOST;
    this.listShorturl = null;
    this.resolveAttempts = [];
    this.ndus = null;
    if (cookies) for (const [k, v] of Object.entries(cookies)) {
      if (k === 'ndus') this.setNdus(v); else this.jar.set(k, v);
    }
  }

  /** User's own signed-in session. Preserved: upstream Set-Cookie must
   *  never overwrite it with an anonymous ndus mid-flow. */
  setNdus(value) {
    const v = normalizeNdus(value);
    if (v) { this.ndus = v; this.jar.set('ndus', v); }
    return this.ndus;
  }

  /** Apply a pasted session: a bare ndus value, `ndus=...`, or a full
   *  Cookie header. A full header is kept whole, so any companion cookie
   *  (csrfToken, lang, ...) the account needs travels with ndus. */
  setSession(value) {
    const raw = String(value ?? '').trim().replace(/^cookie:\s*/i, '');
    if (!raw) return this.ndus;
    if (raw.includes(';') || /^[^=;\s]+=[^;]*/.test(raw)) {
      for (const part of raw.split(';')) {
        const i = part.indexOf('=');
        if (i <= 0) continue;
        const k = part.slice(0, i).trim();
        const v = part.slice(i + 1).trim().replace(/^["']+|["']+$/g, '');
        if (!k || !v) continue;
        if (k.toLowerCase() === 'ndus') this.ndus = v;
        this.jar.set(k, v);
      }
    }
    if (!this.ndus) this.setNdus(raw);
    return this.ndus;
  }

  async request(method, url, opts = {}) {
    const u = new URL(url);
    if (opts.params) {
      for (const [k, v] of Object.entries(opts.params)) {
        if (v !== undefined && v !== null && v !== '') u.searchParams.set(k, String(v));
      }
    }
    const headers = {
      'User-Agent': USER_AGENT,
      'Accept-Language': 'en-US,en;q=0.9',
      ...(opts.headers || {}),
    };
    const cookie = this.jar.header();
    if (cookie) headers.Cookie = cookie;

    const attempts = Math.max(1, opts.retries ?? this.retries);
    const timeoutMs = Math.max(1000, (opts.timeout ?? this.timeout) * 1000);

    let lastErr = null;
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      try {
        const res = await fetch(u, {
          method,
          headers,
          redirect: 'follow',
          signal: AbortSignal.timeout(timeoutMs),
        });
        this.jar.absorb(res);
        if (this.ndus) this.jar.set('ndus', this.ndus); // session wins
        if ([429, 500, 502, 503, 504].includes(res.status) && attempt + 1 < attempts) {
          await sleep(this.delay * 1000 * (attempt + 1) * 2);
          continue;
        }
        return res;
      } catch (err) {
        lastErr = err;
        if (attempt + 1 < attempts) await sleep(this.delay * 1000 * (attempt + 1));
      }
    }
    throw new TeraboxError(-1, `network failure: ${lastErr?.message || lastErr}`, 502);
  }

  /**
   * Fetch the share page and read the SSR payload.
   *
   * Two things make this less trivial than one GET:
   *   - a /s/ token is "1"+surl, and the "1"-prefixed page can render an empty
   *     shareInfo shell, so the raw surl is tried first;
   *   - TeraBox throttles bursts by returning a page *without*
   *     `window.__INITIAL_STATE__` (HTTP 200, no share data). That is not a
   *     deleted share, so it is retried instead of reported as 404.
   */
  async loadShare(link) {
    const token = parseLink(link);
    const candidates = surlCandidates(token);
    const inputHost = (() => {
      try {
        const h = new URL(/^https?:\/\//.test(link) ? link : `https://${link}`).origin;
        return KNOWN_DOMAINS.has(new URL(h).hostname.toLowerCase()) ? h : null;
      } catch {
        return null;
      }
    })();

    const diag = [];
    let missingShare = false;
    let rateLimited = false;
    let networkFailures = 0;

    for (let round = 0; round < 2; round += 1) {
      const hosts = round === 0
        ? PAGE_HOSTS
        : [...new Set([...PAGE_HOSTS, ...(inputHost ? [inputHost] : [])])];

      for (const candidate of candidates) {
        for (const host of hosts) {
          const base = { host, candidate, round };
          let res;
          try {
            res = await this.request('GET', `${host}/sharing/link`, {
              params: { surl: candidate },
              // a dead mirror must not eat 30 s x retries
              timeout: 15,
              retries: round === 0 ? 1 : 2,
            });
          } catch (err) {
            networkFailures += 1;
            diag.push({ ...base, error: String(err.message || err).slice(0, 100) });
            continue;
          }

          const html = await res.text();
          const entry = { ...base, status: res.status, bytes: html.length };
          if (res.status !== 200) {
            diag.push({ ...entry, problem: `http ${res.status}` });
            continue;
          }
          if (!html.includes('__INITIAL_STATE__')) {
            // throttle / abuse page — retry, never call the share deleted
            rateLimited = true;
            diag.push({ ...entry, problem: 'no __INITIAL_STATE__ (throttled?)' });
            continue;
          }

          let info;
          try {
            info = parseInitialState(html);
          } catch (err) {
            diag.push({ ...entry, problem: err.message });
            continue;
          }

          const errno = Number(info.errno || 0);
          const hasShare = Boolean(info.shareid)
            && (Number(info.filesTotal || 0) >= 1 || Boolean(info.fileInfo));
          if (errno === 0 && hasShare) {
            this.surl = String(info.surl || candidate);
            this.shareInfo = info;
            this.jsToken = parseJsToken(html);
            this.referer = res.url || `${host}/sharing/link?surl=${candidate}`;
            // Follow the mirror that actually answered: folder listing,
            // mediameta and streaming must not be pinned to www.terabox.com,
            // which is unreachable from some regions/deployments.
            try {
              const won = new URL(res.url || host).origin;
              this.origin = STREAM_HOSTS.includes(won) || PAGE_HOSTS.includes(won) ? won : host;
            } catch {
              this.origin = host;
            }
            this.resolveAttempts = diag;
            return info;
          }

          if ([460030, 105, 140, 112, 116].includes(errno)) missingShare = true;
          diag.push({ ...entry, errno, problem: hasShare ? `errno ${errno}` : 'empty shareInfo' });
        }
      }

      if (round === 0) await sleep(1400);
    }

    this.resolveAttempts = diag;
    if (missingShare) {
      throw new TeraboxError(460030, 'share not found, deleted or expired');
    }
    if (rateLimited) {
      throw new TeraboxError(
        -2,
        'the share page came back without share data (rate limited or blocked); retry in a minute',
      );
    }
    if (networkFailures > 0) {
      // Every mirror failed at the network layer. That is NOT a deleted
      // share — say so, instead of misleading the user with errno 460030.
      throw new TeraboxError(
        -1,
        'network failure: could not reach any TeraBox mirror from this server; the share may still exist, retry in a minute',
        502,
      );
    }
    throw new TeraboxError(-2, 'no share data in the page for this token');
  }

  /**
   * List one directory.
   *
   * `shorturl` wants the **raw surl** (no leading "1"). The prefixed form only
   * happens to work on some shares; on others it answers errno 105. Both are
   * tried, raw first, and the winner is remembered.
   */
  async listDir(dir = '/') {
    if (!this.surl) throw new TeraboxError(-1, 'loadShare() first');
    const forms = [this.surl];
    const prefixed = `1${this.surl}`;
    if (prefixed !== this.surl) forms.push(prefixed);
    const order = this.listShorturl
      ? [this.listShorturl, ...forms.filter((f) => f !== this.listShorturl)]
      : forms;

    const out = [];
    for (let page = 1; page <= 20; page += 1) {
      let data = null;
      let lastErr = null;
      const hosts = [...new Set([this.origin, ...STREAM_HOSTS])];
      outer: for (const host of hosts) {
        for (const shorturl of order) {
          const params = {
            app_id: APP_ID, web: 1, channel: CHANNEL, clienttype: 0,
            shorturl, dir, page, num: 100,
            order: 'time', desc: 1, scene: '',
          };
          if (dir === '/') params.root = 1;
          let res;
          try {
            res = await this.request('GET', `${host}/share/list`, {
              params,
              headers: { Referer: this.referer, 'X-Requested-With': 'XMLHttpRequest' },
              timeout: 15,
              retries: 1,
            });
          } catch (err) {
            lastErr = err instanceof TeraboxError
              ? err
              : new TeraboxError(-1, `network failure: ${err.message || err}`, 502);
            continue;
          }
          try {
            data = await res.json();
          } catch {
            lastErr = new TeraboxError(-1, 'non-JSON list response', 502);
            data = null;
            continue;
          }
          const errno = Number(data.errno || 0);
          if (errno === 0) {
            this.listShorturl = shorturl;
            this.origin = host;
            lastErr = null;
            break outer;
          }
          lastErr = new TeraboxError(errno, String(data.errmsg || 'list failed'));
          data = null;
        }
      }
      if (!data) throw lastErr;
      const batch = Array.isArray(data.list) ? data.list : [];
      out.push(...batch);
      if (batch.length < 100) break;
      if (this.delay) await sleep(this.delay * 1000);
    }
    return out;
  }

  streamUrl(file, quality = 480, shareId, uk) {
    const sid = String(shareId || this.shareInfo.shareid || '');
    const ownerUk = String(uk || this.shareInfo.uk || '');
    const ts = Math.floor(Date.now() / 1000);
    const browserid = this.jar.get('browserid');
    const sign = hmacSign(`${SIGN_PREFIX}${browserid}${ts}`);
    const stype = QUALITY_TYPES[Number(quality)] || QUALITY_TYPES[480];
    const params = new URLSearchParams({
      uk: ownerUk, shareid: sid, type: stype,
      fid: String(file.fs_id ?? file.fsid ?? ''), sign, timestamp: ts,
      jsToken: this.jsToken || '', esl: '1', isplayer: '1', ehps: '1',
      clienttype: '0', app_id: APP_ID, web: '1', channel: CHANNEL,
    });
    return `${this.origin}/share/streaming?${params.toString()}`;
  }

  /**
   * Anonymous sessions are only served M3U8_FLV_264_360 / _480; anything
   * higher answers errno 130 unless the session carries a logged-in cookie.
   * Falls back down the chain and returns the first playlist that is real.
   */
  async resolveStream(file, quality = 480, { shareId, uk } = {}) {
    const chain = [];
    for (const q of QUALITY_RUNGS.filter((r) => r <= (Number(quality) || 480)).reverse()) chain.push(q); if (!chain.length) chain.push(360);

    let lastErrno = null;
    for (const q of chain) {
     for (const host of [...new Set([this.origin, ...STREAM_HOSTS])]) {
      const url = this.streamUrl(file, q, shareId, uk).replace(this.origin, host);
      let res;
      try {
        res = await this.request('GET', url, {
          headers: { Referer: this.referer },
          timeout: 15,
          retries: 1,
        });
      } catch {
        lastErrno = -1;
        continue;
      }
      const ctype = res.headers.get('content-type') || '';
      if (ctype.includes('application/x-mpegURL')) {
        const body = await res.text();
        const segments = body
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter((l) => l.startsWith('http'));
        if (!segments.length) continue;
        let window = 0;
        for (const d of body.match(/#EXTINF:([\d.]+)/g) || []) {
          window += Number(String(d).split(':')[1]) || 0;
        }
        return {
          url,
          quality: q,
          first_segment: segments[0],
          segments,
          window_seconds: Math.round(window * 100) / 100,
          ended: body.includes('#EXT-X-ENDLIST'),
        };
      }
      try {
        lastErrno = Number((await res.json()).errno);
      } catch {
        lastErrno = null;
      }
      // A quality gate (130) is the same on every mirror; only network
      // failures and session errors are worth trying on the next host.
      if (lastErrno === 130) break;
     }
    }
    return { url: null, quality: null, first_segment: null, segments: [], errno: lastErrno };
  }

  async mediameta(file) {
    const params = {
      app_id: APP_ID, web: 1, channel: CHANNEL, clienttype: 0,
      psign: 0, clientfrom: 'h5',
      uk: String(this.shareInfo.uk ?? ''),
      shareid: String(this.shareInfo.shareid ?? ''),
      fid: String(file.fs_id ?? ''),
      timestamp: Math.floor(Date.now() / 1000),
      jsToken: this.jsToken || '',
    };
    for (const host of [...new Set([this.origin, ...STREAM_HOSTS])]) {
      try {
        const res = await this.request('GET', `${host}/share/mediameta`, {
          params, headers: { Referer: this.referer }, timeout: 12, retries: 1,
        });
        const data = await res.json();
        if (Number(data.errno || 0) === 0) return data;
      } catch {
        /* try the next mirror; metadata is best-effort */
      }
    }
    return {};
  }

  /** Ask /share/download for a direct URL, trying every known host. */
  async dlink(files) {
    const info = this.shareInfo;
    const fids = [...files].map((f) => String(f.fs_id ?? ''));
    const params = {
      shareid: String(info.shareid ?? ''), sign: info.sign ?? '',
      timestamp: info.timestamp ?? '', fid_list: JSON.stringify(fids),
      uk: String(info.uk ?? ''), primaryid: String(info.shareid ?? ''),
      scene: 'purchased_list', product: 'share', nozip: 0,
      app_id: APP_ID, web: 1, channel: CHANNEL, clienttype: 0,
    };
    const attempts = [];
    let firstError = null;
    for (const host of STREAM_HOSTS) {
      let data;
      try {
        const res = await this.request('GET', `${host}/share/download`, {
          params,
          headers: { Referer: this.referer, 'X-Requested-With': 'XMLHttpRequest' },
          timeout: 12,
          retries: 1,
        });
        data = await res.json();
      } catch (err) {
        attempts.push({ host, errno: -1, errmsg: String(err.message || err).slice(0, 120) });
        continue;
      }
      const errno = Number(data.errno || 0);
      if (errno === 0 && data.dlink) {
        attempts.push({ host, errno: 0 });
        return { url: data.dlink, error: null, host, attempts };
      }
      const mapped = ERRNO_MAP[String(errno)] || [403, 'gated'];
      const entry = {
        errno,
        errmsg: data.errmsg || data.show_msg || 'no dlink',
        status: mapped[0],
        reason: mapped[1],
      };
      attempts.push({ host, ...entry });
      if (!firstError) firstError = entry;
      // The verify_v2 gate is per account/IP, not per mirror: every other host
      // answers the same code. Stop here instead of burning four timeouts.
      if (errno === 400310) break;
    }
    return { url: null, error: firstError, host: null, attempts };
  }

  /** Fetch the verify_v2 captcha image so a human can see what is being asked. */
  async captcha() {
    const params = { prod: 'shareverify', app_id: APP_ID, web: 1, channel: CHANNEL, clienttype: 0 };
    try {
      const res = await this.request('GET', `${API_HOST}/api/getcaptcha`, {
        params, headers: { Referer: this.referer },
      });
      const data = await res.json();
      if (Number(data.errno || 0) !== 0) return null;
      return {
        image_url: data.vcode_img,
        vcode_str: data.vcode_str,
        note: 'solve the image, then POST /share/verify with vcode + vcode_str',
      };
    } catch {
      return null;
    }
  }

  static fileObj(raw) {
    let cat = raw.category;
    const catNum = Number(cat);
    if (Number.isFinite(catNum)) cat = catNum;
    const thumbs = raw.thumbs || {};
    const sizeNum = String(raw.size ?? '');
    return {
      name: raw.server_filename || raw.filename || null,
      path: raw.path ?? null,
      fs_id: raw.fs_id ?? null,
      is_dir: String(raw.isdir) === '1',
      size: /^\d+$/.test(sizeNum) ? Number(sizeNum) : null,
      size_human: humanSize(sizeNum),
      md5: raw.md5 || null,
      category: cat ?? null,
      category_name: Number.isFinite(cat) ? CATEGORY_NAMES[cat] || 'other' : 'other',
      created_at: iso(raw.server_ctime || raw.local_ctime),
      modified_at: iso(raw.server_mtime || raw.local_mtime),
      duration: /^\d+$/.test(String(raw.duration ?? '')) ? Number(raw.duration) : null,
      duration_hms: hms(raw.duration),
      width: raw.width ?? null,
      height: raw.height ?? null,
      thumbnail: thumbs.url1 || thumbs.icon || null,
      thumbnails: Object.fromEntries(
        Object.entries(thumbs).filter(([k]) => ['icon', 'url1', 'url2', 'url3'].includes(k)),
      ),
      stream_url: null,
      stream_quality: null,
      download_url: null,
    };
  }

  async fetchAll(link, { quality = 480, wantDlink = true, recursive = false } = {}) {
    const started = Date.now();
    let info;
    try {
      info = await this.loadShare(link);
    } catch (err) {
      const e = err instanceof TeraboxError ? err : new TeraboxError(-1, err.message, 502);
      return {
        status: e.status,
        success: false,
        error: {
          errno: e.errno,
          message: e.detail || e.message,
          reason: e.reason,
          attempts: (this.resolveAttempts || []).slice(-10),
        },
        query: { input: link },
        elapsed_ms: Date.now() - started,
      };
    }

    const shareId = info.shareid;
    const uk = info.uk;
    const filesTotal = Number(info.filesTotal || 0);
    // A one-entry share can still be a *folder* holding that one file. Only a
    // regular file is read straight from the page state.
    const single = filesTotal === 1 && info.fileInfo && String(info.fileInfo.isdir) !== '1'
      ? info.fileInfo
      : null;

    let rawFiles = [];
    if (single) {
      rawFiles = [single];
    } else {
      // `filePathList[0]` is the shared folder itself, not its parent. The
      // listing at dir=/ returns that folder as an entry, so descend into it
      // always; deeper folders only when `recursive` is set.
      const shareRoot = String(((info.filePathList || ['/'])[0]) || '/').replace(/\/+$/, '') || '/';
      const queue = ['/'];
      const seen = new Set();
      while (queue.length && rawFiles.length < 5000) {
        const current = queue.shift();
        if (seen.has(current)) continue;
        seen.add(current);
        let batch;
        try {
          batch = await this.listDir(current);
        } catch (err) {
          if (current === '/') throw err;
          continue;
        }
        for (const item of batch) {
          if (String(item.isdir) === '1') {
            const p = String(item.path || '').replace(/\/+$/, '');
            if (p && (recursive || p === shareRoot)) queue.push(`${p}/`);
          } else {
            rawFiles.push(item);
          }
        }
        if (this.delay) await sleep(this.delay * 1000);
      }
    }

    const files = rawFiles
      .filter((f) => String(f.isdir) !== '1')
      .map((f) => TeraboxClient.fileObj(f));
    const totalSize = files.reduce((acc, f) => acc + (f.size || 0), 0);

    let downloadError = null;
    let dlinkAttempts = [];
    let captcha = null;
    if (wantDlink && files.length) {
      const dl = await this.dlink(single ? rawFiles : rawFiles.slice(0, 100));
      downloadError = dl.error;
      dlinkAttempts = dl.attempts || [];
      if (dl.url) files[0].download_url = dl.url;
      else if (downloadError && downloadError.errno === 400310) captcha = await this.captcha();
    }

    let metaBudget = 10;
    for (const f of files) {
      if (metaBudget <= 0) break;
      if (f.category_name !== 'video') continue;
      const meta = await this.mediameta(f);
      if (meta && Object.keys(meta).length) {
        f.duration = meta.duration ?? f.duration;
        f.duration_hms = hms(f.duration);
        f.width = meta.width ?? f.width;
        f.height = meta.height ?? f.height;
        f.real_md5 = meta.real_md5 ?? null;
      }
      metaBudget -= 1;
      if (this.delay) await sleep(this.delay * 1000);
    }

    let playUrl = null;
    let servedQuality = null;
    let windowSeconds = null;
    let firstSegment = null;
    let segments = [];
    let streamEnded = false;
    for (const f of files) {
      if (f.category_name !== 'video') continue;
      const st = await this.resolveStream(f, capQuality(quality, f.width, f.height), { shareId, uk });
      if (st.url) {
        f.stream_url = st.url;
        f.stream_quality = st.quality;
        f.stream_segments = st.segments;
        f.window_seconds = st.window_seconds;
        if (!playUrl) {
          playUrl = st.url;
          servedQuality = st.quality;
          windowSeconds = st.window_seconds;
          firstSegment = st.first_segment;
          segments = st.segments;
          streamEnded = st.ended;
        }
      }
      if (this.delay) await sleep(this.delay * 1000);
    }

    const primary = files[0] || null;
    const fileDuration = primary ? primary.duration : null;
    const author = {
      username: info.username || info.share_username || null,
      uk: uk !== undefined && uk !== null ? String(uk) : null,
      avatar: info.head_url || null,
    };

    return {
      status: 200,
      success: true,
      query: {
        input: link,
        canonical_url: canonicalUrl(this.surl),
        surl: this.surl,
        share_id: shareId !== undefined ? String(shareId) : null,
        host: API_HOST,
      },
      share: {
        share_id: shareId !== undefined ? String(shareId) : null,
        uk: uk !== undefined && uk !== null ? String(uk) : null,
        author,
        country: info.country ?? null,
        region: info.region_name ?? null,
        created_at: iso(info.ctime),
        expires_in_days: info.expireDays ?? null,
        files_total: filesTotal || files.length,
        total_size: totalSize,
        total_size_human: humanSize(totalSize),
      },
      file: primary,
      files,
      thumbnail: primary ? primary.thumbnail : null,
      play_url: playUrl,
      stream: {
        quality_requested: Number(quality),
        quality_capped: primary ? capQuality(quality, primary.width, primary.height) : Number(quality),
        quality_options: primary ? qualityOptionsForSource(primary.width, primary.height) : [360, 480],
        quality_served: servedQuality,
        playlist_url: playUrl,
        first_segment: firstSegment,
        segments,
        segment_count: segments.length,
        content_type: firstSegment ? 'application/vnd.apple.mpegurl' : null,
        window_seconds: windowSeconds,
        ended: streamEnded,
        anonymous_preview: Boolean(windowSeconds && fileDuration && windowSeconds < fileDuration - 2),
        note: servedQuality && servedQuality < Number(quality)
          ? (primary && capQuality(quality, primary.width, primary.height) < Number(quality)
            ? `source is ${primary.width}x${primary.height}; max real quality is ${capQuality(quality, primary.width, primary.height)}p`
            : 'anonymous sessions are served 480p/360p; 720p+ needs a signed-in cookie')
          : undefined,
      },
      download_url: primary ? primary.download_url : null,
      download_error: downloadError,
      verify_required: Boolean(downloadError && downloadError.errno === 400310),
      dlink_attempts: dlinkAttempts,
      captcha,
      server_time: iso(info.timestamp),
      elapsed_ms: Date.now() - started,
    };
  }
}
