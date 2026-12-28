//! Staged update: diff manifest, build a complete app.new/ (hard links for unchanged files, hash-verified downloads for the rest), swap it in, keep app.old for rollback.
use crate::holders;
use crate::log;
use crate::manifest::{self, FileEntry, Manifest, Plan, Platform};
use crate::run;
use crate::state::{Snapshot, State};
use crate::ui::Progress;
use sha2::{Digest, Sha256};
use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Mutex;
use std::time::Duration;

pub const DEFAULT_BASE: &str = "https://codecade.co.za/recharge";
const DOWNLOAD_WORKERS: usize = 4;

pub struct Ctx {
    pub root: PathBuf,
    pub base: String,
    pub platform: &'static str,
    pub channel: String,
    pub repair: bool,
    pub progress: Progress,
}

impl Ctx {
    pub fn app(&self) -> PathBuf { self.root.join("app") }
    fn app_new(&self) -> PathBuf { self.root.join("app.new") }
    fn app_old(&self) -> PathBuf { self.root.join("app.old") }
    /// Marker + snapshot of a fully staged, verified app.new/ (absent while still downloading).
    fn staged_marker(&self) -> PathBuf { self.root.join("app.new.json") }
}

pub fn platform_id() -> &'static str {
    if cfg!(windows) { "windows-x64" } else { "linux-x64" }
}

const CONNECT_SECS: u64 = 10;
const MANIFEST_SECS: u64 = 30;
const BACKOFF_SECS: [u64; 2] = [1, 3];

/// Set once a proxy from the environment (ALL_PROXY / HTTPS_PROXY / HTTP_PROXY) has failed and a direct connection worked
/// instead: every agent built afterwards in this run connects directly. Browsers ignore those variables, so a leftover one
/// from an uninstalled VPN or proxy tool breaks only the launcher ("works in the browser, launcher can't reach the server").
static DIRECT: AtomicBool = AtomicBool::new(false);

/// The proxy ureq would pick up from the environment, for the log, with any user:password@ removed.
pub fn env_proxy_label() -> Option<String> {
    for k in ["ALL_PROXY", "all_proxy", "HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy"] {
        if let Ok(v) = std::env::var(k) {
            let v = v.trim();
            if v.is_empty() {
                continue;
            }
            return Some(format!("{k}={}", strip_userinfo(v)));
        }
    }
    None
}

fn strip_userinfo(url: &str) -> String {
    let (scheme, rest) = match url.find("://") {
        Some(i) => (&url[..i + 3], &url[i + 3..]),
        None => ("", url),
    };
    let host_end = rest.find('/').unwrap_or(rest.len());
    match rest[..host_end].rfind('@') {
        Some(at) => format!("{scheme}***@{}", &rest[at + 1..]),
        None => url.to_string(),
    }
}

fn base_config() -> ureq::config::ConfigBuilder<ureq::typestate::AgentScope> {
    let b = ureq::Agent::config_builder();
    if DIRECT.load(Ordering::Relaxed) { b.proxy(None) } else { b }
}

fn agent(secs: u64) -> ureq::Agent {
    base_config()
        .timeout_global(Some(Duration::from_secs(secs)))
        .build()
        .into()
}

/// Agent for small metadata fetches: separate connect timeout, HTTP statuses returned (not turned into errors) so the body can be inspected.
fn meta_agent(secs: u64) -> ureq::Agent {
    base_config()
        .timeout_connect(Some(Duration::from_secs(CONNECT_SECS)))
        .timeout_global(Some(Duration::from_secs(secs)))
        .http_status_as_error(false)
        .build()
        .into()
}

/// What went wrong with a network fetch, coarse enough to pick a message and a retry decision.
#[derive(Debug, Clone, PartialEq)]
pub enum NetFail {
    /// The server answered with this HTTP status (body kept for the "error code: 1033" tunnel text).
    Status(u16, String),
    Timeout,
    /// DNS, refused/reset connection, TLS.
    Connect,
    Other,
}

const MSG_OFFLINE: &str = "The update server is offline right now (not a problem with your connection). Try again later.";
const MSG_TIMEOUT: &str = "The update server didn't answer in time. Check your connection and try again.";
const MSG_CONNECT: &str = "Couldn't reach the update server. Check your connection.";
const MSG_INTERCEPTED: &str = "Something on this PC or network answered instead of the update server (a proxy, VPN or filtering software). Try another network such as a phone hotspot, or allow recharge-launcher.exe through it.";

/// The TLS layer got bytes that are not TLS at all: something other than the server answered on port 443.
fn intercepted(detail: &str) -> bool {
    detail.contains("InvalidContentType") || detail.contains("corrupt message")
}

fn is_server_down(f: &NetFail) -> bool {
    match f {
        NetFail::Status(code, body) => matches!(code, 530 | 502 | 503 | 504) || body.contains("error code: 1033"),
        _ => false,
    }
}

/// Friendly one-line message for the UI; None when the failure has no special wording (callers keep their own text).
pub fn friendly_message(f: &NetFail) -> Option<&'static str> {
    if is_server_down(f) {
        return Some(MSG_OFFLINE);
    }
    match f {
        NetFail::Timeout => Some(MSG_TIMEOUT),
        NetFail::Connect => Some(MSG_CONNECT),
        _ => None,
    }
}

