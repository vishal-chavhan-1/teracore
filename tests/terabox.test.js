/**
 * Offline suite. No network, no real share tokens.
 *   npm test        (node --test tests/*.test.js)
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  parseLink,
  surlCandidates,
  canonicalUrl,
  humanSize,
  hms,
  iso,
  hmacSign,
  parseInitialState,
  parseJsToken,
  TeraboxClient,
  TeraboxError,
  QUALITY_TYPES,
} from '../lib/terabox.js';

import { encodeToken, decodeToken, route, envNdu, sessionConfigured, sessionInfo, noteSessionVerdict } from '../lib/app.js';

const HEX = 'A'.repeat(192);

// Synthetic share page. Every identifier here is fake on purpose.
const STATE_HTML = `<html><body><script>
window.__INITIAL_STATE__ = {"pinia":{"share":{"shareInfo":{"errno":0,
"shareid":1000000001,"uk":"0000000000001","username":"US***R","surl":"DEMOtoken0001",
"ctime":1700000000,"expireDays":0,"filesTotal":1,"country":"XX","region_name":"eu",
"head_url":"https://example.com/avatar.png","sign":"deadbeefdeadbeefdeadbeefdeadbeefdeadbeef",
"timestamp":1700000000,"fileInfo":{"category":"1","dlink":"","fs_id":"100000000000001",
"isdir":"0","md5":"0123456789abcdef0123456789abcdef","server_ctime":"1700000000",
"server_mtime":"1700000000","server_filename":"demo-video.mp4",
"size":"732854110","duration":"3483","width":1280,"height":720,
"thumbs":{"url1":"https://example.com/thumb.jpg","icon":"https://example.com/icon.png"}}}}}};
window.jsToken = a;
</script>
<script src="https://example.com/static.js?fn%28%22${HEX}%22%29"></script>
</body></html>`;

// ---------------------------------------------------------------------------
// link parsing
// ---------------------------------------------------------------------------

test('parseLink: every mirror domain and /s/ path', () => {
  const cases = {
    'https://terasharefile.com/s/1DEMOtoken0001': '1DEMOtoken0001',
    'https://teraboxshare.com/s/1DEMOtoken0002': '1DEMOtoken0002',
    'https://teraboxurl.com/s/1DEMOtoken0003': '1DEMOtoken0003',
    'https://1024terabox.com/s/1DEMOtoken0004': '1DEMOtoken0004',
    'https://www.1024tera.com/s/1DEMOtoken0005': '1DEMOtoken0005',
    'https://www.terabox.com/s/1DEMOtoken0001': '1DEMOtoken0001',
    'https://terabox.app/s/1DEMOtoken0001': '1DEMOtoken0001',
    'https://teraboxlink.com/s/1DEMOtoken0001': '1DEMOtoken0001',
    'terabox.com/s/1DEMOtoken0001': '1DEMOtoken0001',
  };
  for (const [url, expected] of Object.entries(cases)) {
    assert.equal(parseLink(url), expected, url);
  }
});

test('parseLink: query-style links', () => {
  assert.equal(
    parseLink('https://www.terabox.com/sharing/link?surl=DEMOtoken0001&x=1'),
    'DEMOtoken0001',
  );
  assert.equal(
    parseLink('https://www.1024tera.com/wap/share/filelist?surl=DEMOtoken0006'),
    'DEMOtoken0006',
  );
  assert.equal(
    parseLink('https://www.terabox.com/sharing/link?surl=1DEMOtoken0001'),
    '1DEMOtoken0001',
  );
});

test('parseLink: bare tokens and trimming', () => {
  assert.equal(parseLink('1DEMOtoken0001'), '1DEMOtoken0001');
  assert.equal(parseLink('  DEMOtoken0001  '), 'DEMOtoken0001');
  assert.equal(parseLink('"https://terabox.com/s/1DEMOtoken0007"'), '1DEMOtoken0007');
});

test('parseLink: rejects garbage', () => {
  for (const bad of ['', '   ', 'https://example.com/hello', 'https://www.terabox.com/', 'hi there']) {
    assert.throws(() => parseLink(bad), undefined, bad);
  }
});

test('surlCandidates: raw surl first, then the /s/ token', () => {
  assert.deepEqual(surlCandidates('1DEMOtoken0001'), ['DEMOtoken0001', '1DEMOtoken0001']);
  assert.deepEqual(surlCandidates('DEMOtoken0001'), ['DEMOtoken0001']);
});

test('canonicalUrl keeps exactly one leading 1', () => {
  assert.equal(canonicalUrl('DEMOtoken0001'), 'https://www.terabox.com/s/1DEMOtoken0001');
});

// ---------------------------------------------------------------------------
// formatting
// ---------------------------------------------------------------------------

test('humanSize', () => {
  assert.equal(humanSize(0), '0 B');
  assert.equal(humanSize(512), '512 B');
  assert.equal(humanSize(1536), '1.5 KB');
  assert.equal(humanSize(1709862), '1.6 MB');
  assert.equal(humanSize(732854110), '698.9 MB');
  assert.equal(humanSize('9884035'), '9.4 MB');
  assert.equal(humanSize(null), null);
  assert.equal(humanSize('nope'), null);
});

test('hms', () => {
  assert.equal(hms(3483), '58:03');
  assert.equal(hms(3723), '1:02:03');
  assert.equal(hms(19), '0:19');
  assert.equal(hms(0), null);
});

test('iso', () => {
  assert.equal(iso(1700000000), '2023-11-14T22:13:20Z');
  assert.equal(iso(0), null);
});

test('hmacSign matches the site bundle vector', () => {
  assert.equal(
    hmacSign('0duboxTESTBROWSER1700000000'),
    '2532f9f3737485ba9cb2f839e32dc6a0d91064f7',
  );
});

// ---------------------------------------------------------------------------
// state parsing
// ---------------------------------------------------------------------------

test('parseInitialState', () => {
  const info = parseInitialState(STATE_HTML);
  assert.equal(info.shareid, 1000000001);
  assert.equal(info.username, 'US***R');
  assert.equal(info.fileInfo.size, '732854110');
});

test('parseJsToken', () => {
  const tok = parseJsToken(STATE_HTML);
  assert.ok(tok);
  assert.equal(tok.length, 192);
});

test('parseInitialState rejects pages without state', () => {
  assert.throws(() => parseInitialState('<html>nothing</html>'), /__INITIAL_STATE__ missing/);
});

test('parseInitialState rejects a page with no shareInfo', () => {
  assert.throws(
    () => parseInitialState('window.__INITIAL_STATE__ = {"pinia":{}};'),
    /shareInfo missing/,
  );
});

// ---------------------------------------------------------------------------
// file normalisation
// ---------------------------------------------------------------------------

test('fileObj maps a raw list entry', () => {
  const obj = TeraboxClient.fileObj({
    server_filename: 'a.mp4',
    path: '/x/a.mp4',
    fs_id: '1',
    isdir: '0',
    size: '1709862',
    md5: 'abc',
    category: '1',
    server_ctime: '1700000000',
    server_mtime: '1700000100',
    duration: '12',
    width: 640,
    height: 360,
    thumbs: { url1: 't1', icon: 'i' },
  });
  assert.equal(obj.name, 'a.mp4');
  assert.equal(obj.size_human, '1.6 MB');
  assert.equal(obj.category_name, 'video');
  assert.equal(obj.thumbnail, 't1');
  assert.equal(obj.duration_hms, '0:12');
  assert.equal(obj.is_dir, false);
});

// ---------------------------------------------------------------------------
// full assembly, network stubbed
// ---------------------------------------------------------------------------

function stubbedClient(info) {
  const client = new TeraboxClient({ delay: 0 });
  client.loadShare = async () => {
    client.surl = 'DEMOtoken0001';
    client.jsToken = HEX;
    client.shareInfo = info;
    return info;
  };
  client.dlink = async () => ({
    url: null,
    error: {
      errno: 400310,
      errmsg: 'need verify_v2',
      status: 403,
      reason: 'captcha verification required (verify_v2)',
    },
    host: null,
    attempts: [{ host: 'https://www.terabox.com', errno: 400310 }],
  });
  client.captcha = async () => ({ image_url: 'https://example.com/captcha.jpg', vcode_str: 'x' });
  client.mediameta = async () => ({ duration: 3483, width: 1280, height: 720, real_md5: 'c52762c9' });
  client.resolveStream = async () => ({
    url: 'https://www.terabox.com/share/streaming?uk=0000000000001&fid=100000000000001',
    quality: 480,
    first_segment: 'https://cdn.example.com/segment1.ts',
    segments: ['https://cdn.example.com/segment1.ts', 'https://cdn.example.com/segment2.ts'],
    window_seconds: 30,
    ended: true,
  });
  return client;
}

test('fetchAll: success schema with the dlink gate', async () => {
  const info = parseInitialState(STATE_HTML);
  const res = await stubbedClient(info).fetchAll('https://terasharefile.com/s/1DEMOtoken0001');

  assert.equal(res.status, 200);
  assert.equal(res.success, true);
  assert.equal(res.share.author.username, 'US***R');
  assert.equal(res.share.author.uk, '0000000000001');
  assert.equal(res.file.name, 'demo-video.mp4');
  assert.equal(res.file.size, 732854110);
  assert.equal(res.file.size_human, '698.9 MB');
  assert.equal(res.file.duration_hms, '58:03');
  assert.equal(res.file.width, 1280);
  assert.match(res.play_url, /share\/streaming\?/);
  assert.equal(res.stream.quality_served, 480);
  assert.equal(res.stream.segment_count, 2);
  assert.equal(res.stream.anonymous_preview, true);
  assert.equal(res.download_url, null);
  assert.equal(res.download_error.errno, 400310);
  assert.equal(res.verify_required, true);
  assert.equal(res.captcha.image_url, 'https://example.com/captcha.jpg');
  assert.equal(res.share.total_size_human, '698.9 MB');
  assert.doesNotThrow(() => JSON.stringify(res));
});

test('fetchAll: direct link present when the session is allowed one', async () => {
  const info = parseInitialState(STATE_HTML);
  const client = stubbedClient(info);
  client.dlink = async () => ({
    url: 'https://direct.example.com/dl?fid=1',
    error: null,
    host: 'https://www.terabox.com',
    attempts: [{ host: 'https://www.terabox.com', errno: 0 }],
  });
  const res = await client.fetchAll('https://terasharefile.com/s/1DEMOtoken0001');
  assert.equal(res.download_url, 'https://direct.example.com/dl?fid=1');
  assert.equal(res.download_error, null);
  assert.equal(res.verify_required, false);
  assert.equal(res.captcha, null);
});

test('fetchAll: folder share lists every entry', async () => {
  const info = {
    errno: 0, shareid: 1000000002, uk: '0000000000002', username: 'pa***er', surl: 'DEMOtoken0009',
    ctime: 1700000000, filesTotal: 3, filePathList: ['/pack'], sign: 's', timestamp: 1700000000,
  };
  const client = new TeraboxClient({ delay: 0 });
  client.loadShare = async () => {
    client.surl = 'DEMOtoken0009';
    client.shareInfo = info;
    client.jsToken = HEX;
    return info;
  };
  client.listDir = async (dir) => {
    if (dir === '/') return [{ server_filename: 'pack', path: '/pack', isdir: '1' }];
    assert.equal(dir, '/pack/');
    return [
      { server_filename: 'a.mp4', isdir: '0', size: '100', fs_id: '1', category: '1' },
      { server_filename: 'b.mp4', isdir: '0', size: '200', fs_id: '2', category: '1' },
      { server_filename: 'c.mp4', isdir: '0', size: '300', fs_id: '3', category: '1' },
    ];
  };
  client.dlink = async () => ({ url: null, error: { errno: 400310, errmsg: 'need verify_v2' }, attempts: [] });
  client.captcha = async () => null;
  client.mediameta = async () => ({ duration: 10 });
  client.resolveStream = async () => ({
    url: 'https://www.terabox.com/share/streaming?a=1', quality: 480,
    first_segment: 'https://cdn.example.com/1.ts', segments: ['https://cdn.example.com/1.ts'],
    window_seconds: 10, ended: true,
  });

  const res = await client.fetchAll('https://terabox.com/s/1DEMOtoken0009');
  assert.equal(res.status, 200);
  assert.equal(res.files.length, 3);
  assert.equal(res.share.files_total, 3);
  assert.equal(res.share.total_size, 600);
  assert.equal(res.share.total_size_human, '600 B');
  assert.equal(res.file.name, 'a.mp4');
  assert.equal(res.files[2].name, 'c.mp4');
});

test('fetchAll: a share whose only entry is a folder walks into it', async () => {
  // Real-world case: filesTotal=1, fileInfo is a directory, the actual file
  // lives inside it. Without the walk the share resolves to zero files.
  const info = {
    errno: 0, shareid: 1000000003, uk: '0000000000003', username: 'sh***er',
    surl: 'DEMOfolder01', ctime: 1700000000, filesTotal: 1,
    filePathList: ['/POST NO 1'], sign: 's', timestamp: 1700000000,
    fileInfo: { server_filename: 'POST NO 1', path: '/POST NO 1', isdir: '1', size: '0' },
  };
  const client = new TeraboxClient({ delay: 0 });
  client.loadShare = async () => {
    client.surl = 'DEMOfolder01';
    client.shareInfo = info;
    client.jsToken = HEX;
    return info;
  };
  const listed = [];
  client.listDir = async (dir) => {
    listed.push(dir);
    if (dir === '/') {
      return [{ server_filename: 'POST NO 1', path: '/POST NO 1', isdir: '1', size: '0' }];
    }
    if (dir === '/POST NO 1/') {
      return [{ server_filename: 'clip.mp4', path: '/POST NO 1/clip.mp4', isdir: '0',
        size: '4534930', fs_id: '9', category: '1' }];
    }
    return [];
  };
  client.dlink = async () => ({ url: null, error: { errno: 400310, errmsg: 'need verify_v2' }, attempts: [] });
  client.captcha = async () => null;
  client.mediameta = async () => ({ duration: 60 });
  client.resolveStream = async () => ({
    url: 'https://www.terabox.com/share/streaming?a=1', quality: 480,
    first_segment: 'https://cdn.example.com/1.ts', segments: ['https://cdn.example.com/1.ts'],
    window_seconds: 20, ended: true,
  });

  const res = await client.fetchAll('https://terasharefile.com/s/DEMOfolder01');
  assert.equal(res.status, 200);
  assert.equal(res.files.length, 1);
  assert.equal(res.file.name, 'clip.mp4');
  assert.equal(res.share.total_size, 4534930);
  assert.deepEqual(listed, ['/', '/POST NO 1/']);
});

test('fetchAll: recursive walks nested folders, non-recursive stops at the share root', async () => {
  const info = {
    errno: 0, shareid: 1000000004, uk: '0000000000004', username: 'pa***er',
    surl: 'DEMOfolder02', ctime: 1700000000, filesTotal: 2,
    filePathList: ['/root'], sign: 's', timestamp: 1700000000,
  };
  function client() {
    const c = new TeraboxClient({ delay: 0 });
    c.loadShare = async () => {
      c.surl = 'DEMOfolder02';
      c.shareInfo = info;
      c.jsToken = HEX;
      return info;
    };
    c.listDir = async (dir) => ({
      '/': [{ server_filename: 'root', path: '/root', isdir: '1' }],
      '/root/': [
        { server_filename: 'a.mp4', path: '/root/a.mp4', isdir: '0', size: '10', fs_id: '1', category: '1' },
        { server_filename: 'deep', path: '/root/deep', isdir: '1' },
      ],
      '/root/deep/': [
        { server_filename: 'b.mp4', path: '/root/deep/b.mp4', isdir: '0', size: '20', fs_id: '2', category: '1' },
      ],
    }[dir] || []);
    c.dlink = async () => ({ url: null, error: null, attempts: [] });
    c.captcha = async () => null;
    c.mediameta = async () => ({});
    c.resolveStream = async () => ({ url: null, quality: null, segments: [], ended: false });
    return c;
  }

  const flat = await client().fetchAll('https://terabox.com/s/DEMOfolder02', { recursive: false });
  assert.equal(flat.files.length, 1);
  assert.equal(flat.file.name, 'a.mp4');

  const deep = await client().fetchAll('https://terabox.com/s/DEMOfolder02', { recursive: true });
  assert.equal(deep.files.length, 2);
  assert.deepEqual(deep.files.map((f) => f.name), ['a.mp4', 'b.mp4']);
});

test('listDir: raw surl first, prefixed form only as a fallback', async () => {
  const client = new TeraboxClient({ delay: 0 });
  client.surl = '3UgDEMOtoken01';
  client.referer = 'https://www.terabox.com/sharing/link?surl=3UgDEMOtoken01';

  const seen = [];
  client.request = async (method, url, { params }) => {
    seen.push(params.shorturl);
    const ok = params.shorturl === '3UgDEMOtoken01';
    return {
      json: async () => (ok
        ? { errno: 0, list: [{ server_filename: 'a.mp4', isdir: '0', size: '1', fs_id: '1' }] }
        : { errno: 105, errmsg: 'share not found' }),
    };
  };

  const batch = await client.listDir('/');
  assert.equal(batch.length, 1);
  assert.deepEqual(seen, ['3UgDEMOtoken01']);
  assert.equal(client.listShorturl, '3UgDEMOtoken01');
});

test('listDir: falls back to the 1-prefixed shorturl', async () => {
  const client = new TeraboxClient({ delay: 0 });
  client.surl = 'DEMOtoken0001';
  client.referer = 'https://www.terabox.com/sharing/link?surl=DEMOtoken0001';

  const seen = [];
  client.request = async (method, url, { params }) => {
    seen.push(params.shorturl);
    const ok = params.shorturl === '1DEMOtoken0001';
    return {
      json: async () => (ok
        ? { errno: 0, list: [{ server_filename: 'a.mp4', isdir: '0', size: '1', fs_id: '1' }] }
        : { errno: 105, errmsg: 'share not found' }),
    };
  };

  const batch = await client.listDir('/');
  assert.equal(batch.length, 1);
  assert.deepEqual(seen, ['DEMOtoken0001', '1DEMOtoken0001']);
});

test('fetchAll: deleted share maps to 404 / errno 460030', async () => {
  const client = new TeraboxClient({ delay: 0 });
  client.loadShare = async () => {
    throw new TeraboxError(460030, 'dragdrop');
  };
  const res = await client.fetchAll('https://terabox.com/s/1DEMOtoken0000');
  assert.equal(res.status, 404);
  assert.equal(res.success, false);
  assert.equal(res.error.errno, 460030);
});

test('fetchAll: a throttled page is 502, not a fake 404', async () => {
  const client = new TeraboxClient({ delay: 0 });
  client.loadShare = async () => {
    throw new TeraboxError(-2, 'the share page came back without share data');
  };
  const res = await client.fetchAll('https://terabox.com/s/1DEMOtoken0001');
  assert.equal(res.status, 502);
  assert.equal(res.success, false);
  assert.equal(res.error.errno, -2);
  assert.match(res.error.reason, /rate limited|no share page/i);
});

test('fetchAll: bad quality never reaches the network', async () => {
  const res = await route({
    method: 'POST',
    path: '/api/resolve',
    body: JSON.stringify({ url: 'https://terabox.com/s/1DEMOtoken0001', quality: 999 }),
    origin: 'http://localhost:3000',
  });
  assert.equal(res.status, 400);
  assert.equal(JSON.parse(res.body).success, false);
});

// ---------------------------------------------------------------------------
// tokens + router
// ---------------------------------------------------------------------------

test('/api/fetch rejects non-TeraBox hosts and raw IPs before any fetch', async () => {
  for (const url of ['http://d.terabox.com/file?fid=1', 'https://evil.example/file.zip', 'https://1.2.3.4/x.mp4']) {
    const res = await route({
      method: 'POST', path: '/api/fetch', origin: 'http://localhost:3000',
      body: JSON.stringify({ url }),
    });
    assert.equal(res.status, 400, url);
    assert.equal(JSON.parse(res.body).success, false);
  }
  const wrong = await route({ method: 'GET', path: '/api/fetch', query: {}, origin: 'http://localhost:3000' });
  assert.equal(wrong.status, 405);
});

test('/api/fetch wraps an allowed TeraBox link in a signed proxy token', async () => {
  const res = await route({
    method: 'POST', path: '/api/fetch', origin: 'https://teracore.example',
    body: JSON.stringify({ url: 'https://d.terabox.com/file/aQmPzY1?fid=123', filename: 'movie.mkv' }),
  });
  assert.equal(res.status, 200);
  const data = JSON.parse(res.body);
  assert.equal(data.success, true);
  assert.match(data.download, /^https:\/\/teracore\.example\/api\/download\?t=/);
  const token = decodeURIComponent(data.download.split('t=')[1]);
  const back = decodeToken(token);
  assert.equal(back.dl, 'https://d.terabox.com/file/aQmPzY1?fid=123');
  assert.equal(back.n, 'movie.mkv');
  assert.equal(back.s, undefined);
});

test('/api/download refuses a signed token whose dl host is not TeraBox', async () => {
  const token = encodeToken({ dl: 'https://evil.example/x.mp4', n: 'x.mp4' });
  const res = await route({
    method: 'GET', path: '/api/download', query: { t: token },
    headers: {}, origin: 'http://localhost:3000',
  });
  assert.equal(res.status, 400);
  assert.match(JSON.parse(res.body).error.message, /not a TeraBox/);
});

test('stream tokens round-trip', () => {
  const token = encodeToken({ s: 'DEMOtoken0001', f: '100000000000001', q: 480, n: 'a.mp4' });
  const back = decodeToken(token);
  assert.equal(back.s, 'DEMOtoken0001');
  assert.equal(back.f, '100000000000001');
  assert.equal(back.q, 480);
});

test('bad stream tokens are rejected with 400', () => {
  assert.throws(() => decodeToken('not-a-token'), (err) => err instanceof TeraboxError && err.status === 400);
});

test('GET /api returns the endpoint index', async () => {
  const res = await route({ method: 'GET', path: '/api', query: {}, origin: 'http://localhost:3000' });
  assert.equal(res.status, 200);
  const data = JSON.parse(res.body);
  assert.equal(data.name, 'TeraCore API');
  assert.ok(data.endpoints.some((e) => e.path === '/api/resolve'));
  assert.ok(data.quality.includes(480));
  assert.equal(data.disclaimer, undefined);
  assert.ok(data.endpoints.some((e) => e.path.startsWith('/api/thumbnail')));
});

test('setSession accepts a bare value, ndus=value, and a full cookie header', () => {
  const a = new TeraboxClient({ delay: 0 });
  assert.equal(a.setSession('abc123'), 'abc123');
  assert.equal(a.jar.get('ndus'), 'abc123');

  const b = new TeraboxClient({ delay: 0 });
  assert.equal(b.setSession('ndus=def456'), 'def456');
  assert.equal(b.jar.get('ndus'), 'def456');

  const c = new TeraboxClient({ delay: 0 });
  assert.equal(c.setSession('Cookie: lang=en; ndus=ghi789; csrfToken=t0k3n'), 'ghi789');
  assert.equal(c.jar.get('ndus'), 'ghi789');
  assert.equal(c.jar.get('csrfToken'), 't0k3n');
  assert.equal(c.jar.get('lang'), 'en');
});

test('NDUS env is read per call, never cached', () => {
  const saved = process.env.NDUS;
  delete process.env.NDUS;
  assert.equal(envNdu(), null);
  assert.equal(sessionConfigured(), false);

  process.env.NDUS = 'ndus=envvalue123';
  assert.equal(envNdu(), 'envvalue123');
  assert.equal(sessionConfigured(), true);

  process.env.NDUS = 'Cookie: lang=en; ndus=other999';
  assert.equal(envNdu(), 'other999');

  if (saved === undefined) delete process.env.NDUS; else process.env.NDUS = saved;
});

test('session verdict needs evidence: captcha and preview fail, dlink passes', () => {
  const saved = process.env.NDUS;
  process.env.NDUS = 'ndus=evidencevalue123';

  // A captcha gate on a signed-in attempt: the cookie is rejected.
  noteSessionVerdict({
    stream: { segment_count: 2, anonymous_preview: true, window_seconds: 19 },
    download_error: { errno: 400310, errmsg: 'need verify_v2' },
    verify_required: true,
  });
  let info = sessionInfo();
  assert.equal(info.configured, true);
  assert.equal(info.verified, false);
  assert.equal(info.detail, 'need verify_v2');
  assert.match(info.note, /rejected/);
  assert.doesNotMatch(JSON.stringify(info), /evidencevalue123/);

  // A playlist shorter than the file is a preview even without a captcha.
  noteSessionVerdict({
    file: { duration: 3483 },
    stream: { segment_count: 3, anonymous_preview: true, window_seconds: 30 },
  });
  info = sessionInfo();
  assert.equal(info.verified, false);
  assert.match(info.detail, /preview-only playlist/);

  // A short clip served whole is inconclusive: it must not flip the verdict.
  noteSessionVerdict({ file: { duration: 19 }, stream: { segment_count: 2, anonymous_preview: false, window_seconds: 19 } });
  assert.equal(sessionInfo().verified, false);

  // A real dlink is proof.
  noteSessionVerdict({
    file: { duration: 3483 },
    stream: { segment_count: 40, anonymous_preview: false },
    download_url: 'https://d.terabox.com/file?fid=1',
  });
  info = sessionInfo();
  assert.equal(info.verified, true);
  assert.match(info.note, /verified/);
  assert.equal(info.detail, 'direct dlink');

  if (saved === undefined) delete process.env.NDUS; else process.env.NDUS = saved;
});

test('GET /api/health reports the server session without leaking it', async () => {
  const saved = process.env.NDUS;
  delete process.env.NDUS;
  let res = await route({ method: 'GET', path: '/api/health', query: {}, origin: 'http://localhost:3000' });
  let data = JSON.parse(res.body);
  assert.equal(data.session.configured, false);

  process.env.NDUS = 'ndus=supersecretvalue';
  res = await route({ method: 'GET', path: '/api/health', query: {}, origin: 'http://localhost:3000' });
  data = JSON.parse(res.body);
  assert.equal(data.session.configured, true);
  assert.equal(data.session.source, 'NDUS env');
  assert.doesNotMatch(res.body, /supersecretvalue/);

  if (saved === undefined) delete process.env.NDUS; else process.env.NDUS = saved;
});

test('GET /api/health is cheap and green', async () => {
  const res = await route({ method: 'GET', path: '/api/health', query: {}, origin: 'http://localhost:3000' });
  assert.equal(res.status, 200);
  assert.equal(JSON.parse(res.body).ok, true);
});

test('unknown endpoint answers 404 JSON', async () => {
  const res = await route({ method: 'GET', path: '/api/nope', query: {}, origin: 'http://localhost:3000' });
  assert.equal(res.status, 404);
  assert.equal(JSON.parse(res.body).success, false);
});

test('OPTIONS is answered for CORS preflight (same-origin only by default)', async () => {
  const same = await route({
    method: 'OPTIONS', path: '/api/resolve', query: {},
    headers: { origin: 'http://x' }, origin: 'http://x',
  });
  assert.equal(same.status, 204);
  assert.equal(same.headers['access-control-allow-origin'], 'http://x');

  const cross = await route({
    method: 'OPTIONS', path: '/api/resolve', query: {},
    headers: { origin: 'https://evil.example' }, origin: 'http://x',
  });
  assert.equal(cross.status, 204);
  assert.equal(cross.headers['access-control-allow-origin'], undefined);
});

test('quality map exposes what anonymous sessions can get', () => {
  assert.equal(QUALITY_TYPES[480], 'M3U8_FLV_264_480');
  assert.equal(QUALITY_TYPES[2160], 'M3U8_AUTO_4K');
});
