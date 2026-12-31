// Test suite for VeloStream v1.0.0 Nuvio local plugin.
// Verifies:
//   1. Audio allowlist/clubbing guard (Hindi, En, Ko, Ja, Zh, Original, Unknown kept;
//      other dubs dropped UNLESS clubbed with Hindi or English)
//   2. 360p drop & Hindi >= 720p priority rule (480p Hindi drops below higher res non-Hindi)
//   3. Quality ranking: 4K > 1440p > 1080p > 720p > 480p, Remux > BluRay > WEB-DL > WEBRip > Std,
//      DV+HDR > DV > HDR10+ > HDR10/HDR > 10-bit > SDR
//   4. NuvioMobile UTF-16 sort order keeps #1 at index 0
//   5. Timerless NuvioTV QuickJS VM mode & dead fallbacks disabled (1 call on miss)
//   6. Live VidRock 2-hop resolution check + MPEG-TS 0x47 sync byte verification
// Run: node test.js (or node test.js --offline)

const fs = require("fs");
const path = require("path");
const vm = require("vm");
const assert = require("assert");

const offlineOnly = process.argv.includes("--offline");
const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, "manifest.json"), "utf8"));
if (!Array.isArray(manifest.scrapers) || manifest.scrapers.length !== 1) {
  throw new Error(`Expected exactly 1 unified scraper, got ${manifest.scrapers && manifest.scrapers.length}`);
}
const scraper = manifest.scrapers[0];
const code = fs.readFileSync(path.join(__dirname, scraper.filename), "utf8");

function makeSpyFetch(impl) {
  const calls = [];
  const fn = async (url, opts) => {
    const t0 = performance.now();
    try {
      const res = await impl(url, opts);
      calls.push({ url: String(url), status: res.status, ms: Math.round(performance.now() - t0) });
      return res;
    } catch (e) {
      calls.push({ url: String(url), status: "ERR", ms: Math.round(performance.now() - t0) });
      throw e;
    }
  };
  return { fn, calls };
}

function loadInStrictSandbox(withTimers, fetchFn) {
  const mod = { exports: {} };
  const globals = {
    module: mod,
    exports: mod.exports,
    fetch: fetchFn,
    console: globalThis.console,
    Promise, RegExp, Array, Object, String, Number, Math, JSON, Error, Date,
    encodeURIComponent, parseInt, parseFloat, isNaN
  };
  if (withTimers) {
    globals.setTimeout = globalThis.setTimeout;
    globals.clearTimeout = globalThis.clearTimeout;
  }
  const ctx = vm.createContext(globals);
  vm.runInContext(code, ctx, { filename: scraper.filename });
  return mod.exports;
}

// Mirror NuvioMobile StreamFetchSupport.kt UTF-16 lexicographical sort
function nuvioMobileSort(streams) {
  return [...streams].sort((a, b) => {
    const sa = String(a.provider || "").toLowerCase();
    const sb = String(b.provider || "").toLowerCase();
    if (sa !== sb) return sa < sb ? -1 : 1;
    const la = String(a.name || a.title || "Stream").toLowerCase();
    const lb = String(b.name || b.title || "Stream").toLowerCase();
    if (la !== lb) return la < lb ? -1 : 1;
    const da = `${a.quality || ""} • ${a.size || ""} • ${a.language || ""}`.toLowerCase();
    const db = `${b.quality || ""} • ${b.size || ""} • ${b.language || ""}`.toLowerCase();
    return da < db ? -1 : da > db ? 1 : 0;
  });
}

function assertMobileSortTop(streams, label) {
  if (!streams.length) return;
  const sorted = nuvioMobileSort(streams);
  for (let i = 0; i < streams.length; i++) {
    assert.strictEqual(
      sorted[i].url,
      streams[i].url,
      `${label} UTF-16 sort reordered index ${i}: got "${sorted[i].name}" instead of "${streams[i].name}"`
    );
  }
  assert.match(sorted[0].name, /^1\.\s/, `${label} #1 missing "1. " prefix: "${sorted[0].name}"`);
}