/// Retry timeouts, connection errors and 5xx (incl. Cloudflare 530); never 4xx.
pub fn should_retry(f: &NetFail) -> bool {
    match f {
        NetFail::Timeout | NetFail::Connect => true,
        NetFail::Status(code, _) => *code >= 500 || is_server_down(f),
        NetFail::Other => false,
    }
}

fn classify(e: &ureq::Error) -> NetFail {
    use ureq::Error as E;
    match e {
        E::Timeout(_) => NetFail::Timeout,
        E::StatusCode(c) => NetFail::Status(*c, String::new()),
        E::Io(io) if matches!(io.kind(), std::io::ErrorKind::TimedOut | std::io::ErrorKind::WouldBlock) => NetFail::Timeout,
        E::HostNotFound | E::ConnectionFailed | E::Io(_) => NetFail::Connect,
        _ => NetFail::Other,
    }
}

fn get_once(agent: &ureq::Agent, url: &str) -> Result<String, (NetFail, String)> {
    let mut r = agent.get(url).call().map_err(|e| (classify(&e), format!("GET {url}: {e}")))?;
    let status = r.status().as_u16();
    if status >= 400 {
        let body: String = r.body_mut().read_to_string().unwrap_or_default().chars().take(200).collect();
        return Err((NetFail::Status(status, body.clone()), format!("GET {url}: HTTP {status} {}", body.trim())));
    }
    r.body_mut().with_config().limit(64 << 20).read_to_string().map_err(|e| (classify(&e), format!("GET {url}: {e}")))
}

/// GET with `attempts` tries (backoff 1 s, 3 s) for retryable failures. The error string is the friendly message when there is one; the technical detail goes to the log.
fn get_text_retry(url: &str, secs: u64, attempts: usize) -> Result<String, String> {
    let mut agent = meta_agent(secs);
    let mut n = 0;
    loop {
        match get_once(&agent, url) {
            Ok(t) => return Ok(t),
            Err((fail, detail)) => {
                n += 1;
                log!("fetch attempt {n}/{attempts} failed: {detail}");
                // A proxy from the environment is in the way: try once more without it (not counted as an attempt).
                if matches!(fail, NetFail::Connect | NetFail::Timeout | NetFail::Other) && !DIRECT.load(Ordering::Relaxed) {
                    if let Some(p) = env_proxy_label() {
                        log!("retrying without the environment proxy ({p})");
                        DIRECT.store(true, Ordering::Relaxed);
                        agent = meta_agent(secs);
                        match get_once(&agent, url) {
                            Ok(t) => {
                                log!("direct connection works: ignoring {p} for this run");
                                return Ok(t);
                            }
                            Err((_, d2)) => {
                                log!("direct attempt failed too: {d2}");
                                DIRECT.store(false, Ordering::Relaxed);
                                agent = meta_agent(secs);
                            }
                        }
                    }
                }
                if n < attempts && should_retry(&fail) {
                    std::thread::sleep(Duration::from_secs(BACKOFF_SECS[(n - 1).min(BACKOFF_SECS.len() - 1)]));
                    continue;
                }
                if intercepted(&detail) {
                    return Err(MSG_INTERCEPTED.into());
                }
                return Err(friendly_message(&fail).map(String::from).unwrap_or(detail));
            }
        }
    }
}

fn fetch_channel_manifest(ctx: &Ctx, channel: &str) -> Result<Manifest, String> {
    let url = format!("{}/update/{}/manifest.json", ctx.base, channel);
    let m: Manifest = serde_json::from_str(&get_text_retry(&url, MANIFEST_SECS, 3)?).map_err(|e| format!("bad manifest: {e}"))?;
    if m.format != 1 {
        return Err(format!("unsupported manifest format {}", m.format));
    }
    Ok(m)
}

/// Builds are one global CI counter; beta also takes stable releases, so use whichever channel has the higher build (ties keep the channel's own).
pub fn pick_newest(own: Result<Manifest, String>, other: Result<Manifest, String>) -> Result<(Manifest, bool), String> {
    match (own, other) {
        (Ok(a), Ok(b)) if b.build > a.build => Ok((b, true)),
        (Ok(a), _) => Ok((a, false)),
        (Err(_), Ok(b)) => Ok((b, true)),
        (Err(e), Err(_)) => Err(e),
    }
}

/// Why the manifest could not be fetched this run (the friendly text), for the "not installed yet" dialog.
static LAST_FETCH_ERROR: Mutex<Option<String>> = Mutex::new(None);

pub fn last_fetch_error() -> Option<String> {
    LAST_FETCH_ERROR.lock().ok().and_then(|g| g.clone())
}

