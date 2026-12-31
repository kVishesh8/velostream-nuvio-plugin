# VeloStream — Custom Nuvio Local Plugin

**Version:** `1.0.0` · **Runtime:** Universal ES5 + Promise chains (zero server, runs on-device using your residential IP)

Built on top of the MIT-licensed [`moviebox-nuvio-plugin`](https://github.com/Boss17536/moviebox-nuvio-plugin) architecture, customized for **VeloStream**:

## Features & Rules

- **Hindi-First Priority (down to `720p`):**
  - `Dual-Audio (Hindi+English)` and `Hindi` streams at `720p` or higher always rank above non-Hindi streams.
  - Below `720p` (i.e., `480p`), resolution takes priority again so `1080p`/`720p` English beats `480p` Hindi.
- **Audio Allowlist & Clubbing:**
  - Always kept: `Hindi`, `Dual-Audio (Hindi+English)`, `English`, `Original`, `Unknown`, `Korean`, `Japanese`, `Chinese`.
  - Other explicitly tagged dubs (Tamil, Telugu, Malayalam, French, German, Spanish, Italian, Portuguese, Russian, etc.) are **dropped unless clubbed with Hindi or English**.
- **Quality & Dynamic Range Ranking:**
  - `360p` (and lower) and `CAM` / `HDCAM` / `CAMRip` / `HDTS` / `Telesync` / `Telecine` / `Workprint` / `DVDScr` rips are dropped automatically.
  - Resolution order: `4K (2160p)` → `1440p` → `1080p` → `720p` → `480p`.
  - Source bonus (same resolution): `Remux` → `BluRay` → `WEB-DL` → `WEBRip` → `Standard` → `HDTV`.
  - Dynamic range bonus (high priority for HDR/DV displays): `DV HDR10+` / `DV HDR` → `DV` → `HDR10+` → `HDR10` / `HDR` / `HLG` → `10-bit` → `SDR`.
  - Detects HLS master `VIDEO-RANGE` (`PQ`/`HLG`) and `CODECS` (`dvh1`/`dvhe`) tags automatically.
- **Speed & Compatibility:**
  - 2-hop VidRock (`Astra` + `Lyra`) resolution with precomputed AES-256-CTR tables.
  - Compatible with `NuvioMobile` QuickJS, `NuvioTV` timerless QuickJS, `NuvioTVSmart` (LG webOS 5+/6+, Samsung Tizen 5.5+), and `NuvioDesktop`.
  - UTF-16 ASCII rank prefix (`"1. ⚡ VeloStream • ..."`, `"2. VeloStream • ..."`) keeps `#1` pinned at the top.

## Install in Nuvio

Host this folder in a public GitHub repository (or serve it on your LAN) and paste the raw `manifest.json` link into **Nuvio → Settings → Plugins → Add**:

```text
https://raw.githubusercontent.com/<YOUR-USERNAME>/<YOUR-REPO>/main/manifest.json
```

*(Nuvio also accepts the repository base URL if your version asks for the root.)*

## Run Tests

```bash
# Offline unit tests + ES5 purity check
node test.js --offline

# Full suite (offline + live VidRock check + MPEG-TS 0x47 sync check)
node test.js
```

## Note on Source Availability

Like the original plugin, VeloStream v1.0.0 uses **VidRock (`Astra` + `Lyra`)** as its active zero-server provider. Most VidRock HLS feeds do not currently carry Remux/BluRay/DV tags, so the Remux/BluRay/DV/HDR scorer is ready both for any future HLS/MP4 providers we add and for **Phase 2** (the self-hosted Rust addon with 4KHDHub / anime / caching on your Oracle VPS).

## Disclaimer

For educational and personal use only. Users are responsible for how they configure and use third-party sources in their jurisdiction.