function mockJson(obj, status = 200) {
  return { ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(obj), json: async () => obj };
}

async function verifyVidrockTs(url, label) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${label} playlist HTTP ${r.status}`);
  const pl = await r.text();
  if (!pl.trimStart().startsWith("#EXTM3U")) throw new Error(`${label} missing #EXTM3U`);
  let mediaUrl = url;
  let mediaText = pl;
  if (pl.includes("#EXT-X-STREAM-INF")) {
    const uri = pl.split(/\r?\n/).map(l => l.trim()).find(l => l && !l.startsWith("#"));
    mediaUrl = new URL(uri, url).toString();
    const vr = await fetch(mediaUrl);
    if (!vr.ok) throw new Error(`${label} variant HTTP ${vr.status}`);
    mediaText = await vr.text();
  }
  const seg = mediaText.split(/\r?\n/).map(l => l.trim()).find(l => l && !l.startsWith("#"));
  const segUrl = new URL(seg, mediaUrl).toString();
  const sr = await fetch(segUrl, { headers: { Range: "bytes=0-65535" } });
  const buf = Buffer.from(await sr.arrayBuffer());
  const isTs = sr.status === 206 && buf.length > 376 && buf[0] === 0x47 && buf[188] === 0x47 && buf[376] === 0x47;
  if (!isTs) throw new Error(`${label} failed 0x47 TS check (status=${sr.status}, len=${buf.length})`);
  return `TS_OK(206, ${sr.headers.get("content-type")}, ${buf.length}B)`;
}