pub fn fetch_manifest(ctx: &Ctx) -> Result<Manifest, String> {
    if let Some(p) = env_proxy_label() {
        log!("environment proxy: {p}");
    }
    if ctx.channel != "beta" {
        return fetch_channel_manifest(ctx, &ctx.channel);
    }
    let (beta, stable) = std::thread::scope(|s| {
        let b = s.spawn(|| fetch_channel_manifest(ctx, "beta"));
        let st = s.spawn(|| fetch_channel_manifest(ctx, "stable"));
        (
            b.join().unwrap_or_else(|_| Err("manifest fetch panicked".into())),
            st.join().unwrap_or_else(|_| Err("manifest fetch panicked".into())),
        )
    });
    let (m, from_stable) = pick_newest(beta, stable)?;
    log!("beta channel: using the {} manifest (build {})", if from_stable { "stable" } else { "beta" }, m.build);
    Ok(m)
}

pub fn platform<'a>(ctx: &Ctx, m: &'a Manifest) -> Result<&'a Platform, String> {
    m.platforms.get(ctx.platform).ok_or_else(|| format!("manifest has no platform {}", ctx.platform))
}

/// Diff the manifest against the installed tree.
pub fn make_plan(ctx: &Ctx, st: &State, p: &Platform) -> Plan {
    let empty = Snapshot::default();
    let cur = st.current.as_ref().unwrap_or(&empty);
    manifest::plan(&p.files, &cur.files, &cur.cache, &ctx.app(), ctx.repair)
}

/// Bring the install up to date. Ok even when offline (then it is a no-op).
/// Returns true when the manifest was reachable.
pub fn prepare(ctx: &Ctx, st: &mut State) -> Result<bool, String> {
    finish_staged(ctx, st)?;
    let m = match fetch_manifest(ctx) {
        Ok(m) => m,
        Err(e) => {
            log!("manifest unavailable, launching installed version: {e}");
            if let Ok(mut g) = LAST_FETCH_ERROR.lock() {
                *g = Some(e.clone());
            }
            return Ok(false);
        }
    };
    let plat = platform(ctx, &m)?;
    if st.bad_builds.contains(&m.build) {
        log!("build {} previously failed its health check, skipping", m.build);
        return Ok(true);
    }
    let plan = make_plan(ctx, st, plat);
    if plan.is_noop() {
        // Same files under a new version/build number: just record it.
        if let Some(cur) = st.current.as_mut() {
            if cur.build != m.build || cur.version != m.version {
                cur.build = m.build;
                cur.version = m.version.clone();
                let _ = st.save(&ctx.root);
            }
        }
        return Ok(true);
    }
    if let Some(s) = read_staged(ctx) {
        if s.build == m.build {
            log!("build {} already staged, waiting for the app to close", m.build);
            return Ok(true);
        }
    }
    log!(
        "updating to {} (build {}): {} file(s) to fetch ({} bytes), {} to remove, {} unchanged",
        m.version, m.build, plan.fetch.len(), plan.fetch_bytes(), plan.extra.len(), plan.keep.len()
    );
    ctx.progress.begin(plan.fetch_bytes(), "Updating Recharge...");
    let res = stage(ctx, &m, plat, &plan);
    ctx.progress.finish();
    let snap = res?;
    // Windows cannot replace files of a running exe, so only swap when the app is closed.
    if run::app_running(&ctx.root) {
        log!("app is running; staged build {} will be swapped in on the next start", snap.build);
    } else {
        swap_in(ctx, st, snap)?;
    }
    Ok(true)
}

/// --stage: like `prepare` but never swaps; Some(build) = a complete app.new/ for that build is waiting.
pub fn stage_only(ctx: &Ctx, st: &mut State) -> Result<Option<u64>, String> {
    let m = fetch_manifest(ctx)?;
    let plat = platform(ctx, &m)?;
    if st.bad_builds.contains(&m.build) {
        return Ok(None);
    }
    let plan = make_plan(ctx, st, plat);
    if plan.is_noop() {
        discard_staged(ctx); // e.g. left over from the other channel: must not be swapped in later
        return Ok(None);
    }
    if read_staged(ctx).is_some_and(|s| s.build == m.build) {
        return Ok(Some(m.build));
    }
    log!("staging {} (build {}): {} file(s) to fetch ({} bytes)", m.version, m.build, plan.fetch.len(), plan.fetch_bytes());
    ctx.progress.begin(plan.fetch_bytes(), "Updating Recharge...");
    let res = stage(ctx, &m, plat, &plan);
    ctx.progress.finish();
    Ok(Some(res?.build))
}

/// Build app.new/ completely, then write the staged marker. Failure leaves `app/` untouched.
fn stage(ctx: &Ctx, m: &Manifest, plat: &Platform, plan: &Plan) -> Result<Snapshot, String> {
    let new = ctx.app_new();
    let _ = fs::remove_file(ctx.staged_marker());
    rm_rf(&new);
    fs::create_dir_all(&new).map_err(|e| format!("create app.new: {e}"))?;
    for f in plat.files.iter().map(|f| &f.path) {
        manifest::safe_rel(f).ok_or_else(|| format!("unsafe path in manifest: {f}"))?;
    }
    for f in &plan.keep {
        let rel = manifest::safe_rel(&f.path).unwrap();
        let (from, to) = (ctx.app().join(&rel), new.join(&rel));
        mkparent(&to)?;
        // Hard link keeps mtime (so the stat cache stays valid) and costs no disk; copy as fallback.
        if fs::hard_link(&from, &to).is_err() {
            fs::copy(&from, &to).map_err(|e| format!("copy {}: {e}", f.path))?;
        }
    }
    download_all(ctx, &plan.fetch, &new)?;
    let mut snap = Snapshot { version: m.version.clone(), build: m.build, channel: ctx.channel.clone(), launch: plat.launch.clone(), ..Default::default() };
    for f in &plat.files {
        let local = new.join(manifest::safe_rel(&f.path).unwrap());
        if f.exec {
            set_exec(&local);
        }
        snap.files.insert(f.path.clone(), f.sha256.clone());
        if let Some(st) = manifest::stat_of(&local) {
            snap.cache.insert(f.path.clone(), st);
        }
    }
    let launch = new.join(manifest::safe_rel(&plat.launch).ok_or("unsafe launch path")?);
    if !launch.is_file() {
        return Err(format!("launch file {} missing from manifest files", plat.launch));
    }
    set_exec(&launch);
    fs::write(ctx.staged_marker(), serde_json::to_vec(&snap).unwrap()).map_err(|e| format!("write marker: {e}"))?;
    Ok(snap)
}

fn download_all(ctx: &Ctx, files: &[FileEntry], dest: &Path) -> Result<(), String> {
    let next = AtomicUsize::new(0);
    let err: Mutex<Option<String>> = Mutex::new(None);
    let agent = agent(600);
    std::thread::scope(|s| {
        for _ in 0..DOWNLOAD_WORKERS.min(files.len()) {
            s.spawn(|| loop {
                if err.lock().unwrap().is_some() {
                    return; // another worker failed: stop early, whole update aborts anyway
                }
                let i = next.fetch_add(1, Ordering::Relaxed);
                let Some(f) = files.get(i) else { return };
                if let Err(e) = download_one(ctx, &agent, f, dest) {
                    err.lock().unwrap().get_or_insert(e);
                }
            });
        }
    });
    match err.into_inner().unwrap() {
        Some(e) => Err(e),
        None => Ok(()),
    }
}

/// Fetch one content-addressed file, verify size + sha256, retry a few times (a pooled connection the server closed fails once).
fn download_one(ctx: &Ctx, agent: &ureq::Agent, f: &FileEntry, dest: &Path) -> Result<(), String> {
    let rel = manifest::safe_rel(&f.path).ok_or_else(|| format!("unsafe path in manifest: {}", f.path))?;
    if !manifest::is_hex_sha(&f.sha256) {
        return Err(format!("bad sha256 for {}", f.path));
    }
    let target = dest.join(rel);
    mkparent(&target)?;
    let url = format!("{}/update/files/{}", ctx.base, f.sha256);
    let mut last = String::new();
    for attempt in 1..=4 {
        match fetch_to(agent, &url, &target, f, &ctx.progress) {
            Ok(()) => return Ok(()),
            Err(e) => {
                log!("download {} failed (attempt {attempt}): {e}", f.path);
                last = e;
            }
        }
    }
    Err(format!("{}: {last}", f.path))
}

fn fetch_to(agent: &ureq::Agent, url: &str, target: &Path, f: &FileEntry, progress: &Progress) -> Result<(), String> {
    // Appended, not with_extension(): foo.dll and foo.xml must not share one part file (parallel workers).
    let part = {
        let mut n = target.as_os_str().to_owned();
        n.push(".rl-part");
        PathBuf::from(n)
    };
    let r = (|| -> Result<(), String> {
        let mut resp = agent.get(url).call().map_err(|e| e.to_string())?;
        let mut rd = resp.body_mut().as_reader();
        let mut out = fs::File::create(&part).map_err(|e| e.to_string())?;
        let (mut h, mut n) = (Sha256::new(), 0u64);
        let mut buf = vec![0u8; 64 * 1024];
        loop {
            let k = rd.read(&mut buf).map_err(|e| e.to_string())?;
            if k == 0 {
                break;
            }
            n += k as u64;
            if n > f.size {
                return Err("larger than manifest size".into());
            }
            h.update(&buf[..k]);
            out.write_all(&buf[..k]).map_err(|e| e.to_string())?;
            progress.add(k as u64);
        }
        if n != f.size {
            return Err(format!("size {n} != {}", f.size));
        }
        let got = manifest::hex(&h.finalize());
        if !got.eq_ignore_ascii_case(&f.sha256) {
            return Err(format!("sha256 mismatch ({got})"));
        }
        Ok(())
    })();
    match r {
        Ok(()) => fs::rename(&part, target).map_err(|e| e.to_string()),
        Err(e) => {
            let _ = fs::remove_file(&part);
            Err(e)
        }
    }
}

fn read_staged(ctx: &Ctx) -> Option<Snapshot> {
    if !ctx.app_new().is_dir() {
        return None;
    }
    serde_json::from_slice(&fs::read(ctx.staged_marker()).ok()?).ok()
}

/// Version of the complete build waiting in app.new/, if any.
pub fn staged_version(ctx: &Ctx) -> Option<String> {
    read_staged(ctx).map(|s| s.version)
}