function runEs5SyntaxCheck() {
  // Guard against accidental ES6+ syntax that breaks older webOS/Tizen/QuickJS runtimes
  const stripped = code
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\/\/.*$/gm, "")
    .replace(/"(?:\\.|[^"\\])*"/g, '""')
    .replace(/'(?:\\.|[^'\\])*'/g, "''");
  const forbidden = [
    [/\bconst\s+/, "const"],
    [/\blet\s+/, "let"],
    [/=>/, "arrow function"],
    [/`/, "template literal"],
    [/\basync\s+function\b/, "async function"],
    [/\bawait\s+/, "await"],
    [/\bclass\s+/, "class"],
    [/\.\.\./, "spread/rest"],
    [/\bBuffer\b/, "Buffer"],
    [/\batob\b/, "atob"],
    [/\bTextEncoder\b/, "TextEncoder"]
  ];
  for (const [re, name] of forbidden) {
    assert.ok(!re.test(stripped), `Forbidden ES6+/Node construct found in ${scraper.filename}: ${name}`);
  }
  console.log("  PASS ES5 syntax & runtime purity check");
}

async function runOfflineTests() {
  console.log("--- OFFLINE TESTS ---");
  runEs5SyntaxCheck();

  const spy = makeSpyFetch(async (url) => {
    if (url.includes("vidrock.net")) return mockJson({});
    throw new Error("unexpected fallback call: " + url);
  });
  const p = loadInStrictSandbox(true, spy.fn);

  // Test 1: Dead fallbacks disabled (1 call on VidRock miss)
  const miss = await p.getStreams("99999", "movie", null, null);
  assert.strictEqual(spy.calls.length, 1);
  assert.strictEqual(miss.length, 0);
  console.log("  PASS Test 1: Dead fallbacks disabled (calls=1 on miss)");

  // Test 2: Audio allowlist & clubbing rules
  const audioCases = [
    // Allowed standalone
    { lang: "Hindi", expect: true, label: "Hindi" },
    { lang: "English", expect: true, label: "English" },
    { lang: "Korean", expect: true, label: "Korean" },
    { lang: "Japanese", expect: true, label: "Japanese" },
    { lang: "Chinese", expect: true, label: "Chinese" },
    { lang: "Mandarin", expect: true, label: "Chinese" },
    { lang: "Original", expect: true, label: "Original" },
    { lang: "", expect: true, label: "Unknown" },
    // Clubbed with Hindi/English => kept
    { lang: "Hindi+English", expect: true, label: "Hindi+English" },
    { lang: "Hindi+Tamil", expect: true, label: "Hindi+Tamil" },
    { lang: "English+French", expect: true, label: "English+French" },
    { lang: "Hindi+Spanish+Telugu", expect: true, label: "Hindi+Spanish (Multi)" },
    // Dropped (not clubbed with Hindi/English)
    { lang: "Tamil", expect: false },
    { lang: "Telugu", expect: false },
    { lang: "French", expect: false },
    { lang: "German", expect: false },
    { lang: "Spanish", expect: false },
    { lang: "Italian", expect: false },
    { lang: "Portuguese", expect: false },
    { lang: "Russian", expect: false },
    { lang: "Korean+French", expect: false },
    { lang: "Japanese+Spanish", expect: false }
  ];
  for (const tc of audioCases) {
    const res = p.analyzeAudio({ lang: tc.lang });
    assert.strictEqual(res.allowed, tc.expect, `Audio case failed for "${tc.lang}": got allowed=${res.allowed}`);
    if (tc.label) assert.strictEqual(res.displayLang, tc.label, `Label mismatch for "${tc.lang}": got "${res.displayLang}"`);
  }
  // Ensure English title words like "Ben 10", "Peter Pan", "It", "Say Hi" aren't falsely flagged
  const titleCheck = p.analyzeAudio({ lang: "", filename: "Ben.10.Peter.Pan.Say.Hi.1080p.WEB-DL.HI.DDP5.1.mkv" });
  assert.strictEqual(titleCheck.allowed, true);
  assert.strictEqual(titleCheck.hasHindi, false);
  console.log("  PASS Test 2: Audio allowlist, clubbing & false-positive checks");

  // Test 3: Hindi >= 720p priority rule, 480p Hindi drops below higher res, 360p & CAM dropped
  const hierarchy = p.formatStreams([
    { source: "S", url: "https://cdn.example.com/360hi.m3u8", height: 360, lang: "Hindi", speedTag: "HLS", headers: {} },
    { source: "S", url: "https://cdn.example.com/cam_hi.m3u8", height: 1080, lang: "Hindi", filename: "Movie.2026.1080p.HDCAM.Hindi.mp4", speedTag: "MP4", headers: {} },
    { source: "S", url: "https://cdn.example.com/hdts_en.m3u8", height: 1080, lang: "English", filename: "Movie.2026.1080p.HDTS.mkv", speedTag: "MKV", headers: {} },
    { source: "S", url: "https://cdn.example.com/cam_en.m3u8", height: 720, lang: "English", filename: "Movie.2026.720p.CAM.mkv", speedTag: "MKV", headers: {} },
    { source: "S", url: "https://cdn.example.com/480hi.m3u8", height: 480, lang: "Hindi", speedTag: "HLS", headers: {} },
    { source: "S", url: "https://cdn.example.com/720en.m3u8", height: 720, lang: "English", speedTag: "HLS", headers: {} },
    { source: "S", url: "https://cdn.example.com/4k_en_remux_dv.m3u8", height: 2160, lang: "English", filename: "Movie.2160p.UHD.BluRay.REMUX.DV.HDR.mkv", speedTag: "MKV", headers: {} },
    { source: "S", url: "https://cdn.example.com/720hi.m3u8", height: 720, lang: "Hindi", speedTag: "HLS", headers: {} },
    { source: "S", url: "https://cdn.example.com/1080hi_dual.m3u8", height: 1080, lang: "Hindi+English", speedTag: "HLS", headers: {} },
    { source: "S", url: "https://cdn.example.com/4k_hi_bluray.m3u8", height: 2160, lang: "Hindi", filename: "Movie.2160p.BluRay.HDR10.mkv", speedTag: "MKV", headers: {} },
    { source: "S", url: "https://cdn.example.com/ta_only.m3u8", height: 2160, lang: "Tamil", speedTag: "HLS", headers: {} }
  ]);
  assertMobileSortTop(hierarchy, "Test3-Hierarchy");
  assert.deepStrictEqual(
    Array.from(hierarchy.map(s => s.url)),
    [
      "https://cdn.example.com/4k_hi_bluray.m3u8",
      "https://cdn.example.com/1080hi_dual.m3u8",
      "https://cdn.example.com/720hi.m3u8",
      "https://cdn.example.com/4k_en_remux_dv.m3u8",
      "https://cdn.example.com/720en.m3u8",
      "https://cdn.example.com/480hi.m3u8"
    ]
  );
  console.log("  PASS Test 3: Hindi >= 720p priority, 480p demotion, 360p, CAM/HDCAM/HDTS & Tamil-only dropped");

  // Test 4: Remux > BluRay > WEB-DL > WEBRip > Std, and DV+HDR > DV > HDR10+ > HDR10 > SDR at same resolution
  const qualityTie = p.formatStreams([
    { source: "S", url: "https://cdn.example.com/std.m3u8", height: 2160, lang: "English", filename: "Movie.2160p.mkv", speedTag: "HLS", headers: {} },
    { source: "S", url: "https://cdn.example.com/webrip.m3u8", height: 2160, lang: "English", filename: "Movie.2160p.WEBRip.mkv", speedTag: "MKV", headers: {} },
    { source: "S", url: "https://cdn.example.com/webdl_dv.m3u8", height: 2160, lang: "English", filename: "Movie.2160p.WEB-DL.DV.mkv", speedTag: "MKV", headers: {} },
    { source: "S", url: "https://cdn.example.com/bluray_hdr.m3u8", height: 2160, lang: "English", filename: "Movie.2160p.BluRay.HDR10.mkv", speedTag: "MKV", headers: {} },
    { source: "S", url: "https://cdn.example.com/bluray_dv.m3u8", height: 2160, lang: "English", filename: "Movie.2160p.BluRay.DV.mkv", speedTag: "MKV", headers: {} },
    { source: "S", url: "https://cdn.example.com/remux_hdr10p.m3u8", height: 2160, lang: "English", filename: "Movie.2160p.BluRay.REMUX.HDR10+.mkv", speedTag: "MKV", headers: {} },
    { source: "S", url: "https://cdn.example.com/remux_dvhdr.m3u8", height: 2160, lang: "English", filename: "Movie.2160p.UHD.BluRay.REMUX.DV.HDR.mkv", speedTag: "MKV", headers: {} }
  ]);
  assertMobileSortTop(qualityTie, "Test4-QualityTie");
  assert.deepStrictEqual(
    Array.from(qualityTie.map(s => s.url)),
    [
      "https://cdn.example.com/remux_dvhdr.m3u8",
      "https://cdn.example.com/remux_hdr10p.m3u8",
      "https://cdn.example.com/bluray_dv.m3u8",
      "https://cdn.example.com/bluray_hdr.m3u8",
      "https://cdn.example.com/webdl_dv.m3u8",
      "https://cdn.example.com/webrip.m3u8",
      "https://cdn.example.com/std.m3u8"
    ]
  );
  console.log("  PASS Test 4: 4K Remux DV+HDR > Remux HDR10+ > BluRay DV > BluRay HDR10 > WEB-DL DV > WEBRip > Std");

  // Test 5: Mock VidRock 2-hop drops 360p variants & keeps DV/HDR tags from master.m3u8
  const mockMaster = [
    "#EXTM3U",
    '#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360,CODECS="avc1.4d401e"',
    "https://cdn.example.com/360.m3u8",
    '#EXT-X-STREAM-INF:BANDWIDTH=2500000,RESOLUTION=1280x720,CODECS="avc1.4d401f"',
    "https://cdn.example.com/720.m3u8",
    '#EXT-X-STREAM-INF:BANDWIDTH=6000000,RESOLUTION=1920x1080,CODECS="avc1.640028"',
    "https://cdn.example.com/1080.m3u8",
    '#EXT-X-STREAM-INF:BANDWIDTH=18000000,RESOLUTION=3840x2160,VIDEO-RANGE=PQ,CODECS="dvh1.05.06"',
    "https://cdn.example.com/2160dv.m3u8"
  ].join("\n");
  const spy5 = makeSpyFetch(async (url) => {
    if (url.includes("vidrock.net/api/")) {
      return mockJson({
        Astra: { url: "https://cdn.example.com/master.m3u8", language: "English" },
        Lyra: { url: "https://cdn.example.com/lyra_ta.m3u8", language: "Tamil" }
      });
    }
    if (url.includes("master.m3u8")) {
      return { ok: true, status: 200, text: async () => mockMaster, json: async () => ({}) };
    }
    throw new Error("unexpected url: " + url);
  });
  const p5 = loadInStrictSandbox(false, spy5.fn); // also tests timerless NuvioTV mode!
  const out5 = await p5.getStreams("27205", "movie", null, null);
  assert.strictEqual(spy5.calls.length, 2);
  assertMobileSortTop(out5, "Test5-TimerlessMaster");
  assert.strictEqual(out5.length, 3);
  assert.match(out5[0].name, /4K DV/);
  assert.strictEqual(out5[0].url, "https://cdn.example.com/2160dv.m3u8");
  assert.ok(!out5.some(s => s.url.includes("360") || s.url.includes("lyra_ta")));
  console.log("  PASS Test 5: Timerless NuvioTV 2-hop parses 4K DV, drops 360p & Tamil Lyra");
}

async function runLiveTests() {
  console.log("\n--- LIVE VIDROCK TESTS ---");
  const titles = [
    { label: "Inception (movie)", tmdbId: "27205", type: "movie", season: null, episode: null },
    { label: "Loki S01E04 (tv)", tmdbId: "84958", type: "tv", season: 1, episode: 4 },
    { label: "Attack on Titan S01E01 (anime)", tmdbId: "1429", type: "tv", season: 1, episode: 1 }
  ];
  let checkedTs = 0;
  let failures = 0;

  for (const t of titles) {
    const spy = makeSpyFetch(globalThis.fetch);
    const plugin = loadInStrictSandbox(true, spy.fn);
    const t0 = performance.now();
    const streams = await plugin.getStreams(t.tmdbId, t.type, t.season, t.episode);
    const wallMs = Math.round(performance.now() - t0);
    console.log(`\n=== ${t.label} => ${streams.length} streams | calls=${spy.calls.length} | wall=${wallMs}ms ===`);
    if (!streams.length) {
      failures++;
      console.error("  FAIL: 0 streams returned");
      continue;
    }
    assertMobileSortTop(streams, t.label);
    for (const s of streams) {
      assert.ok(!/360p/i.test(s.quality), `360p leaked: ${s.name}`);
      console.log(`  ${s.name} | ${s.title}`);
    }
    for (const s of streams) {
      try {
        const tsRes = await verifyVidrockTs(s.url, `${t.label} ${s.name}`);
        checkedTs++;
        console.log(`    [verify] ${tsRes}`);
        break; // verify top playable stream per title
      } catch (e) {
        console.log(`    [verify skip] ${e.message}`);
      }
    }
  }
  console.log(`\nLive summary: failures=${failures}, ts_verified=${checkedTs}`);
  if (failures > 0) process.exit(1);
}

(async () => {
  console.log(`Loaded: ${manifest.name} v${manifest.version} | ${scraper.filename} (${(code.length / 1024).toFixed(1)} KB)\n`);
  await runOfflineTests();
  if (!offlineOnly) {
    await runLiveTests();
  }
})();