/// Swap in a complete app.new/ left by an earlier run if possible; discard it if partial or known bad.
fn finish_staged(ctx: &Ctx, st: &mut State) -> Result<(), String> {
    if !ctx.app_new().exists() {
        let _ = fs::remove_file(ctx.staged_marker());
        return Ok(());
    }
    match read_staged(ctx) {
        Some(s) if st.bad_builds.contains(&s.build) => discard_staged(ctx),
        Some(s) if !run::app_running(&ctx.root) => {
            log!("swapping in previously staged build {}", s.build);
            swap_in(ctx, st, s)?;
        }
        Some(s) => log!("staged build {} not swapped: the app is still running (running.pid {:?})", s.build, fs::read_to_string(ctx.root.join("running.pid")).unwrap_or_default().trim()),
        None => discard_staged(ctx),
    }
    Ok(())
}

fn discard_staged(ctx: &Ctx) {
    rm_rf(&ctx.app_new());
    let _ = fs::remove_file(ctx.staged_marker());
}

fn unix_ms() -> u128 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0)
}

/// Delete `p`, retrying while Windows AV/helpers hold files. True when it is gone.
fn clear_path(p: &Path) -> bool {
    let gone = || p.symlink_metadata().is_err();
    if gone() {
        return true;
    }
    let tries = rename_tries().min(6);
    for i in 1..=tries {
        rm_rf(p);
        if gone() {
            return true;
        }
        if i == 1 {
            log!("could not delete {} yet", p.display());
            holders::log_holders(p);
        }
        if i < tries {
            std::thread::sleep(Duration::from_millis(RENAME_WAIT_MS));
        }
    }
    false
}

#[cfg(test)]
thread_local! { static TEST_TRIES: std::cell::Cell<Option<u32>> = const { std::cell::Cell::new(None) }; }
#[cfg(test)]
thread_local! { static NO_ASIDE: std::cell::Cell<bool> = const { std::cell::Cell::new(false) }; }

fn rename_aside(from: &Path, to: &Path) -> std::io::Result<()> {
    #[cfg(test)]
    if NO_ASIDE.with(|c| c.get()) {
        return Err(std::io::Error::other("test: rename aside blocked"));
    }
    fs::rename(from, to)
}

/// Make `p` not exist: delete it, else move it to `<name>.trash-<ms>` (swept on later runs). Err if neither works.
fn make_room(root: &Path, p: &Path) -> Result<(), String> {
    if clear_path(p) {
        return Ok(());
    }
    let trash = root.join(format!("app.trash-{}", unix_ms()));
    match rename_aside(p, &trash) {
        Ok(()) => {
            log!("{} is locked: moved aside to {}", p.display(), trash.display());
            Ok(())
        }
        Err(e) => Err(format!("{} cannot be removed or moved aside: {e}", p.display())),
    }
}

/// Delete `app.trash-*`, stale `app.old-*` (not the backup recorded in state) and `app.bad` left by earlier runs; quiet unless something goes.
pub fn sweep_leftovers(root: &Path, st: &State) {
    let Ok(rd) = fs::read_dir(root) else { return };
    for e in rd.flatten() {
        let name = e.file_name().to_string_lossy().into_owned();
        let stale = name.starts_with("app.trash-")
            || name == "app.bad"
            || (name.starts_with("app.old-") && st.prev_dir.as_deref() != Some(name.as_str()));
        if !stale {
            continue;
        }
        let p = e.path();
        rm_rf(&p);
        if p.symlink_metadata().is_err() {
            log!("removed leftover {}", p.display());
        }
    }
}

/// app -> app.old (or a unique app.old-<ms> if app.old is stuck), app.new -> app. On failure the previous app is put back.
pub fn swap_in(ctx: &Ctx, st: &mut State, snap: Snapshot) -> Result<(), String> {
    let (app, new, old) = (ctx.app(), ctx.app_new(), ctx.app_old());
    let had_app = app.exists();
    // Nothing may still run from the app folders (Windows: leftover Recharge/WebView2-host exes of an old run).
    holders::terminate_in_folders(&[app.clone(), old.clone()]);
    let backup = if had_app {
        let b = if make_room(&ctx.root, &old).is_ok() {
            old.clone()
        } else {
            let u = ctx.root.join(format!("app.old-{}", unix_ms()));
            log!("app.old is stuck; using {} as the backup", u.display());
            u
        };
        rename_retry(&app, &b).map_err(|e| format!("app -> {}: {e}", b.file_name().unwrap().to_string_lossy()))?;
        Some(b)
    } else {
        None
    };
    if app.exists() {
        if let Err(e) = make_room(&ctx.root, &app) {
            if let Some(b) = &backup {
                let _ = rename_retry(b, &app);
            }
            return Err(format!("app is in the way: {e}"));
        }
    }
    if let Err(e) = rename_retry(&new, &app) {
        if let Some(b) = &backup {
            let _ = rename_retry(b, &app);
        }
        return Err(format!("app.new -> app: {e}"));
    }
    let _ = fs::remove_file(ctx.staged_marker());
    log!("swapped in build {} ({})", snap.build, snap.version);
    st.pending = Some(snap.build);
    st.prev = st.current.replace(snap);
    st.prev_dir = backup.filter(|b| *b != old).map(|b| b.file_name().unwrap().to_string_lossy().into_owned());
    st.save(&ctx.root).map_err(|e| format!("save state: {e}"))
}

/// Put the backup (app.old, or the unique name in state) back after a failed first launch; remember the bad build.
pub fn rollback(ctx: &Ctx, st: &mut State) -> Result<(), String> {
    let app = ctx.app();
    let old = match &st.prev_dir {
        Some(n) => ctx.root.join(n),
        None => ctx.app_old(),
    };
    if st.prev.is_none() || !old.is_dir() {
        return Err("no previous version to roll back to".into());
    }
    let bad = ctx.root.join("app.bad");
    make_room(&ctx.root, &bad)?;
    rename_retry(&app, &bad).map_err(|e| format!("app -> app.bad: {e}"))?;
    if let Err(e) = rename_retry(&old, &app) {
        let _ = rename_retry(&bad, &app);
        return Err(format!("app.old -> app: {e}"));
    }
    if let Some(b) = st.current.take() {
        log!("rolled back build {} ({})", b.build, b.version);
        st.bad_builds.push(b.build);
    }
    st.current = st.prev.take();
    st.prev_dir = None;
    st.pending = None;
    st.save(&ctx.root).map_err(|e| format!("save state: {e}"))?;
    let _ = make_room(&ctx.root, &bad); // leftovers are swept on later runs
    Ok(())
}

// ---- launcher self-update (rare) ----

/// Replace our own exe if the hub publishes a different one. Returns true if replaced.
pub fn update_launcher(ctx: &Ctx, exe: &Path) -> Result<bool, String> {
    #[derive(serde::Deserialize)]
    struct Info { sha256: String, size: u64 }
    let url = format!("{}/update/launcher/{}", ctx.base, ctx.platform);
    let info: Info = match get_text_retry(&url, 15, 1) {
        Ok(t) => serde_json::from_str(&t).map_err(|e| format!("bad launcher info: {e}"))?,
        Err(_) => return Ok(false), // not published / unreachable: nothing to do
    };
    if !manifest::is_hex_sha(&info.sha256) {
        return Err("bad launcher sha256".into());
    }
    let mine = manifest::sha256_file(exe).map_err(|e| e.to_string())?;
    if mine.eq_ignore_ascii_case(&info.sha256) {
        return Ok(false);
    }
    log!("launcher update available ({} -> {})", &mine[..8], &info.sha256[..8]);
    let new = exe.with_extension("new");
    let entry = FileEntry { path: "launcher".into(), size: info.size, sha256: info.sha256.clone(), component: String::new(), exec: true };
    fetch_to(&agent(120), &format!("{}/update/files/{}", ctx.base, info.sha256), &new, &entry, &ctx.progress)?;
    // A running exe can be renamed (not overwritten) on Windows; do the same on Linux for symmetry.
    let old = exe.with_extension("old");
    let _ = fs::remove_file(&old);
    rename_retry(exe, &old).map_err(|e| e.to_string())?;
    if let Err(e) = rename_retry(&new, exe) {
        let _ = rename_retry(&old, exe);
        return Err(e.to_string());
    }
    set_exec(exe);
    Ok(true)
}

// ---- small fs helpers ----

fn mkparent(p: &Path) -> Result<(), String> {
    fs::create_dir_all(p.parent().unwrap()).map_err(|e| format!("mkdir: {e}"))
}

pub fn rm_rf(p: &Path) {
    if p.is_dir() {
        let _ = fs::remove_dir_all(p);
    } else {
        let _ = fs::remove_file(p);
    }
}

/// Windows AV/indexers and slow-exiting WebView2 helpers lock files for a while: retry up to 10 s.
fn rename_retry(a: &Path, b: &Path) -> std::io::Result<()> {
    let tries = rename_tries();
    let mut last = None;
    for i in 1..=tries {
        match fs::rename(a, b) {
            Ok(()) => return Ok(()),
            Err(e) => {
                log!("rename {} -> {} failed (try {i}/{tries}): {e}", a.display(), b.display());
                last = Some(e);
            }
        }
        std::thread::sleep(Duration::from_millis(RENAME_WAIT_MS));
    }
    holders::log_holders(a);
    Err(last.unwrap())
}

const RENAME_WAIT_MS: u64 = 500;
fn rename_tries() -> u32 {
    #[cfg(test)]
    if let Some(n) = TEST_TRIES.with(|c| c.get()) {
        return n;
    }
    std::env::var("RECHARGE_RENAME_TRIES").ok().and_then(|v| v.parse().ok()).unwrap_or(20)
}

#[cfg(unix)]
pub fn set_exec(p: &Path) {
    use std::os::unix::fs::PermissionsExt;
    if let Ok(m) = fs::metadata(p) {
        let mut perm = m.permissions();
        perm.set_mode(perm.mode() | 0o755);
        let _ = fs::set_permissions(p, perm);
    }
}
#[cfg(not(unix))]
pub fn set_exec(_: &Path) {}

#[cfg(test)]
mod tests {
    use super::{friendly_message, intercepted, should_retry, strip_userinfo, NetFail};

    #[test]
    fn proxy_label_hides_credentials() {
        assert_eq!(strip_userinfo("http://user:pw@10.0.0.1:8080"), "http://***@10.0.0.1:8080");
        assert_eq!(strip_userinfo("http://10.0.0.1:8080/x@y"), "http://10.0.0.1:8080/x@y");
        assert_eq!(strip_userinfo("proxy.local:3128"), "proxy.local:3128");
    }

    #[test]
    fn non_tls_reply_is_recognised() {
        assert!(intercepted("GET https://x/manifest.json: io: received corrupt message of type InvalidContentType"));
        assert!(!intercepted("GET https://x: timeout"));
    }

    #[test]
    fn friendly_messages() {
        let off = "The update server is offline right now (not a problem with your connection). Try again later.";
        for c in [530u16, 502, 503, 504] {
            assert_eq!(friendly_message(&NetFail::Status(c, String::new())), Some(off));
        }
        assert_eq!(friendly_message(&NetFail::Status(200, "error code: 1033".into())), Some(off));
        assert_eq!(friendly_message(&NetFail::Timeout), Some("The update server didn't answer in time. Check your connection and try again."));
        assert_eq!(friendly_message(&NetFail::Connect), Some("Couldn't reach the update server. Check your connection."));
        assert_eq!(friendly_message(&NetFail::Status(404, String::new())), None);
        assert_eq!(friendly_message(&NetFail::Other), None);
    }

    #[test]
    fn retry_decision() {
        assert!(should_retry(&NetFail::Timeout));
        assert!(should_retry(&NetFail::Connect));
        for c in [500u16, 502, 503, 504, 530] {
            assert!(should_retry(&NetFail::Status(c, String::new())), "{c}");
        }
        assert!(should_retry(&NetFail::Status(403, "error code: 1033".into())));
        for c in [400u16, 403, 404, 429] {
            assert!(!should_retry(&NetFail::Status(c, String::new())), "{c}");
        }
        assert!(!should_retry(&NetFail::Other));
    }

    use super::*;

    fn ctx(root: &Path) -> Ctx {
        Ctx { root: root.into(), base: String::new(), platform: "linux-x64", channel: "stable".into(), repair: false, progress: Progress::new(false) }
    }
    fn tmp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("rl-upd-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d
    }
    fn snap(build: u64) -> Snapshot {
        Snapshot { version: format!("v{build}"), build, launch: "x".into(), ..Default::default() }
    }

    fn man(build: u64) -> Manifest {
        serde_json::from_str(&format!(r#"{{"format":1,"version":"v","build":{build},"platforms":{{}}}}"#)).unwrap()
    }

    #[test]
    fn pick_newest_prefers_higher_build() {
        let e = || Err::<Manifest, String>("x".into());
        assert_eq!(pick_newest(Ok(man(5)), Ok(man(9))).unwrap().1, true);
        assert_eq!(pick_newest(Ok(man(9)), Ok(man(5))).unwrap().0.build, 9);
        assert_eq!(pick_newest(Ok(man(7)), Ok(man(7))).unwrap().1, false);
        assert_eq!(pick_newest(Ok(man(5)), e()).unwrap().1, false);
        assert_eq!(pick_newest(e(), Ok(man(3))).unwrap().0.build, 3);
        assert!(pick_newest(e(), e()).is_err());
    }

    #[test]
    fn swap_then_rollback_restores_old_and_marks_bad() {
        let root = tmp("swap");
        let c = ctx(&root);
        let mut st = State::default();
        fs::create_dir_all(c.app()).unwrap();
        fs::write(c.app().join("v"), "1").unwrap();
        st.current = Some(snap(1));
        fs::create_dir_all(c.app_new()).unwrap();
        fs::write(c.app_new().join("v"), "2").unwrap();
        swap_in(&c, &mut st, snap(2)).unwrap();
        assert_eq!(fs::read_to_string(c.app().join("v")).unwrap(), "2");
        assert_eq!(fs::read_to_string(c.app_old().join("v")).unwrap(), "1");
        assert_eq!(st.pending, Some(2));
        rollback(&c, &mut st).unwrap();
        assert_eq!(fs::read_to_string(c.app().join("v")).unwrap(), "1");
        assert_eq!(st.current.as_ref().unwrap().build, 1);
        assert_eq!(st.bad_builds, [2]);
        assert!(st.pending.is_none());
        assert!(State::load(&root).bad_builds == [2]);
    }

    #[test]
    fn staged_marker_matches_only_complete_tree() {
        let root = tmp("staged");
        let c = ctx(&root);
        assert!(read_staged(&c).is_none());
        fs::create_dir_all(c.app_new()).unwrap();
        assert!(read_staged(&c).is_none(), "dir without marker is partial");
        fs::write(c.staged_marker(), serde_json::to_vec(&snap(4)).unwrap()).unwrap();
        assert_eq!(read_staged(&c).unwrap().build, 4);
    }

    #[test]
    fn stage_only_offline_errors_and_leaves_app_alone() {
        let root = tmp("stageoff");
        let mut c = ctx(&root);
        c.base = "http://127.0.0.1:1".into();
        fs::create_dir_all(c.app()).unwrap();
        let mut st = State { current: Some(snap(1)), ..Default::default() };
        assert!(stage_only(&c, &mut st).is_err());
        assert!(c.app().is_dir() && !c.app_new().exists());
    }

    #[test]
    fn rollback_without_previous_fails_and_changes_nothing() {
        let root = tmp("norb");
        let c = ctx(&root);
        let mut st = State { current: Some(snap(5)), ..Default::default() };
        fs::create_dir_all(c.app()).unwrap();
        assert!(rollback(&c, &mut st).is_err());
        assert_eq!(st.current.as_ref().unwrap().build, 5);
        assert!(c.app().is_dir());
    }

    #[test]
    fn first_install_swap_has_no_prev() {
        let root = tmp("first");
        let c = ctx(&root);
        let mut st = State::default();
        fs::create_dir_all(c.app_new()).unwrap();
        swap_in(&c, &mut st, snap(1)).unwrap();
        assert!(c.app().is_dir() && st.prev.is_none());
    }

    fn lock_dir(d: &Path) {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(d, fs::Permissions::from_mode(0o555)).unwrap();
    }
    fn unlock_dir(d: &Path) {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(d, fs::Permissions::from_mode(0o755)).unwrap();
    }
    fn setup_stuck_old(c: &Ctx) {
        fs::create_dir_all(c.app()).unwrap();
        fs::write(c.app().join("v"), "1").unwrap();
        fs::create_dir_all(c.app_old()).unwrap();
        fs::write(c.app_old().join("stuck"), "x").unwrap();
        lock_dir(&c.app_old()); // files inside cannot be deleted -> app.old cannot be removed
        fs::create_dir_all(c.app_new()).unwrap();
        fs::write(c.app_new().join("v"), "2").unwrap();
        TEST_TRIES.with(|t| t.set(Some(1)));
    }
    fn names(root: &Path, prefix: &str) -> Vec<String> {
        fs::read_dir(root).unwrap().flatten().map(|e| e.file_name().to_string_lossy().into_owned()).filter(|n| n.starts_with(prefix)).collect()
    }

    #[cfg(unix)]
    #[test]
    fn stuck_app_old_is_moved_to_trash_and_swap_succeeds() {
        let root = tmp("trash");
        let c = ctx(&root);
        let mut st = State { current: Some(snap(1)), ..Default::default() };
        setup_stuck_old(&c);
        swap_in(&c, &mut st, snap(2)).unwrap();
        assert_eq!(fs::read_to_string(c.app().join("v")).unwrap(), "2");
        assert_eq!(fs::read_to_string(c.app_old().join("v")).unwrap(), "1");
        let trash = names(&root, "app.trash-");
        assert_eq!(trash.len(), 1);
        assert!(st.prev_dir.is_none());
        // later run: still locked -> stays; unlocked -> swept
        sweep_leftovers(&root, &st);
        assert_eq!(names(&root, "app.trash-").len(), 1);
        unlock_dir(&root.join(&trash[0]));
        sweep_leftovers(&root, &st);
        assert!(names(&root, "app.trash-").is_empty());
    }

    #[cfg(unix)]
    #[test]
    fn unmovable_app_old_uses_unique_backup_name_and_rollback_uses_it() {
        let root = tmp("unique");
        let c = ctx(&root);
        let mut st = State { current: Some(snap(1)), ..Default::default() };
        setup_stuck_old(&c);
        NO_ASIDE.with(|n| n.set(true));
        swap_in(&c, &mut st, snap(2)).unwrap();
        NO_ASIDE.with(|n| n.set(false));
        let name = st.prev_dir.clone().expect("unique backup recorded");
        assert!(name.starts_with("app.old-"));
        assert_eq!(fs::read_to_string(root.join(&name).join("v")).unwrap(), "1");
        assert!(c.app_old().join("stuck").exists(), "stuck app.old untouched");
        // the recorded backup is not swept; other app.old-* are
        fs::create_dir_all(root.join("app.old-1")).unwrap();
        sweep_leftovers(&root, &st);
        assert!(root.join(&name).is_dir() && !root.join("app.old-1").exists());
        rollback(&c, &mut st).unwrap();
        assert_eq!(fs::read_to_string(c.app().join("v")).unwrap(), "1");
        assert!(st.prev_dir.is_none() && st.bad_builds == [2]);
        unlock_dir(&c.app_old());
    }

    #[test]
    fn rollback_with_non_default_backup_name_and_stale_app_bad() {
        let root = tmp("rbname");
        let c = ctx(&root);
        fs::create_dir_all(c.app()).unwrap();
        fs::write(c.app().join("v"), "2").unwrap();
        fs::create_dir_all(root.join("app.old-77")).unwrap();
        fs::write(root.join("app.old-77").join("v"), "1").unwrap();
        fs::create_dir_all(root.join("app.bad")).unwrap(); // stale from an earlier run
        let mut st = State { current: Some(snap(2)), prev: Some(snap(1)), prev_dir: Some("app.old-77".into()), ..Default::default() };
        rollback(&c, &mut st).unwrap();
        assert_eq!(fs::read_to_string(c.app().join("v")).unwrap(), "1");
        assert!(!root.join("app.old-77").exists() && !root.join("app.bad").exists());
        assert!(State::load(&root).prev_dir.is_none());
    }
}
