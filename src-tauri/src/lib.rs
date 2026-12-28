use std::{
  env,
  fs::{self, create_dir_all, OpenOptions},
  io::{Read, Write},
  os::unix::fs::{symlink, PermissionsExt},
  os::unix::process::CommandExt,
  path::{Path, PathBuf},
  process::{Child, Command, Stdio},
  sync::Mutex,
};

use tauri::{path::BaseDirectory, Manager, WindowEvent};

struct CoreProcess(Mutex<Option<Child>>);

impl CoreProcess {
  fn terminate(&self) {
    if let Ok(mut guard) = self.0.lock() {
      if let Some(mut child) = guard.take() {
        let pid = child.id();
        let _ = Command::new("/bin/kill")
          .arg("-TERM")
          .arg(format!("-{pid}"))
          .status();
        for _ in 0..10 {
          if matches!(child.try_wait(), Ok(Some(_))) {
            return;
          }
          std::thread::sleep(std::time::Duration::from_millis(100));
        }
        let _ = child.kill();
        let _ = child.wait();
      }
    }
  }
}

impl Drop for CoreProcess {
  fn drop(&mut self) {
    self.terminate();
  }
}

fn is_core_dir(path: &Path) -> bool {
  path.join("package.json").is_file()
    && path.join("src").join("index.ts").is_file()
    && path.join("node_modules").join("tsx").join("dist").join("cli.mjs").is_file()
}

fn resolve_packaged_core_dir_from_executable(executable_path: &Path) -> Option<PathBuf> {
  executable_path.ancestors().find_map(|ancestor| {
    if ancestor.file_name().and_then(|name| name.to_str()) != Some("MacOS") {
      return None;
    }
    let core_dir = ancestor.parent()?.join("Resources").join("core");
    is_core_dir(&core_dir).then_some(core_dir)
  })
}

fn core_launch_path() -> String {
  let mut entries = Vec::new();
  entries.push("/opt/homebrew/opt/node@22/bin".to_string());
  if let Some(home) = env::var_os("HOME").map(PathBuf::from) {
    entries.push(home.join(".local").join("bin").to_string_lossy().to_string());
    entries.push(home.join(".bun").join("bin").to_string_lossy().to_string());
    entries.push(home.join(".npm-global").join("bin").to_string_lossy().to_string());
    entries.push(home.join(".nvm").join("current").join("bin").to_string_lossy().to_string());
  }
  if let Ok(nvm_bin) = env::var("NVM_BIN") {
    entries.push(nvm_bin);
  }
  entries.push("/opt/homebrew/bin".to_string());
  entries.push("/usr/local/bin".to_string());
  entries.push("/usr/bin".to_string());
  entries.push("/bin".to_string());
  if let Ok(existing) = env::var("PATH") {
    entries.push(existing);
  }
  entries.join(":")
}

fn is_executable_file(path: &Path) -> bool {
  fs::metadata(path)
    .map(|metadata| metadata.is_file() && metadata.permissions().mode() & 0o111 != 0)
    .unwrap_or(false)
}

fn first_executable_node(candidates: &[PathBuf]) -> Option<PathBuf> {
  candidates.iter().find(|path| is_executable_file(path)).cloned()
}

fn resolve_core_node(core_dir: &Path) -> Option<PathBuf> {
  let mut candidates = vec![core_dir.join("node").join("bin").join("node")];
  if let Ok(explicit) = env::var("DEVDIARY_NODE_BIN") {
    let explicit = PathBuf::from(explicit.trim());
    if !explicit.as_os_str().is_empty() {
      candidates.push(explicit);
    }
  }
  candidates.push(PathBuf::from("/opt/homebrew/opt/node@22/bin/node"));
  candidates.extend(
    core_launch_path()
      .split(':')
      .filter(|entry| !entry.is_empty())
      .map(|entry| PathBuf::from(entry).join("node")),
  );
  first_executable_node(&candidates)
}

fn app_data_dir() -> Option<PathBuf> {
  env::var_os("HOME")
    .map(PathBuf::from)
    .map(|home| home.join("Library").join("Application Support").join("DevDiary"))
}

fn default_core_manifest_path() -> Option<PathBuf> {
  app_data_dir().map(|dir| dir.join("core-runtime.json"))
}

fn resolve_core_manifest_path() -> Option<PathBuf> {
  if let Ok(explicit) = env::var("DEVDIARY_CORE_MANIFEST") {
    let trimmed = explicit.trim();
    if !trimmed.is_empty() {
      return Some(PathBuf::from(trimmed));
    }
  }
  default_core_manifest_path()
}

fn is_pid_alive(pid: i64) -> bool {
  if pid <= 0 {
    return false;
  }
  Command::new("/bin/kill")
    .arg("-0")
    .arg(pid.to_string())
    .status()
    .map(|status| status.success())
    .unwrap_or(false)
}

// Mirrors src/api/devCoreTarget.js's resolveCoreApiTarget: only trust a manifest
// that names the Core service, points at loopback, and whose owner pid is alive.
// A manifest left behind by a crashed/killed Core (no cleanup ran) must not be
// trusted, or the packaged app would keep dialing a dead port forever.
fn resolve_core_api_origin_from_manifest(manifest_path: &Path, is_alive: impl Fn(i64) -> bool) -> Option<String> {
  let contents = fs::read_to_string(manifest_path).ok()?;
  let manifest: serde_json::Value = serde_json::from_str(&contents).ok()?;
  if manifest.get("service").and_then(|value| value.as_str()) != Some("devdiary-core") {
    return None;
  }
  let runtime = manifest.get("runtime")?;
  let host = runtime.get("host").and_then(|value| value.as_str())?;
  if host != "127.0.0.1" && host != "localhost" {
    return None;
  }
  let port = runtime.get("port").and_then(json_mathematically_integral_i64)?;
  if !(1..=65_535).contains(&port) {
    return None;
  }
  let pid = runtime.get("pid").and_then(json_mathematically_integral_i64)?;
  if pid <= 0 || !is_alive(pid) {
    return None;
  }
  let origin = format!("http://{host}:{port}");
  if let Some(url) = manifest.get("url") {
    if url.as_str() != Some(origin.as_str()) {
      return None;
    }
  }
  Some(origin)
}

fn json_mathematically_integral_i64(value: &serde_json::Value) -> Option<i64> {
  if let Some(integer) = value.as_i64() {
    return Some(integer);
  }
  let number = value.as_f64()?;
  if !number.is_finite()
    || number.fract() != 0.0
    || number < i64::MIN as f64
    || number > i64::MAX as f64
  {
    return None;
  }
  Some(number as i64)
}

fn fallback_core_api_origin_from_port(value: Option<&str>) -> String {
  let port = value
    .map(str::trim)
    .filter(|raw| !raw.is_empty() && raw.bytes().all(|byte| byte.is_ascii_digit()))
    .and_then(|raw| raw.parse::<u16>().ok())
    .filter(|port| *port > 0)
    .unwrap_or(4317);
  format!("http://127.0.0.1:{port}")
}

fn fallback_core_api_origin() -> String {
  let configured = env::var("DEVDIARY_PORT").ok();
  fallback_core_api_origin_from_port(configured.as_deref())
}

#[tauri::command]
fn resolve_core_api_origin() -> String {
  resolve_core_manifest_path()
    .and_then(|path| resolve_core_api_origin_from_manifest(&path, is_pid_alive))
    .unwrap_or_else(fallback_core_api_origin)
}

fn launch_agent_storage_dir(app_dir: &Path) -> PathBuf {
  app_dir.join("LaunchAgents")
}

fn packaged_launch_agent_storage_dir(core_dir: &Path) -> Option<PathBuf> {
  core_dir
    .ancestors()
    .find(|path| path.extension().map(|extension| extension == "app").unwrap_or(false))
    .and_then(Path::parent)
    .map(|parent| parent.join(".DevDiaryLaunchAgents"))
}

fn resolve_launch_agent_storage_dir(app_dir: &Path, core_dir: &Path) -> PathBuf {
  packaged_launch_agent_storage_dir(core_dir).unwrap_or_else(|| launch_agent_storage_dir(app_dir))
}

fn open_core_log() -> Option<std::fs::File> {
  let dir = app_data_dir()?;
  create_dir_all(&dir).ok()?;
  OpenOptions::new()
    .create(true)
    .append(true)
    .open(dir.join("core-tauri.log"))
    .ok()
}

fn append_core_log(message: &str) {
  if let Some(mut log_file) = open_core_log() {
    let _ = writeln!(log_file, "{message}");
  }
}

fn resolve_core_dir<R: tauri::Runtime>(app: &tauri::App<R>) -> Option<PathBuf> {
  if let Ok(explicit) = env::var("DEVDIARY_CORE_DIR") {
    let path = PathBuf::from(explicit.trim());
    if is_core_dir(&path) {
      return Some(path);
    }
  }

  if let Ok(package_json) = app.path().resolve("core/package.json", BaseDirectory::Resource) {
    if let Some(resource_core) = package_json.parent() {
      if is_core_dir(resource_core) {
        return Some(resource_core.to_path_buf());
      }
    }
  }

  if let Ok(current_dir) = env::current_dir() {
    for candidate in [current_dir.join("core"), current_dir.join("..").join("core")] {
      if is_core_dir(&candidate) {
        return Some(candidate);
      }
    }
  }

  if let Ok(executable_path) = env::current_exe() {
    if let Some(core_dir) = resolve_packaged_core_dir_from_executable(&executable_path) {
      return Some(core_dir);
    }
  }

  append_core_log("DevDiary Core resources were not found in the configured path, Tauri resource directory, current directory, or app bundle.");
  None
}

fn shell_quote(value: &Path) -> String {
  format!("'{}'", value.to_string_lossy().replace('\'', "'\\''"))
}

fn current_uid() -> Option<String> {
  let output = Command::new("/usr/bin/id").arg("-u").output().ok()?;
  if !output.status.success() {
    return None;
  }
  let uid = String::from_utf8_lossy(&output.stdout).trim().to_string();
  if uid.is_empty() { None } else { Some(uid) }
}

fn current_account_home() -> Option<PathBuf> {
  let output = Command::new("/usr/bin/id").arg("-P").output().ok()?;
  if !output.status.success() {
    return None;
  }
  let passwd_fields = String::from_utf8_lossy(&output.stdout);
  let home = passwd_fields.trim().split(':').nth(8)?;
  let path = PathBuf::from(home);
  path.is_absolute().then_some(path)
}

fn validate_home_matches_account(home: &Path, account_home: &Path) -> Result<(), String> {
  let configured = fs::canonicalize(home).map_err(|_| "configured HOME could not be resolved".to_string())?;
  let account = fs::canonicalize(account_home).map_err(|_| "account HOME could not be resolved".to_string())?;
  if configured != account {
    return Err("LaunchAgent installation refused because HOME does not match the current account".to_string());
  }
  Ok(())
}

fn unique_candidate_path(path: &Path) -> Result<PathBuf, String> {
  let file_name = path
    .file_name()
    .and_then(|value| value.to_str())
    .ok_or_else(|| "candidate path has no valid filename".to_string())?;
  let nonce = std::time::SystemTime::now()
    .duration_since(std::time::UNIX_EPOCH)
    .map_err(|err| format!("candidate timestamp failed: {err}"))?
    .as_nanos();
  Ok(path.with_file_name(format!("{file_name}.candidate-{}-{nonce}", std::process::id())))
}

fn set_file_mode(path: &Path, mode: u32, description: &str) -> Result<(), String> {
  let mut permissions = fs::metadata(path)
    .map_err(|err| format!("read {description} metadata failed: {err}"))?
    .permissions();
  permissions.set_mode(mode);
  fs::set_permissions(path, permissions).map_err(|err| format!("set {description} permissions failed: {err}"))
}

fn stage_executable_file(path: &Path, content: &str) -> Result<PathBuf, String> {
  if let Some(parent) = path.parent() {
    create_dir_all(parent).map_err(|err| format!("create launcher dir failed: {err}"))?;
  }
  let candidate = unique_candidate_path(path)?;
  let result = (|| {
    fs::write(&candidate, content).map_err(|err| format!("write launcher candidate failed: {err}"))?;
    set_file_mode(&candidate, 0o755, "launcher candidate")?;
    let lint = Command::new("/bin/bash")
      .arg("-n")
      .arg(&candidate)
      .stdout(Stdio::null())
      .stderr(Stdio::null())
      .status()
      .map_err(|err| format!("bash launcher validation failed to start: {err}"))?;
    lint
      .success()
      .then_some(candidate.clone())
      .ok_or_else(|| "background launcher failed bash syntax validation".to_string())
  })();
  if result.is_err() {
    let _ = fs::remove_file(&candidate);
  }
  result
}

fn stage_private_file(path: &Path, content: &str) -> Result<PathBuf, String> {
  if let Some(parent) = path.parent() {
    create_dir_all(parent).map_err(|err| format!("create plist dir failed: {err}"))?;
  }
  let candidate = unique_candidate_path(path)?;
  let result = (|| {
    fs::write(&candidate, content).map_err(|err| format!("write plist candidate failed: {err}"))?;
    set_file_mode(&candidate, 0o600, "plist candidate")?;
    Ok(candidate.clone())
  })();
  if result.is_err() {
    let _ = fs::remove_file(&candidate);
  }
  result
}

fn prepare_validated_launch_agent_source(
  source_path: &Path,
  content: &str,
  validate: impl FnOnce(&Path) -> Result<(), String>,
) -> Result<PathBuf, String> {
  let candidate_path = stage_private_file(source_path, content)?;
  let result = (|| {
    validate(&candidate_path)?;
    Ok(candidate_path.clone())
  })();
  if result.is_err() {
    let _ = fs::remove_file(&candidate_path);
  }
  result
}

fn promote_candidate(candidate_path: &Path, source_path: &Path, description: &str) -> Result<(), String> {
  fs::rename(candidate_path, source_path).map_err(|err| format!("promote validated {description} failed: {err}"))
}

struct FileSnapshot {
  bytes: Option<Vec<u8>>,
  mode: Option<u32>,
}

fn snapshot_file(path: &Path, description: &str) -> Result<FileSnapshot, String> {
  let metadata = match fs::symlink_metadata(path) {
    Ok(metadata) => metadata,
    Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(FileSnapshot { bytes: None, mode: None }),
    Err(err) => return Err(format!("read {description} metadata failed: {err}")),
  };
  if !metadata.file_type().is_file() {
    return Err(format!("existing {description} is not a regular file"));
  }
  let bytes = fs::read(path).map_err(|err| format!("read existing {description} failed: {err}"))?;
  Ok(FileSnapshot { bytes: Some(bytes), mode: Some(metadata.permissions().mode() & 0o7777) })
}

fn restore_file_snapshot(path: &Path, snapshot: &FileSnapshot, description: &str) -> Result<(), String> {
  let Some(bytes) = snapshot.bytes.as_ref() else {
    match fs::remove_file(path) {
      Ok(()) => return Ok(()),
      Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(()),
      Err(err) => return Err(format!("remove failed {description} failed: {err}")),
    }
  };
  let candidate = unique_candidate_path(path)?;
  let result = (|| {
    fs::write(&candidate, bytes).map_err(|err| format!("stage restored {description} failed: {err}"))?;
    set_file_mode(&candidate, snapshot.mode.unwrap_or(0o600), description)?;
    fs::rename(&candidate, path).map_err(|err| format!("restore {description} failed: {err}"))
  })();
  if result.is_err() {
    let _ = fs::remove_file(&candidate);
  }
  result
}

enum RegistrationSnapshot {
  Missing,
  Symlink(PathBuf),
  File { bytes: Vec<u8>, mode: u32 },
}

fn snapshot_devdiary_registration(
  registration: &Path,
  current_source: &Path,
  label: &str,
  app_dir: &Path,
) -> Result<RegistrationSnapshot, String> {
  let metadata = match fs::symlink_metadata(registration) {
    Ok(metadata) => metadata,
    Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(RegistrationSnapshot::Missing),
    Err(err) => return Err(format!("read LaunchAgent registration metadata failed: {err}")),
  };
  if metadata.file_type().is_symlink() {
    let target = fs::read_link(registration)
      .map_err(|err| format!("read LaunchAgent registration link failed: {err}"))?;
    let exact_current_link = target == current_source;
    let owned_plist = fs::read_to_string(registration)
      .ok()
      .map(|contents| {
        plist_string_value(&contents, "Label").as_deref() == Some(label)
          && devdiary_background_plist_has_ownership_markers(&contents, app_dir)
      })
      .unwrap_or(false);
    if exact_current_link || owned_plist {
      return Ok(RegistrationSnapshot::Symlink(target));
    }
    return Err("existing LaunchAgent registration is not owned by DevDiary".to_string());
  }
  if !metadata.file_type().is_file() {
    return Err("existing LaunchAgent registration is not a regular file or link".to_string());
  }
  let contents = fs::read_to_string(registration)
    .map_err(|err| format!("read existing LaunchAgent registration failed: {err}"))?;
  let owned_plist = plist_string_value(&contents, "Label").as_deref() == Some(label)
    && devdiary_background_plist_has_ownership_markers(&contents, app_dir);
  if !owned_plist {
    return Err("existing LaunchAgent registration is not owned by DevDiary".to_string());
  }
  Ok(RegistrationSnapshot::File {
    bytes: contents.into_bytes(),
    mode: metadata.permissions().mode() & 0o7777,
  })
}

fn atomic_replace_registration_link(registration: &Path, source: &Path) -> Result<(), String> {
  if let Some(parent) = registration.parent() {
    create_dir_all(parent).map_err(|err| format!("create LaunchAgents dir failed: {err}"))?;
  }
  let candidate = unique_candidate_path(registration)?;
  let result = (|| {
    symlink(source, &candidate).map_err(|err| format!("stage LaunchAgent registration link failed: {err}"))?;
    fs::rename(&candidate, registration).map_err(|err| format!("replace LaunchAgent registration link failed: {err}"))
  })();
  if result.is_err() {
    let _ = fs::remove_file(&candidate);
  }
  result
}

fn restore_devdiary_registration(
  registration: &Path,
  attempted_source: &Path,
  snapshot: &RegistrationSnapshot,
) -> Result<(), String> {
  match fs::symlink_metadata(registration) {
    Ok(metadata) if metadata.file_type().is_symlink() => {
      let target = fs::read_link(registration)
        .map_err(|err| format!("read failed LaunchAgent registration link failed: {err}"))?;
      if target != attempted_source {
        return Err("LaunchAgent registration changed during rollback; left it untouched".to_string());
      }
    }
    Ok(_) => return Err("LaunchAgent registration changed during rollback; left it untouched".to_string()),
    Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
      if !matches!(snapshot, RegistrationSnapshot::Missing) {
        return Err("LaunchAgent registration disappeared during rollback".to_string());
      }
    }
    Err(err) => return Err(format!("read LaunchAgent registration during rollback failed: {err}")),
  }
  match snapshot {
    RegistrationSnapshot::Missing => {
      remove_registration_if_current_attempt(registration, attempted_source)?;
      Ok(())
    }
    RegistrationSnapshot::Symlink(target) => atomic_replace_registration_link(registration, target),
    RegistrationSnapshot::File { bytes, mode } => {
      let file = FileSnapshot { bytes: Some(bytes.clone()), mode: Some(*mode) };
      restore_file_snapshot(registration, &file, "LaunchAgent registration")
    }
  }
}

fn launchctl_loaded_from_print_output(success: bool, output: &str) -> Result<bool, String> {
  if success {
    return Ok(true);
  }
  let normalized = output.to_ascii_lowercase();
  if normalized.contains("could not find service")
    || normalized.contains("service not found")
    || normalized.contains("no such process")
  {
    return Ok(false);
  }
  Err("launchctl could not confirm the background service state".to_string())
}

fn launchctl_service_loaded(target: &str) -> Result<bool, String> {
  let output = Command::new("/bin/launchctl")
    .arg("print")
    .arg(target)
    .output()
    .map_err(|err| format!("launchctl state check failed to start: {err}"))?;
  let details = format!("{}{}", String::from_utf8_lossy(&output.stdout), String::from_utf8_lossy(&output.stderr));
  launchctl_loaded_from_print_output(output.status.success(), &details)
}

fn wait_for_service_to_unload<F, S>(mut is_loaded: F, mut sleep: S) -> Result<(), String>
where
  F: FnMut() -> Result<bool, String>,
  S: FnMut(),
{
  for attempt in 0..=30 {
    if !is_loaded()? { return Ok(()); }
    if attempt < 30 { sleep(); }
  }
  Err("previous background service remained loaded after bootout".to_string())
}

fn wait_for_launchctl_unload(target: &str) -> Result<(), String> {
  wait_for_service_to_unload(
    || launchctl_service_loaded(target),
    || std::thread::sleep(std::time::Duration::from_millis(100)),
  )
}

fn run_launchctl(args: &[&str], action: &str) -> Result<(), String> {
  let output = Command::new("/bin/launchctl")
    .args(args)
    .output()
    .map_err(|err| format!("launchctl {action} failed to start: {err}"))?;
  if output.status.success() {
    Ok(())
  } else {
    Err(format!("launchctl {action} failed with exit code {}", output.status.code().unwrap_or(-1)))
  }
}

fn restore_previous_loaded_service(
  domain: &str,
  target: &str,
  registration: &Path,
  was_loaded: bool,
) -> Result<(), String> {
  if !was_loaded || launchctl_service_loaded(target)? {
    return Ok(());
  }
  let registration_arg = registration.to_string_lossy().into_owned();
  run_launchctl(&["bootstrap", domain, &registration_arg], "rollback bootstrap")?;
  run_launchctl(&["kickstart", "-k", target], "rollback kickstart")?;
  if !launchctl_service_loaded(target)? {
    return Err("previous background service did not return after rollback".to_string());
  }
  Ok(())
}

fn restore_promoted_file(
  path: &Path,
  expected_current_contents: &str,
  snapshot: &FileSnapshot,
  description: &str,
) -> Result<(), String> {
  let current = fs::read(path).map_err(|err| format!("read current {description} during rollback failed: {err}"))?;
  if current != expected_current_contents.as_bytes() {
    return Err(format!("{description} changed during rollback; left it untouched"));
  }
  restore_file_snapshot(path, snapshot, description)
}

fn rollback_launch_agent_attempt(
  domain: &str,
  target: &str,
  registration: &Path,
  attempted_source: &Path,
  registration_snapshot: &RegistrationSnapshot,
  registration_changed: bool,
  launcher: &Path,
  launcher_contents: &str,
  launcher_snapshot: &FileSnapshot,
  source_plist: &Path,
  plist_contents: &str,
  plist_snapshot: &FileSnapshot,
  was_loaded: bool,
) -> Result<(), String> {
  if launchctl_service_loaded(target)? {
    run_launchctl(&["bootout", target], "rollback bootout")?;
    wait_for_launchctl_unload(target)?;
  }
  if registration_changed {
    restore_devdiary_registration(registration, attempted_source, registration_snapshot)?;
  }
  restore_promoted_file(launcher, launcher_contents, launcher_snapshot, "background launcher")?;
  restore_promoted_file(source_plist, plist_contents, plist_snapshot, "LaunchAgent source plist")?;
  restore_previous_loaded_service(domain, target, registration, was_loaded)
}

fn background_launcher_script(core_dir: &Path, app_dir: &Path) -> String {
  format!(
    r#"#!/usr/bin/env bash
set -euo pipefail

CORE_DIR={}
APP_DATA_DIR={}
MODE="${{1:-run}}"
if [[ $# -gt 0 ]]; then
  shift
fi
LOG_DIR="$APP_DATA_DIR/logs"

if [[ "$MODE" != "run" && "$MODE" != "once" ]]; then
  echo "Usage: $0 [run|once]" >&2
  exit 64
fi

mkdir -p "$LOG_DIR"

export PATH="${{HOME}}/.local/bin:/opt/homebrew/opt/node@22/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:${{PATH:-}}"
export DEVDIARY_APP_RUNTIME="${{DEVDIARY_APP_RUNTIME:-launchagent}}"
export DEVDIARY_BACKGROUND_START_DELAY_MS="${{DEVDIARY_BACKGROUND_START_DELAY_MS:-45000}}"

NODE_BIN="${{DEVDIARY_NODE_BIN:-}}"
if [[ -z "$NODE_BIN" ]]; then
  BUNDLED_NODE="$CORE_DIR/node/bin/node"
  if [[ -x "$BUNDLED_NODE" ]]; then
    NODE_BIN="$BUNDLED_NODE"
  elif [[ -x "/opt/homebrew/opt/node@22/bin/node" ]]; then
    NODE_BIN="/opt/homebrew/opt/node@22/bin/node"
  else
    NODE_BIN="$(command -v node || true)"
  fi
fi

if [[ -z "$NODE_BIN" || ! -x "$NODE_BIN" ]]; then
  echo "Node.js executable was not found in the app bundle or supported fallback paths." >&2
  exit 69
fi

cd "$CORE_DIR"
exec "$NODE_BIN" ./node_modules/tsx/dist/cli.mjs src/backgroundRunner.ts "$MODE" "$@"
"#,
    shell_quote(core_dir),
    shell_quote(app_dir)
  )
}

fn xml_escape(value: &str) -> String {
  value
    .replace('&', "&amp;")
    .replace('<', "&lt;")
    .replace('>', "&gt;")
    .replace('"', "&quot;")
    .replace('\'', "&apos;")
}

fn background_launch_agent_plist(
  label: &str,
  launcher: &Path,
  root_dir: &Path,
  home_dir: &Path,
  log_dir: &Path,
) -> String {
  format!(
    r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>{label}</string>
  <key>ProgramArguments</key>
  <array>
    <string>/bin/bash</string>
    <string>{launcher}</string>
    <string>run</string>
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>EnvironmentVariables</key>
  <dict>
    <key>HOME</key>
    <string>{home_dir}</string>
  </dict>
  <key>KeepAlive</key>
  <true/>
  <key>ProcessType</key>
  <string>Standard</string>
  <key>WorkingDirectory</key>
  <string>{root_dir}</string>
  <key>StandardOutPath</key>
  <string>{stdout}</string>
  <key>StandardErrorPath</key>
  <string>{stderr}</string>
</dict>
</plist>
"#,
    label = xml_escape(label),
    launcher = xml_escape(&launcher.to_string_lossy()),
    root_dir = xml_escape(&root_dir.to_string_lossy()),
    home_dir = xml_escape(&home_dir.to_string_lossy()),
    stdout = xml_escape(&log_dir.join("background-runner.out.log").to_string_lossy()),
    stderr = xml_escape(&log_dir.join("background-runner.err.log").to_string_lossy()),
  )
}

fn plist_string_value(contents: &str, key: &str) -> Option<String> {
  let marker = format!("<key>{key}</key>");
  let after_key = contents.split_once(&marker)?.1;
  let after_open = after_key.split_once("<string>")?.1;
  Some(after_open.split_once("</string>")?.0.trim().to_string())
}

#[cfg(test)]
fn legacy_devdiary_background_label(contents: &str, current_label: &str, app_dir: &Path) -> Option<String> {
  let label = plist_string_value(contents, "Label")?;
  if label == current_label || !label.ends_with(".devdiary.background") {
    return None;
  }
  devdiary_background_plist_has_ownership_markers(contents, app_dir).then_some(label)
}

fn devdiary_background_plist_has_ownership_markers(contents: &str, app_dir: &Path) -> bool {
  let has_launcher = contents.contains("devdiary-background-launcher.sh");
  let has_run_arg = contents.contains("<string>run</string>");
  let logs_marker = app_dir.join("logs").to_string_lossy().to_string();
  let writes_devdiary_logs = contents.contains(&logs_marker);
  has_launcher && has_run_arg && writes_devdiary_logs
}

fn remove_registration_if_current_attempt(registration: &Path, source: &Path) -> Result<bool, String> {
  let metadata = match fs::symlink_metadata(registration) {
    Ok(metadata) => metadata,
    Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(false),
    Err(err) => return Err(format!("read LaunchAgent registration metadata failed: {err}")),
  };
  if !metadata.file_type().is_symlink() {
    return Ok(false);
  }
  let target = fs::read_link(registration).map_err(|err| format!("read LaunchAgent registration link failed: {err}"))?;
  if target != source {
    return Ok(false);
  }
  fs::remove_file(registration).map_err(|err| format!("remove failed LaunchAgent registration failed: {err}"))?;
  Ok(true)
}

fn replace_devdiary_registration_link(registration: &Path, source: &Path, label: &str, app_dir: &Path) -> Result<(), String> {
  let _ = snapshot_devdiary_registration(registration, source, label, app_dir)?;
  atomic_replace_registration_link(registration, source)
}

#[cfg(unix)]
fn acquire_monitor_service_lock(app_dir: &Path) -> Result<std::fs::File, String> {
  use std::os::fd::AsRawFd;
  use std::os::unix::fs::OpenOptionsExt;
  let file=std::fs::OpenOptions::new().read(true).write(true).create(true).mode(0o600)
    .custom_flags(libc::O_NOFOLLOW|libc::O_CLOEXEC)
    .open(app_dir.join("codex-monitor-service.lock")).map_err(|_| "monitor service lock unavailable".to_string())?;
  if !file.metadata().map_err(|_| "monitor service lock unavailable".to_string())?.is_file() {return Err("monitor service lock invalid".to_string());}
  if unsafe {libc::flock(file.as_raw_fd(),libc::LOCK_EX|libc::LOCK_NB)} != 0 {return Err("monitor service operation in progress".to_string());}
  Ok(file)
}

fn monitor_watchdog_plist(executable:&Path,home:&Path)->String {
  format!(r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>com.ysjblog.devdiary.monitor-watchdog</string>
  <key>ProgramArguments</key><array><string>{exe}</string><string>--devdiary-watchdog</string></array>
  <key>EnvironmentVariables</key><dict><key>HOME</key><string>{home}</string></dict>
  <key>RunAtLoad</key><true/>
  <key>StartInterval</key>
  <integer>60</integer>
</dict>
</plist>
"#,exe=xml_escape(&executable.to_string_lossy()),home=xml_escape(&home.to_string_lossy()))
}

#[cfg(unix)]
pub fn run_monitor_watchdog() -> i32 {
  use sha2::{Digest,Sha256};
  use std::os::unix::process::CommandExt;
  let run=||->Result<(),String>{
    if env::args().count()!=2{return Err("invalid watchdog arguments".into());}
    let home=env::var_os("HOME").map(PathBuf::from).ok_or("home unavailable")?;
    let account=current_account_home().ok_or("account unavailable")?;validate_home_matches_account(&home,&account)?;
    let uid=current_uid().ok_or("uid unavailable")?;
    let executable=env::current_exe().map_err(|_| "executable unavailable")?;
    let core=resolve_packaged_core_dir_from_executable(&executable).ok_or("packaged core unavailable")?;
    let app=app_data_dir().ok_or("app data unavailable")?;
    let _guard=acquire_monitor_service_lock(&app)?;
    let base=resolve_launch_agent_storage_dir(&app,&core);
    let source=base.join("com.ysjblog.devdiary.background.plist");
    let registration=home.join("Library/LaunchAgents/com.ysjblog.devdiary.background.plist");
    let launcher=base.join("bin/devdiary-background-launcher.sh");let logs=app.join("logs");
    let expected=background_launch_agent_plist("com.ysjblog.devdiary.background",&launcher,&core,&home,&logs);
    let expected_digest=format!("{:x}",Sha256::digest(expected.as_bytes()));
    let node=core.join("node/bin/node");let tsx=core.join("node_modules/tsx/dist/cli.mjs");let script=core.join("src/monitorWatchdog.ts");
    if !is_executable_file(&node)||!tsx.is_file()||!script.is_file(){return Err("watchdog helper unavailable".into());}
    let mut child=Command::new(node).process_group(0).env_clear().env("HOME",&home).env("PATH","/usr/bin:/bin:/usr/sbin:/sbin").env("LC_ALL","C")
      .current_dir(&core).arg(tsx).arg(script).arg(&source).arg(&registration).arg(expected_digest).arg(&uid)
      .stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn().map_err(|_| "watchdog helper failed")?;
    for _ in 0..300 {match child.try_wait(){
      Ok(Some(status)) if status.success()=>{
        if let Ok(Some(token))=handover_helper(&core,&home,"inspect",None) {
          let target=format!("gui/{uid}/com.ysjblog.devdiary.background");
          wait_for_new_worker(&target,&source,&app,&core,&uid,&token)?;
          handover_helper(&core,&home,"finish",Some(&token))?;
        }
        return Ok(());
      },Ok(Some(_))=>return Err("watchdog helper failed".into()),Err(_)=>break,_=>std::thread::sleep(std::time::Duration::from_millis(100))}}
    unsafe{libc::kill(-(child.id() as i32),libc::SIGKILL);};let _=child.wait();Err("watchdog helper timed out".into())
  };
  match run(){Ok(())=>0,Err(_)=>1}
}
#[cfg(not(unix))]
pub fn run_monitor_watchdog()->i32 {1}

fn sanitize_watchdog_status(record:Option<&serde_json::Value>,loaded:bool,now:u64)->serde_json::Value {
  let unknown=||serde_json::json!({"status":"unknown"});
  let Some(value)=record else{return unknown()};
  let Some(at)=value.get("checked_at_ms").and_then(|v|v.as_u64()) else{return unknown()};
  let Some(state)=value.get("status").and_then(|v|v.as_str()) else{return unknown()};
  if !loaded || value.get("version").and_then(|v|v.as_u64())!=Some(1) || at>now || now-at>120_000 || !["checking","ready","recovering","attention"].contains(&state) {return unknown();}
  let reasons=["service_missing","service_disabled","service_identity_unknown","worker_unconfirmed","old_worker_unconfirmed","dispatch_in_progress","recovery_exhausted","recovery_failed","recovery_state_unknown","handover_in_progress","other_service_unconfirmed"];
  let reason=value.get("reason").and_then(|v|v.as_str()).filter(|v|reasons.contains(v));
  serde_json::json!({"status":state,"checked_at_ms":at,"reason":reason})
}

#[tauri::command]
fn monitor_watchdog_status()->serde_json::Value {
  let read=||->Option<serde_json::Value>{
    let home=env::var_os("HOME").map(PathBuf::from)?;let uid=current_uid()?;
    let exe=env::current_exe().ok()?;let core=resolve_packaged_core_dir_from_executable(&exe)?;
    let app=app_data_dir()?;let base=resolve_launch_agent_storage_dir(&app,&core);
    let label="com.ysjblog.devdiary.monitor-watchdog";let source=base.join(format!("{label}.plist"));
    let registration=home.join("Library/LaunchAgents").join(format!("{label}.plist"));
    if !fs::symlink_metadata(&registration).ok()?.file_type().is_symlink() || fs::read_link(&registration).ok()?!=source {return None;}
    let meta=fs::symlink_metadata(&source).ok()?;if !meta.is_file() || meta.len()>65536 || fs::read_to_string(&source).ok()?!=monitor_watchdog_plist(&exe,&home){return None;}
    let domain=format!("gui/{uid}");let target=format!("{domain}/{label}");
    let output=Command::new("/bin/launchctl").env("LC_ALL","C").args(["print",&target]).output().ok()?;
    if !output.status.success() || output.stdout.len()>65536 || !String::from_utf8_lossy(&output.stdout).lines().any(|line|line.trim()==format!("path = {}",source.display())){return None;}
    let disabled=Command::new("/bin/launchctl").env("LC_ALL","C").args(["print-disabled",&domain]).output().ok()?;
    if !disabled.status.success() || disabled.stdout.len()>1_048_576 {return None;}
    let list=String::from_utf8_lossy(&disabled.stdout);let expected=format!("\"{label}\" => disabled");
    if list.lines().any(|line|line.trim()==expected){return None;}
    let path=app.join("codex-monitor-watchdog.json");let metadata=fs::symlink_metadata(&path).ok()?;
    if !metadata.is_file()||metadata.len()>4096{return None;}
    let data=fs::read(&path).ok()?;let record:serde_json::Value=serde_json::from_slice(&data).ok()?;
    let now=std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).ok()?.as_millis();
    Some(sanitize_watchdog_status(Some(&record),true,u64::try_from(now).ok()?))
  };
  read().unwrap_or_else(||sanitize_watchdog_status(None,false,0))
}

#[cfg(unix)]
fn install_monitor_watchdog(core_dir:&Path)->Result<(),String> {
  let home=env::var_os("HOME").map(PathBuf::from).ok_or("home unavailable")?;
  let account=current_account_home().ok_or("account unavailable")?;validate_home_matches_account(&home,&account)?;
  let uid=current_uid().ok_or("uid unavailable")?;let domain=format!("gui/{uid}");
  let executable=env::current_exe().map_err(|_| "executable unavailable")?;
  if resolve_packaged_core_dir_from_executable(&executable).as_deref()!=Some(core_dir) {return Err("packaged watchdog unavailable".into());}
  let app=app_data_dir().ok_or("app data unavailable")?;create_dir_all(&app).map_err(|_| "app data unavailable")?;
  let _guard=acquire_monitor_service_lock(&app)?;
  let label="com.ysjblog.devdiary.monitor-watchdog";let target=format!("{domain}/{label}");
  let base=resolve_launch_agent_storage_dir(&app,core_dir);let source=base.join(format!("{label}.plist"));
  let registration=home.join("Library/LaunchAgents").join(format!("{label}.plist"));
  let contents=monitor_watchdog_plist(&executable,&home);
  match fs::symlink_metadata(&source) {
    Ok(meta) if meta.is_file() && fs::read_to_string(&source).ok().as_deref()==Some(contents.as_str())=>{},
    Ok(_)=>return Err("existing watchdog source differs".into()),
    Err(error) if error.kind()==std::io::ErrorKind::NotFound=>{
      let candidate=prepare_validated_launch_agent_source(&source,&contents,|path|{
        let status=Command::new("/usr/bin/plutil").arg("-lint").arg(path).stdout(Stdio::null()).stderr(Stdio::null()).status().map_err(|_| "watchdog validation failed")?;
        if status.success(){Ok(())}else{Err("watchdog validation failed".into())}
      })?;promote_candidate(&candidate,&source,"watchdog plist")?;
    },
    Err(_)=>return Err("watchdog source unavailable".into()),
  }
  match fs::symlink_metadata(&registration) {
    Ok(meta) if meta.file_type().is_symlink() && fs::read_link(&registration).ok().as_deref()==Some(source.as_path())=>{},
    Ok(_)=>return Err("existing watchdog registration differs".into()),
    Err(error) if error.kind()==std::io::ErrorKind::NotFound=>{
      if let Some(parent)=registration.parent(){create_dir_all(parent).map_err(|_| "watchdog registration unavailable")?;}
      symlink(&source,&registration).map_err(|_| "watchdog registration unavailable")?;
    },
    Err(_)=>return Err("watchdog registration unavailable".into()),
  }
  if launchctl_service_loaded(&target)? {
    let output=Command::new("/bin/launchctl").args(["print",&target]).output().map_err(|_| "watchdog identity unavailable")?;
    let expected=format!("path = {}",source.display());
    if !output.status.success() || !String::from_utf8_lossy(&output.stdout).lines().any(|line|line.trim()==expected) {return Err("loaded watchdog identity differs".into());}
    return Ok(());
  }
  run_launchctl(&["bootstrap",&domain,&registration.to_string_lossy()],"watchdog bootstrap")?;
  if !launchctl_service_loaded(&target)? {return Err("watchdog did not load".into());}
  Ok(())
}

fn ensure_monitor_with<I,K>(install:I,kickstart:K)->Result<(),String>
where I:FnOnce()->Result<(),String>,K:FnOnce()->Result<(),String>{install()?;kickstart()}
fn kickstart_monitor_watchdog()->Result<(),String>{
 let uid=current_uid().ok_or("watchdog uid unavailable")?;
 let target=format!("gui/{uid}/com.ysjblog.devdiary.monitor-watchdog");
 let mut child=Command::new("/bin/launchctl").args(["kickstart",&target]).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn().map_err(|_| "watchdog check unavailable")?;
 for _ in 0..30 {match child.try_wait(){Ok(Some(status)) if status.success()=>return Ok(()),Ok(Some(_))=>return Err("watchdog check failed".into()),Err(_)=>break,_=>std::thread::sleep(std::time::Duration::from_millis(100))}}
 let _=child.kill();let _=child.wait();Err("watchdog check timed out".into())
}
#[tauri::command]
async fn ensure_monitor_watchdog()->Result<(),String>{
 tauri::async_runtime::spawn_blocking(||{
   let exe=env::current_exe().map_err(|_| "watchdog unavailable")?;
   let core=resolve_packaged_core_dir_from_executable(&exe).ok_or("watchdog unavailable")?;
   ensure_monitor_with(||install_monitor_watchdog(&core),kickstart_monitor_watchdog)
 }).await.map_err(|_| "watchdog unavailable".to_string())?
}

fn select_service_workers(output:&str,uid:&str,service_pid:u32)->Result<Vec<u32>,String> {
  let mut found=Vec::new();
  for line in output.lines(){
    let mut fields=line.split_whitespace();let Some(user)=fields.next() else{continue};let Some(pid)=fields.next() else{return Err("worker inventory invalid".into())};let Some(ppid)=fields.next() else{return Err("worker inventory invalid".into())};
    let args=fields.collect::<Vec<_>>().join(" ");
    if user!=uid || !args.split_whitespace().any(|part|part=="src/backgroundRunner.ts"){continue;}
    let pid=pid.parse::<u32>().map_err(|_| "worker inventory invalid")?;let ppid=ppid.parse::<u32>().map_err(|_| "worker inventory invalid")?;
    if pid!=service_pid && ppid!=service_pid{return Err("another background worker is active".into());}
    found.push(pid);
  }
  if !found.contains(&service_pid) || found.len()<2{return Err("background worker identity unverified".into());}
  found.sort_unstable();found.dedup();Ok(found)
}

fn process_field(pid:u32,field:&str)->Result<String,String> {
  let output=Command::new("/bin/ps").env("LC_ALL","C").args(["-ww","-p",&pid.to_string(),"-o",field]).output().map_err(|_| "process identity unavailable")?;
  if !output.status.success() || output.stdout.len()>4096{return Err("process identity unavailable".into());}
  let value=String::from_utf8_lossy(&output.stdout).trim().to_string();if value.is_empty()||value.contains('\n'){return Err("process identity unavailable".into());}Ok(value)
}
fn loaded_service_pid_and_source(target:&str,source:&Path)->Result<u32,String> {
  let output=Command::new("/bin/launchctl").env("LC_ALL","C").args(["print",target]).output().map_err(|_| "service identity unavailable")?;
  if !output.status.success()||output.stdout.len()>65536{return Err("service identity unavailable".into());}
  let output=String::from_utf8_lossy(&output.stdout);
  let paths:Vec<_>=output.lines().filter_map(|line|line.trim().strip_prefix("path = ")).collect();
  let pids:Vec<_>=output.lines().filter_map(|line|line.trim().strip_prefix("pid = ")).collect();
  if paths.len()!=1||paths[0]!=source.to_string_lossy()||pids.len()!=1{return Err("service identity differs".into());}
  pids[0].parse::<u32>().ok().filter(|pid|*pid>0).ok_or("service pid unavailable".into())
}
fn existing_service_workers(uid:&str,pid:u32)->Result<Vec<u32>,String> {
  let output=Command::new("/bin/ps").args(["-axww","-o","uid=","-o","pid=","-o","ppid=","-o","args="]).output().map_err(|_| "worker inventory unavailable")?;
  if !output.status.success()||output.stdout.len()>1_048_576{return Err("worker inventory unavailable".into());}
  select_service_workers(&String::from_utf8_lossy(&output.stdout),uid,pid)
}
fn handover_helper(core:&Path,home:&Path,mode:&str,token:Option<&str>)->Result<Option<String>,String> {
  if !matches!((mode,token),("begin",None)|("inspect",None)|("finish",Some(_))){return Err("invalid handover arguments".into());}
  if let Some(value)=token {if value.len()!=32||!value.bytes().all(|c|c.is_ascii_digit()||(b'a'..=b'f').contains(&c)){return Err("invalid handover token".into());}}
  let node=core.join("node/bin/node");let tsx=core.join("node_modules/tsx/dist/cli.mjs");let script=core.join("src/monitorHandover.ts");
  if !is_executable_file(&node)||!tsx.is_file()||!script.is_file(){return Err("handover helper unavailable".into());}
  let mut command=Command::new(node);command.process_group(0).env_clear().env("HOME",home).env("PATH","/usr/bin:/bin:/usr/sbin:/sbin").current_dir(core).arg(tsx).arg(script).arg(mode).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null());
  if let Some(value)=token{command.arg(value);}
  let mut child=command.spawn().map_err(|_| "handover helper unavailable")?;
  for _ in 0..100 {
    match child.try_wait(){
      Ok(Some(status))=>{
        if !status.success(){return Err("handover helper failed".into());}
        let mut output=Vec::new();child.stdout.take().ok_or("handover output unavailable")?.take(129).read_to_end(&mut output).map_err(|_| "handover output unavailable")?;
        if output.len()>128{return Err("handover output invalid".into());}
        if mode=="finish" {if !output.is_empty(){return Err("handover output invalid".into());}return Ok(None);}
        let value=std::str::from_utf8(&output).map_err(|_| "handover output invalid")?.trim();
        if value.len()!=32||!value.bytes().all(|c|c.is_ascii_digit()||(b'a'..=b'f').contains(&c)){return Err("handover output invalid".into());}
        return Ok(Some(value.to_string()));
      },Err(_)=>break,_=>std::thread::sleep(std::time::Duration::from_millis(100)),
    }
  }
  unsafe{libc::kill(-(child.id() as i32),libc::SIGKILL);};let _=child.wait();Err("handover helper timed out".into())
}
fn activate_resume_inventory(core:&Path,home:&Path,token:&str)->Result<(),String>{
  if token.len()!=32||!token.bytes().all(|c|c.is_ascii_digit()||(b'a'..=b'f').contains(&c)){return Err("invalid inventory token".into());}
  let node=core.join("node/bin/node");let tsx=core.join("node_modules/tsx/dist/cli.mjs");let script=core.join("src/monitorInventory.ts");
  if !is_executable_file(&node)||!tsx.is_file()||!script.is_file(){return Err("inventory helper unavailable".into());}
  let mut cmd=Command::new(node);cmd.process_group(0).env_clear().env("HOME",home).env("PATH","/usr/bin:/bin:/usr/sbin:/sbin").current_dir(core).arg(tsx).arg(script).arg(token).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
  let mut child=cmd.spawn().map_err(|_| "inventory helper unavailable")?;
  for _ in 0..400 {
    match child.try_wait() {Ok(Some(status))=>return if status.success(){Ok(())}else{Err("inventory unavailable".into())},Ok(None)=>std::thread::sleep(std::time::Duration::from_millis(100)),Err(_)=>break}
  }
  unsafe{libc::kill(-(child.id() as i32),libc::SIGKILL);};let _=child.wait();Err("inventory helper timed out".into())
}
fn wait_worker_exit(pids:&[u32])->Result<(),String> {
  for _ in 0..150 {
    let absent=pids.iter().all(|pid|{
      let result=unsafe{libc::kill(*pid as libc::pid_t,0)};
      result!=0 && std::io::Error::last_os_error().raw_os_error()==Some(libc::ESRCH)
    });
    if absent{return Ok(());}std::thread::sleep(std::time::Duration::from_millis(100));
  }
  Err("old background worker did not stop".into())
}

fn compatible_core_contract(value: &serde_json::Value) -> bool {
  value.get("service").and_then(|v| v.as_str()) == Some("devdiary-core")
    && value.get("api_contract_version").and_then(|v| v.as_u64()) == Some(9)
}

fn verify_own_core(app:&Path,core:&Path,uid:&str,launcher_pid:u32)->Result<(),String> {
  let manifest=app.join("core-runtime.json");let meta=fs::symlink_metadata(&manifest).map_err(|_| "core runtime unavailable")?;
  if !meta.is_file()||meta.len()>65536{return Err("core runtime unverified".into());}
  let value:serde_json::Value=serde_json::from_slice(&fs::read(&manifest).map_err(|_| "core runtime unavailable")?).map_err(|_| "core runtime invalid")?;
  if !compatible_core_contract(&value){return Err("core runtime incompatible".into());}
  let pid=value.pointer("/runtime/pid").and_then(|v|v.as_u64()).and_then(|v|u32::try_from(v).ok()).filter(|v|*v>0).ok_or("core runtime pid missing")?;
  if unsafe{libc::getpgid(pid as libc::pid_t)}!=launcher_pid as libc::pid_t{return Err("core belongs to another app".into());}
  if fs::canonicalize(process_field(pid,"comm=")?).map_err(|_| "core executable unavailable")?!=fs::canonicalize(core.join("node/bin/node")).map_err(|_| "core executable unavailable")?{return Err("core executable differs".into());}
  let output=Command::new("/bin/ps").args(["-axww","-o","uid=","-o","pid=","-o","pgid=","-o","args="]).output().map_err(|_| "core inventory unavailable")?;
  if !output.status.success()||output.stdout.len()>1_048_576{return Err("core inventory unavailable".into());}
  for line in String::from_utf8_lossy(&output.stdout).lines(){
    let mut fields=line.split_whitespace();let Some(user)=fields.next() else{continue};let Some(_pid)=fields.next() else{return Err("core inventory invalid".into())};let Some(group)=fields.next() else{return Err("core inventory invalid".into())};
    let args=fields.collect::<Vec<_>>().join(" ");
    if user==uid&&args.to_ascii_lowercase().contains(".app/contents/resources/core/")&&args.split_whitespace().any(|part|part=="src/index.ts")&&group.parse::<u32>().ok()!=Some(launcher_pid){return Err("another core is active".into());}
  }
  Ok(())
}
fn wait_for_own_core(app:&Path,core:&Path,uid:&str,launcher_pid:u32)->Result<(),String>{
  for _ in 0..80 {if verify_own_core(app,core,uid,launcher_pid).is_ok(){return Ok(());}std::thread::sleep(std::time::Duration::from_millis(100));}
  Err("current core could not be verified".into())
}

fn readiness_matches(value:&serde_json::Value,token:&str,pid:u32,start:&str,database:&str)->bool {
  use sha2::{Digest,Sha256};
  let hash=|input:&str|format!("{:x}",Sha256::digest(input.as_bytes()));
  value.get("version").and_then(|v|v.as_u64())==Some(1)
    &&value.get("token").and_then(|v|v.as_str())==Some(token)
    &&value.get("pid").and_then(|v|v.as_u64())==Some(pid as u64)
    &&value.get("start").and_then(|v|v.as_str())==Some(hash(start).as_str())
    &&value.get("database").and_then(|v|v.as_str())==Some(hash(database).as_str())
}
fn wait_for_new_worker(target:&str,source:&Path,app:&Path,core:&Path,uid:&str,token:&str)->Result<(),String>{
  let ready=app.join("codex-monitor-ready.json");
  for _ in 0..100 {
    let check=||->Result<(),String>{
      let service_pid=loaded_service_pid_and_source(target,source)?;
      let meta=fs::symlink_metadata(&ready).map_err(|_| "worker readiness unavailable")?;
      if !meta.is_file()||meta.len()>4096{return Err("worker readiness invalid".into());}
      let value:serde_json::Value=serde_json::from_slice(&fs::read(&ready).map_err(|_| "worker readiness unavailable")?).map_err(|_| "worker readiness invalid")?;
      let pid=value.get("pid").and_then(|v|v.as_u64()).and_then(|v|u32::try_from(v).ok()).ok_or("worker pid unavailable")?;
      if process_field(pid,"ppid=")?.parse::<u32>().ok()!=Some(service_pid){return Err("worker parent differs".into());}
      if process_field(pid,"uid=")?!=uid{return Err("worker uid differs".into());}
      if fs::canonicalize(process_field(pid,"comm=")?).map_err(|_| "worker executable unavailable")?!=fs::canonicalize(core.join("node/bin/node")).map_err(|_| "worker executable unavailable")?{return Err("worker executable differs".into());}
      let args=process_field(pid,"args=")?;if !args.split_whitespace().any(|part|part=="src/backgroundRunner.ts"){return Err("worker arguments differ".into());}
      let start=process_field(pid,"lstart=")?;let database=app.join("DevDiary.sqlite");
      if !readiness_matches(&value,token,pid,&start,&database.to_string_lossy()){return Err("worker readiness differs".into());}
      if loaded_service_pid_and_source(target,source)?!=service_pid||process_field(pid,"lstart=")?!=start{return Err("worker changed during readiness check".into());}
      Ok(())
    };
    if check().is_ok(){return Ok(());}std::thread::sleep(std::time::Duration::from_millis(100));
  }
  Err("replacement worker readiness unconfirmed".into())
}

fn prepare_fenced_stop<F,S,D>(begin:F,stop:S,drain:D)->Result<String,String>
where F:FnOnce()->Result<String,String>,S:FnOnce()->Result<(),String>,D:FnOnce()->Result<(),String>{
 let token=begin()?;stop()?;drain()?;Ok(token)
}
fn any_background_worker(uid:&str)->Result<bool,String>{
 let output=Command::new("/bin/ps").args(["-axww","-o","uid=","-o","args="]).output().map_err(|_| "worker inventory unavailable")?;
 if !output.status.success()||output.stdout.len()>1_048_576{return Err("worker inventory unavailable".into());}
 for line in String::from_utf8_lossy(&output.stdout).lines(){let mut parts=line.split_whitespace();let Some(user)=parts.next() else{continue};if user==uid&&parts.any(|part|part=="src/backgroundRunner.ts"){return Ok(true);}}
 Ok(false)
}
fn no_other_background_jobs(domain:&str,current:&str)->Result<(),String>{
 let output=Command::new("/bin/launchctl").args(["list"]).output().map_err(|_| "service inventory unavailable")?;
 if !output.status.success()||output.stdout.len()>1_048_576{return Err("service inventory unavailable".into());}
 for line in String::from_utf8_lossy(&output.stdout).lines(){
  let Some(label)=line.split_whitespace().last() else{continue};
  if label!=current&&label.ends_with(".devdiary.background")&&launchctl_service_loaded(&format!("{domain}/{label}"))? {return Err("another background service is loaded".into());}
 }
 Ok(())
}

fn rollback_heartbeat_matches(value:&serde_json::Value,pid:u32,start:&str,database:&str,since:u64,now:u64)->bool {
  use sha2::{Digest,Sha256};
  let hash=format!("{:x}",Sha256::digest(database.as_bytes()));
  let Some(at)=value.get("at").and_then(|v|v.as_u64()) else{return false};
  let version=value.get("version").and_then(|v|v.as_u64());
  let valid_version=version==Some(1)||(version==Some(2)&&value.get("start").and_then(|v|v.as_str())==Some(format!("{:x}",Sha256::digest(start.as_bytes())).as_str()));
  valid_version &&value.get("pid").and_then(|v|v.as_u64())==Some(pid as u64)
    &&value.get("db").and_then(|v|v.as_str())==Some(hash.as_str())
    &&at>=since&&at<=now&&now-at<=180_000
}
fn now_millis()->Result<u64,String>{
  u64::try_from(std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_err(|_| "clock unavailable")?.as_millis()).map_err(|_| "clock unavailable".into())
}
fn wait_for_restored_worker(target:&str,source:&Path,app:&Path,core:&Path,uid:&str,since:u64)->Result<(),String>{
  let heartbeat=app.join("codex-resume-heartbeat.json");
  for _ in 0..300 {
    let check=||->Result<(),String>{
      let service_pid=loaded_service_pid_and_source(target,source)?;
      let workers=existing_service_workers(uid,service_pid)?;
      let meta=fs::symlink_metadata(&heartbeat).map_err(|_| "restored worker heartbeat unavailable")?;
      if !meta.is_file()||meta.len()>4096{return Err("restored worker heartbeat invalid".into());}
      let value:serde_json::Value=serde_json::from_slice(&fs::read(&heartbeat).map_err(|_| "restored worker heartbeat unavailable")?).map_err(|_| "restored worker heartbeat invalid")?;
      let pid=value.get("pid").and_then(|v|v.as_u64()).and_then(|v|u32::try_from(v).ok()).ok_or("restored worker pid unavailable")?;
      if pid==service_pid||!workers.contains(&pid)||process_field(pid,"ppid=")?.parse::<u32>().ok()!=Some(service_pid)||process_field(pid,"uid=")?!=uid{return Err("restored worker identity differs".into());}
      if fs::canonicalize(process_field(pid,"comm=")?).map_err(|_| "worker executable unavailable")?!=fs::canonicalize(core.join("node/bin/node")).map_err(|_| "worker executable unavailable")?{return Err("worker executable differs".into());}
      let start=process_field(pid,"lstart=")?;let db=app.join("DevDiary.sqlite");
      if !rollback_heartbeat_matches(&value,pid,&start,&db.to_string_lossy(),since,now_millis()?){return Err("restored worker not ready".into());}
      if loaded_service_pid_and_source(target,source)?!=service_pid||process_field(pid,"lstart=")?!=start{return Err("restored worker changed".into());}
      Ok(())
    };
    if check().is_ok(){return Ok(());}std::thread::sleep(std::time::Duration::from_millis(100));
  }
  Err("restored worker readiness unconfirmed".into())
}

fn finish_restored_handover(core:&Path,home:&Path,app:&Path,uid:&str,domain:&str,target:&str,source:&Path,launcher_pid:u32,token:&str,since:u64)->Result<(),String>{
  wait_for_restored_worker(target,source,app,core,uid,since)?;
  no_other_background_jobs(domain,"com.ysjblog.devdiary.background")?;
  verify_own_core(app,core,uid,launcher_pid)?;
  handover_helper(core,home,"finish",Some(token))?;Ok(())
}

fn install_background_launch_agent(core_dir: &Path, core_launcher_pid:u32) -> Result<(), String> {
  let label = "com.ysjblog.devdiary.background";
  let app_dir = app_data_dir().ok_or_else(|| "HOME is unavailable for LaunchAgent install".to_string())?;
  let home = env::var_os("HOME").map(PathBuf::from).ok_or_else(|| "HOME is unavailable for LaunchAgent install".to_string())?;
  let uid = current_uid().ok_or_else(|| "could not resolve current uid".to_string())?;
  let account_home = current_account_home().ok_or_else(|| "could not resolve current account HOME".to_string())?;
  validate_home_matches_account(&home, &account_home)?;
  let domain = format!("gui/{uid}");
  let link_dir = home.join("Library").join("LaunchAgents");
  let plist_path = link_dir.join(format!("{label}.plist"));
  let log_dir = app_dir.join("logs");

  create_dir_all(&log_dir).map_err(|err| format!("create log dir failed: {err}"))?;
  wait_for_own_core(&app_dir,core_dir,&uid,core_launcher_pid)?;
  #[cfg(unix)]
  let _service_lock = acquire_monitor_service_lock(&app_dir)?;
  let base_dir = resolve_launch_agent_storage_dir(&app_dir, core_dir);
  let launcher = base_dir.join("bin").join("devdiary-background-launcher.sh");
  let source_plist_path = base_dir.join(format!("{label}.plist"));
  let launcher_contents = background_launcher_script(core_dir, &app_dir);
  let launcher_candidate = stage_executable_file(&launcher, &launcher_contents)?;
  let source_contents = background_launch_agent_plist(label, &launcher, core_dir, &home, &log_dir);
  let source_candidate = prepare_validated_launch_agent_source(&source_plist_path, &source_contents, |candidate_path| {
    let lint = Command::new("/usr/bin/plutil")
      .arg("-lint")
      .arg(candidate_path)
      .status()
      .map_err(|err| format!("plutil failed to start: {err}"))?;
    lint
      .success()
      .then_some(())
      .ok_or_else(|| "LaunchAgent plist failed plutil validation".to_string())
  });
  let source_candidate = match source_candidate {
    Ok(candidate) => candidate,
    Err(err) => {
      let _ = fs::remove_file(&launcher_candidate);
      return Err(err);
    }
  };
  let result = (|| {
    let launcher_snapshot = snapshot_file(&launcher, "background launcher")?;
    let source_snapshot = snapshot_file(&source_plist_path, "LaunchAgent source plist")?;
    let registration_snapshot = snapshot_devdiary_registration(&plist_path, &source_plist_path, label, &app_dir)?;
    let target = format!("{domain}/{label}");
    let was_loaded = launchctl_service_loaded(&target)?;

    no_other_background_jobs(&domain,label)?;
    verify_own_core(&app_dir,core_dir,&uid,core_launcher_pid)?;
    let existing_fence=handover_helper(core_dir,&home,"inspect",None).ok().flatten();
    let fence_token=if was_loaded {
      let service_pid=loaded_service_pid_and_source(&target,&source_plist_path)?;
      let workers=existing_service_workers(&uid,service_pid)?;
      prepare_fenced_stop(
        ||match existing_fence.clone(){Some(token)=>Ok(token),None=>handover_helper(core_dir,&home,"begin",None)?.ok_or("handover token unavailable".to_string())},
        ||{run_launchctl(&["bootout",&target],"bootout")?;wait_for_launchctl_unload(&target)},
        ||{wait_worker_exit(&workers)?;if any_background_worker(&uid)? {return Err("another worker remains".into());}Ok(())},
      )?
    } else {
      if any_background_worker(&uid)? {return Err("background worker is still running".into());}
      match existing_fence {Some(token)=>token,None=>handover_helper(core_dir,&home,"begin",None)?.ok_or("handover token unavailable".to_string())?}
    };

    if let Err(err) = promote_candidate(&launcher_candidate, &launcher, "background launcher") {
      let since=now_millis().unwrap_or(u64::MAX);
      match restore_previous_loaded_service(&domain, &target, &plist_path, was_loaded) {
        Ok(()) if was_loaded=>if let Err(error)=finish_restored_handover(core_dir,&home,&app_dir,&uid,&domain,&target,&source_plist_path,core_launcher_pid,&fence_token,since){append_core_log(&format!("DevDiary handover remains paused: {error}"));},
        Err(error)=>append_core_log(&format!("DevDiary LaunchAgent recovery failed: {error}")),_=>{},
      }
      return Err(err);
    }
    if let Err(err) = promote_candidate(&source_candidate, &source_plist_path, "LaunchAgent source plist") {
      if let Err(restore_err) = restore_promoted_file(&launcher, &launcher_contents, &launcher_snapshot, "background launcher") {
        append_core_log(&format!("DevDiary launcher rollback failed: {restore_err}"));
      }
      let since=now_millis().unwrap_or(u64::MAX);
      match restore_previous_loaded_service(&domain, &target, &plist_path, was_loaded) {
        Ok(()) if was_loaded=>if let Err(error)=finish_restored_handover(core_dir,&home,&app_dir,&uid,&domain,&target,&source_plist_path,core_launcher_pid,&fence_token,since){append_core_log(&format!("DevDiary handover remains paused: {error}"));},
        Err(error)=>append_core_log(&format!("DevDiary LaunchAgent recovery failed: {error}")),_=>{},
      }
      return Err(err);
    }

    if let Err(err) = replace_devdiary_registration_link(&plist_path, &source_plist_path, label, &app_dir) {
      let since=now_millis().unwrap_or(u64::MAX);
      match rollback_launch_agent_attempt(
        &domain, &target, &plist_path, &source_plist_path, &registration_snapshot, false,
        &launcher, &launcher_contents, &launcher_snapshot, &source_plist_path, &source_contents, &source_snapshot, was_loaded,
      ) {
        Ok(()) if was_loaded=>if let Err(error)=finish_restored_handover(core_dir,&home,&app_dir,&uid,&domain,&target,&source_plist_path,core_launcher_pid,&fence_token,since){append_core_log(&format!("DevDiary handover remains paused: {error}"));},
        Err(error)=>append_core_log(&format!("DevDiary LaunchAgent recovery failed: {error}")),_=>{},
      }
      return Err(err);
    }

    if let Err(error)=activate_resume_inventory(core_dir,&home,&fence_token){append_core_log(&format!("Pre-registration inventory unavailable: {error}"));}
    let registration_arg = plist_path.to_string_lossy().into_owned();
    let install_result = (|| {
      run_launchctl(&["bootstrap", &domain, &registration_arg], "bootstrap")?;
      run_launchctl(&["enable", &target], "enable")?;
      run_launchctl(&["kickstart", &target], "kickstart")?;
      if !launchctl_service_loaded(&target)? {
        return Err("background service was not loaded after bootstrap".to_string());
      }
      wait_for_new_worker(&target,&source_plist_path,&app_dir,core_dir,&uid,&fence_token)?;
      no_other_background_jobs(&domain,label)?;
      let new_service_pid=loaded_service_pid_and_source(&target,&source_plist_path)?;
      existing_service_workers(&uid,new_service_pid)?;
      verify_own_core(&app_dir,core_dir,&uid,core_launcher_pid)?;
      handover_helper(core_dir,&home,"finish",Some(&fence_token))?;
      Ok(())
    })();
    if let Err(err) = install_result {
      let since=now_millis().unwrap_or(u64::MAX);
      match rollback_launch_agent_attempt(
        &domain, &target, &plist_path, &source_plist_path, &registration_snapshot, true,
        &launcher, &launcher_contents, &launcher_snapshot, &source_plist_path, &source_contents, &source_snapshot, was_loaded,
      ) {
        Ok(()) if was_loaded=>if let Err(error)=finish_restored_handover(core_dir,&home,&app_dir,&uid,&domain,&target,&source_plist_path,core_launcher_pid,&fence_token,since){append_core_log(&format!("DevDiary handover remains paused: {error}"));},
        Err(error)=>append_core_log(&format!("DevDiary LaunchAgent recovery failed: {error}")),_=>{},
      }
      return Err(err);
    }

    Ok(())
  })();
  let _ = fs::remove_file(&launcher_candidate);
  let _ = fs::remove_file(&source_candidate);
  result?;

  append_core_log(&format!(
    "Installed DevDiary background LaunchAgent at {} -> {}",
    plist_path.display(),
    source_plist_path.display()
  ));
  Ok(())
}

fn spawn_core<R: tauri::Runtime>(app: &tauri::App<R>) -> Option<Child> {
  let core_dir = resolve_core_dir(app)?;
  let port = env::var("DEVDIARY_PORT").unwrap_or_else(|_| "4317".to_string());
  let launch_path = core_launch_path();
  let node_bin = match resolve_core_node(&core_dir) {
    Some(path) => path,
    None => {
      append_core_log("DevDiary Core could not start: no executable Node.js runtime was found.");
      return None;
    }
  };
  let mut command = Command::new("/bin/zsh");
  command.process_group(0);
  command.env_clear();
  for key in ["HOME", "TMPDIR", "USER", "LOGNAME", "LANG", "LC_ALL", "LC_CTYPE"] {
    if let Ok(value) = env::var(key) {
      command.env(key, value);
    }
  }
  command
    .current_dir(&core_dir)
    .env("DEVDIARY_PORT", port)
    .env("DEVDIARY_APP_RUNTIME", "tauri")
    .env("DEVDIARY_TAURI_PARENT_PID", std::process::id().to_string())
    .env("PATH", &launch_path)
    .arg("-lc")
    .arg(format!("parent=\"$DEVDIARY_TAURI_PARENT_PID\"; {} ./node_modules/tsx/dist/cli.mjs src/index.ts & child=$!; trap 'kill \"$child\" 2>/dev/null' INT TERM EXIT; while kill -0 \"$parent\" 2>/dev/null; do kill -0 \"$child\" 2>/dev/null || {{ wait \"$child\"; exit $?; }}; sleep 1; done; kill \"$child\" 2>/dev/null; wait \"$child\" 2>/dev/null", shell_quote(&node_bin)))
    .stdin(Stdio::null());

  if let Some(mut log_file) = open_core_log() {
    let _ = writeln!(
      log_file,
      "\n--- launching DevDiary Core from Tauri (node={}, core={}) ---",
      node_bin.display(),
      core_dir.display()
    );
    if let Ok(stdout_file) = log_file.try_clone() {
      command.stdout(Stdio::from(stdout_file));
    }
    command.stderr(Stdio::from(log_file));
  } else {
    command.stdout(Stdio::null()).stderr(Stdio::null());
  }

  let child = command.spawn();

  match child {
    Ok(child) => Some(child),
    Err(err) => {
      eprintln!("DevDiary Core failed to start from Tauri shell: {err}");
      None
    }
  }
}

#[tauri::command]
fn open_project_folder(path: String) -> Result<(), String> {
  if path.contains('\0') {
    return Err("路徑包含無效字元。".to_string());
  }
  let target = PathBuf::from(path.trim());
  if !target.is_absolute() {
    return Err("只能開啟 macOS 絕對路徑。".to_string());
  }
  if !target.is_dir() {
    return Err("專案資料夾不存在或不是資料夾。".to_string());
  }
  let status = Command::new("/usr/bin/open")
    .arg(&target)
    .status()
    .map_err(|_| "無法啟動 Finder。".to_string())?;
  if status.success() {
    Ok(())
  } else {
    Err("Finder 無法開啟這個資料夾。".to_string())
  }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
  tauri::Builder::default()
    .plugin(tauri_plugin_dialog::init())
    .invoke_handler(tauri::generate_handler![open_project_folder, resolve_core_api_origin, monitor_watchdog_status, ensure_monitor_watchdog])
    .manage(CoreProcess(Mutex::new(None)))
    .setup(|app| {
      if cfg!(debug_assertions) {
        app.handle().plugin(
          tauri_plugin_log::Builder::default()
            .level(log::LevelFilter::Info)
            .build(),
        )?;
      }
      let core_started = if let Some(child) = spawn_core(app) {
        let core_launcher_pid=child.id();
        let state = app.state::<CoreProcess>();
        if let Ok(mut guard) = state.0.lock() {
          *guard = Some(child);
        };
        Some(core_launcher_pid)
      } else {
        None
      };
      if let Some(core_launcher_pid)=core_started {
        if let Some(core_dir) = resolve_core_dir(app) {
          if let Err(err) = install_background_launch_agent(&core_dir, core_launcher_pid) {
            append_core_log(&format!("DevDiary background LaunchAgent install failed: {err}"));
            let retry_core=core_dir.clone();
            std::thread::spawn(move || {
              for _ in 0..3 {
                std::thread::sleep(std::time::Duration::from_secs(20));
                if !is_pid_alive(core_launcher_pid as i64) {break;}
                match install_background_launch_agent(&retry_core,core_launcher_pid) {
                  Ok(())=>break,
                  Err(error)=>append_core_log(&format!("DevDiary background LaunchAgent retry failed: {error}")),
                }
              }
            });
          }
          #[cfg(unix)]
          if let Err(err) = install_monitor_watchdog(&core_dir) {
            append_core_log(&format!("DevDiary monitor watchdog install failed: {err}"));
          }
        }
      } else {
        append_core_log("Skipped DevDiary background LaunchAgent install because Core did not start.");
      }
      if let Some(window) = app.get_webview_window("main") {
        let app_handle = app.handle().clone();
        window.on_window_event(move |event| {
          if matches!(event, WindowEvent::CloseRequested { .. } | WindowEvent::Destroyed) {
            app_handle.state::<CoreProcess>().terminate();
          }
        });
      }
      Ok(())
    })
    .run(tauri::generate_context!())
    .expect("error while running tauri application");
}

#[cfg(test)]
mod tests {
  #[test]
  fn core_contract_accepts_9_and_rejects_8() {
    assert!(super::compatible_core_contract(&serde_json::json!({"service": "devdiary-core", "api_contract_version": 9})));
    assert!(!super::compatible_core_contract(&serde_json::json!({"service": "devdiary-core", "api_contract_version": 8})));
  }

  use super::{
    background_launch_agent_plist, background_launcher_script, fallback_core_api_origin_from_port, first_executable_node,
    launch_agent_storage_dir, launchctl_loaded_from_print_output, legacy_devdiary_background_label,
    remove_registration_if_current_attempt, prepare_validated_launch_agent_source, promote_candidate,
    replace_devdiary_registration_link, resolve_core_api_origin_from_manifest, resolve_launch_agent_storage_dir,
    resolve_packaged_core_dir_from_executable, restore_devdiary_registration, snapshot_devdiary_registration,
    stage_executable_file, validate_home_matches_account,
  };
  use std::{fs, os::unix::fs::{symlink, PermissionsExt}, path::{Path, PathBuf}, process::Command, sync::atomic::{AtomicU64, Ordering}, time::{SystemTime, UNIX_EPOCH}};

  static TEMP_SEQUENCE: AtomicU64 = AtomicU64::new(0);

  fn temporary_executable(name: &str) -> (PathBuf, PathBuf) {
    let unique = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
    let sequence = TEMP_SEQUENCE.fetch_add(1, Ordering::Relaxed);
    let directory = std::env::temp_dir().join(format!("devdiary-node-test-{unique}-{sequence}"));
    fs::create_dir_all(&directory).unwrap();
    let executable = directory.join(name);
    fs::write(&executable, "#!/bin/sh\nexit 0\n").unwrap();
    fs::set_permissions(&executable, fs::Permissions::from_mode(0o755)).unwrap();
    (directory, executable)
  }

  #[test]
  fn launch_agent_files_stay_in_application_support() {
    let app_data_dir = Path::new("/Users/tester/Library/Application Support/DevDiary");
    assert_eq!(
      launch_agent_storage_dir(app_data_dir),
      Path::new("/Users/tester/Library/Application Support/DevDiary/LaunchAgents")
    );
  }

  #[test]
  fn packaged_launch_agent_files_use_local_app_sibling_while_development_uses_application_support() {
    let app_data_dir = Path::new("/Users/tester/Library/Application Support/DevDiary");
    let core_dir = Path::new("/Applications/DevDiary.app/Contents/Resources/core");
    assert_eq!(
      resolve_launch_agent_storage_dir(app_data_dir, core_dir),
      Path::new("/Applications/.DevDiaryLaunchAgents")
    );
    assert_eq!(
      resolve_launch_agent_storage_dir(app_data_dir, Path::new("/tmp/devdiary/core")),
      Path::new("/Users/tester/Library/Application Support/DevDiary/LaunchAgents")
    );
  }

  #[test]
  fn packaged_core_lookup_falls_back_to_the_executable_bundle_when_resource_resolution_is_unavailable() {
    let unique = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
    let directory = std::env::temp_dir().join(format!("devdiary-bundle-core-{unique}"));
    let app = directory.join("DevDiary.app");
    let core = app.join("Contents/Resources/core");
    let executable = app.join("Contents/MacOS/app");
    fs::create_dir_all(core.join("src")).unwrap();
    fs::create_dir_all(core.join("node_modules/tsx/dist")).unwrap();
    fs::create_dir_all(executable.parent().unwrap()).unwrap();
    fs::write(core.join("package.json"), "{}").unwrap();
    fs::write(core.join("src/index.ts"), "").unwrap();
    fs::write(core.join("node_modules/tsx/dist/cli.mjs"), "").unwrap();
    fs::write(&executable, "").unwrap();

    assert_eq!(resolve_packaged_core_dir_from_executable(&executable), Some(core.clone()));
    fs::remove_dir_all(directory).unwrap();
  }

  #[test]
  fn registration_recovery_checks_install_before_kickstart() {
    use std::cell::Cell;
    let invoked=Cell::new(false);
    let result=super::ensure_monitor_with(||Err("unavailable".into()),||{invoked.set(true);Ok(())});
    assert!(result.is_err());assert!(!invoked.get());
    assert!(super::ensure_monitor_with(||Ok(()),||{invoked.set(true);Ok(())}).is_ok());assert!(invoked.get());
  }

  #[test]
  fn watchdog_status_rejects_missing_stale_and_unloaded_evidence() {
    let record=serde_json::json!({"version":1,"status":"ready","checked_at_ms":1000});
    assert_eq!(super::sanitize_watchdog_status(Some(&record),true,1001)["status"],"ready");
    assert_eq!(super::sanitize_watchdog_status(Some(&record),false,1001)["status"],"unknown");
    assert_eq!(super::sanitize_watchdog_status(Some(&record),true,121001)["status"],"unknown");
    assert_eq!(super::sanitize_watchdog_status(None,true,1001)["status"],"unknown");
  }

  #[test]
  fn watchdog_plist_uses_only_fixed_executable_and_periodic_launch() {
    let exe=std::path::Path::new("/Applications/DevDiary.app/Contents/MacOS/app");
    let home=std::path::Path::new("/Users/tester");
    let plist=super::monitor_watchdog_plist(exe,home);
    assert!(plist.contains("com.ysjblog.devdiary.monitor-watchdog"));
    assert!(plist.contains("--devdiary-watchdog"));
    assert!(plist.contains("<key>StartInterval</key>\n  <integer>60</integer>"));
    assert!(!plist.contains("/bin/bash"));
  }

  #[test]
  fn rollback_heartbeat_must_be_new_and_from_exact_worker_and_database() {
    use sha2::{Digest,Sha256};
    let hash=format!("{:x}",Sha256::digest(b"/tmp/db"));
    let h=serde_json::json!({"version":1,"pid":42,"db":hash,"at":1100});
    assert!(super::rollback_heartbeat_matches(&h,42,"start","/tmp/db",1000,1200));
    assert!(!super::rollback_heartbeat_matches(&h,43,"start","/tmp/db",1000,1200));
    assert!(!super::rollback_heartbeat_matches(&h,42,"start","/tmp/other",1000,1200));
    assert!(!super::rollback_heartbeat_matches(&h,42,"start","/tmp/db",1101,1200));
    let h2=serde_json::json!({"version":2,"pid":42,"db":format!("{:x}",Sha256::digest(b"/tmp/db")),"start":format!("{:x}",Sha256::digest(b"start")),"at":1100});
    assert!(super::rollback_heartbeat_matches(&h2,42,"start","/tmp/db",1000,1200));
    assert!(!super::rollback_heartbeat_matches(&h2,42,"different","/tmp/db",1000,1200));
  }

  #[test]
  fn inventory_activation_is_between_worker_drain_and_new_bootstrap() {
    let source=include_str!("lib.rs");
    let install=source.split_once("fn install_background_launch_agent").unwrap().1;
    let drain=install.find("if let Err(err) = promote_candidate").unwrap();
    let inventory=install.find("activate_resume_inventory(core_dir").unwrap();
    let bootstrap=install.find("run_launchctl(&[\"bootstrap\"").unwrap();
    assert!(drain < inventory && inventory < bootstrap);
  }

  #[test]
  fn handover_stops_before_replacement_and_never_advances_if_drain_fails() {
    use std::cell::RefCell;
    let events=RefCell::new(Vec::new());
    let result=super::prepare_fenced_stop(||{events.borrow_mut().push("fence");Ok("token".into())},||{events.borrow_mut().push("stop");Ok(())},||{events.borrow_mut().push("drain");Err("still running".into())});
    assert!(result.is_err());assert_eq!(*events.borrow(),vec!["fence","stop","drain"]);
  }

  #[test]
  fn readiness_requires_exact_token_process_and_database() {
    use sha2::{Digest,Sha256};
    let hash=|x:&str|format!("{:x}",Sha256::digest(x.as_bytes()));
    let value=serde_json::json!({"version":1,"token":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","pid":42,"start":hash("start"),"database":hash("/tmp/db")});
    assert!(super::readiness_matches(&value,"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",42,"start","/tmp/db"));
    assert!(!super::readiness_matches(&value,"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",42,"start","/tmp/db"));
    assert!(!super::readiness_matches(&value,"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",43,"start","/tmp/db"));
    assert!(!super::readiness_matches(&value,"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",42,"start","/tmp/other"));
  }

  #[test]
  fn service_inventory_accepts_only_exact_background_process_family() {
    let good="501 6456 1 /Applications/DevDiary.app/node/bin/node src/backgroundRunner.ts run\n501 6468 6456 /Applications/DevDiary.app/node/bin/node src/backgroundRunner.ts run\n";
    assert_eq!(super::select_service_workers(good,"501",6456).unwrap(),vec![6456,6468]);
    let conflict=format!("{good}501 7000 1 /other/node src/backgroundRunner.ts run\n");
    assert!(super::select_service_workers(&conflict,"501",6456).is_err());
  }

  #[cfg(unix)]
  #[test]
  fn monitor_service_lock_excludes_another_process() {
    let dir=std::env::temp_dir().join(format!("devdiary-service-lock-cross-process-{}",std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();let path=dir.join("codex-monitor-service.lock");
    let first=super::acquire_monitor_service_lock(&dir).unwrap();
    let probe=||std::process::Command::new("/usr/bin/python3").arg("-c").arg("import fcntl,sys; f=open(sys.argv[1], 'r+'); fcntl.flock(f,fcntl.LOCK_EX|fcntl.LOCK_NB)").arg(&path).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null()).status().unwrap();
    assert!(!probe().success());drop(first);assert!(probe().success());
    std::fs::remove_file(path).unwrap();std::fs::remove_dir(dir).unwrap();
  }

  #[cfg(unix)]
  #[test]
  fn monitor_service_lock_serializes_installers() {
    let dir=std::env::temp_dir().join(format!("devdiary-service-lock-test-{}",std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let first=super::acquire_monitor_service_lock(&dir).unwrap();
    assert!(super::acquire_monitor_service_lock(&dir).is_err());
    drop(first);
    let second=super::acquire_monitor_service_lock(&dir).unwrap();drop(second);
    std::fs::remove_file(dir.join("codex-monitor-service.lock")).unwrap();std::fs::remove_dir(dir).unwrap();
  }

  #[test]
  fn background_launcher_prefers_the_same_bundled_node_as_core() {
    let script = background_launcher_script(
      Path::new("/Applications/DevDiary.app/Contents/Resources/core"),
      Path::new("/Users/tester/Library/Application Support/DevDiary"),
    );
    let bundled = script.find("$CORE_DIR/node/bin/node").expect("bundled Node candidate");
    let homebrew = script.find("/opt/homebrew/opt/node@22/bin/node").expect("Homebrew fallback");
    assert!(bundled < homebrew);
  }

  #[test]
  fn failed_attempt_cleanup_removes_only_its_exact_registration_link() {
    let unique = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
    let directory = std::env::temp_dir().join(format!("devdiary-launch-agent-cleanup-{unique}"));
    fs::create_dir_all(&directory).unwrap();
    let source = directory.join("source.plist");
    let other_source = directory.join("other.plist");
    let registration = directory.join("registration.plist");
    fs::write(&source, "source").unwrap();
    fs::write(&other_source, "other").unwrap();

    symlink(&source, &registration).unwrap();
    assert!(remove_registration_if_current_attempt(&registration, &source).unwrap());
    assert!(fs::symlink_metadata(&registration).is_err());

    symlink(&other_source, &registration).unwrap();
    assert!(!remove_registration_if_current_attempt(&registration, &source).unwrap());
    assert_eq!(fs::read_link(&registration).unwrap(), other_source);
    fs::remove_dir_all(directory).unwrap();
  }

  #[test]
  fn registration_replacement_preserves_unrelated_files_and_accepts_owned_devdiary_plists() {
    let unique = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
    let directory = std::env::temp_dir().join(format!("devdiary-registration-ownership-{unique}"));
    let app_dir = directory.join("Application Support").join("DevDiary");
    let source = app_dir.join("LaunchAgents").join("com.ysjblog.devdiary.background.plist");
    let registration = directory.join("Library").join("LaunchAgents").join("com.ysjblog.devdiary.background.plist");
    fs::create_dir_all(source.parent().unwrap()).unwrap();
    fs::create_dir_all(registration.parent().unwrap()).unwrap();
    fs::write(&source, "source").unwrap();
    fs::write(&registration, "unrelated").unwrap();

    assert!(replace_devdiary_registration_link(
      &registration, &source, "com.ysjblog.devdiary.background", &app_dir,
    ).is_err());
    assert_eq!(fs::read_to_string(&registration).unwrap(), "unrelated");

    let owned = background_launch_agent_plist(
      "com.ysjblog.devdiary.background",
      &app_dir.join("LaunchAgents/bin/devdiary-background-launcher.sh"),
      Path::new("/tmp/devdiary/core"),
      Path::new("/tmp/devdiary/home"),
      &app_dir.join("logs"),
    );
    fs::write(&registration, owned).unwrap();
    replace_devdiary_registration_link(
      &registration, &source, "com.ysjblog.devdiary.background", &app_dir,
    ).unwrap();
    assert_eq!(fs::read_link(&registration).unwrap(), source);
    fs::remove_dir_all(directory).unwrap();
  }

  #[test]
  fn background_agent_uses_standard_resource_policy_without_changing_identity() {
    let xml = background_launch_agent_plist(
      "com.ysjblog.devdiary.background", Path::new("/tmp/fixture/launcher.sh"),
      Path::new("/tmp/fixture/core"), Path::new("/tmp/fixture/home"), Path::new("/tmp/fixture/logs"),
    );
    assert!(xml.contains("<key>ProcessType</key>\n  <string>Standard</string>"));
    assert!(xml.contains("<key>RunAtLoad</key>\n  <true/>"));
    assert!(xml.contains("<key>KeepAlive</key>\n  <true/>"));
    assert!(xml.contains("<key>EnvironmentVariables</key>\n  <dict>\n    <key>HOME</key>\n    <string>/tmp/fixture/home</string>"));
    assert!(xml.contains("<string>com.ysjblog.devdiary.background</string>"));
    assert!(!xml.contains("<string>Interactive</string>"));
  }

  #[test]
  fn background_launch_agent_xml_escapes_paths_and_keeps_the_test_home_isolated() {
    let xml = background_launch_agent_plist(
      "com.ysjblog.devdiary.background",
      Path::new("/tmp/app<&>/launcher.sh"),
      Path::new("/tmp/app<&>/core"),
      Path::new("/tmp/test<&>/home"),
      Path::new("/tmp/test<&>/home/Library/Logs"),
    );
    assert!(xml.contains("/tmp/test&lt;&amp;&gt;/home"));
    assert!(xml.contains("/tmp/app&lt;&amp;&gt;/launcher.sh"));
    assert!(!xml.contains("<string>/Users/"));
  }

  #[test]
  fn generated_background_launchagent_plist_passes_plutil_validation() {
    let unique = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
    let directory = std::env::temp_dir().join(format!("devdiary-plutil-{unique}"));
    fs::create_dir_all(&directory).unwrap();
    let plist = directory.join("candidate.plist");
    let xml = background_launch_agent_plist(
      "com.ysjblog.devdiary.background",
      &directory.join("devdiary-background-launcher.sh"),
      &directory.join("core"),
      &directory.join("isolated-home"),
      &directory.join("isolated-home/logs"),
    );
    fs::write(&plist, xml).unwrap();
    let validation = Command::new("/usr/bin/plutil").arg("-lint").arg(&plist).output().unwrap();
    assert!(validation.status.success(), "{}", String::from_utf8_lossy(&validation.stderr));
    fs::remove_dir_all(directory).unwrap();
  }

  #[test]
  fn source_plist_lint_precedes_registration_replacement() {
    let source = include_str!("lib.rs");
    let install = source.split_once("fn install_background_launch_agent").unwrap().1;
    let lint_source = install.find("prepare_validated_launch_agent_source").unwrap();
    let replace_registration = install.find("replace_devdiary_registration_link").unwrap();
    assert!(lint_source < replace_registration);
  }

  #[test]
  fn core_is_spawned_before_the_background_launch_agent_is_installed() {
    let source = include_str!("lib.rs");
    let setup = source.split_once(".setup(|app|").unwrap().1;
    let spawn = setup.find("spawn_core(app)").unwrap();
    let install = setup.find("install_background_launch_agent(&core_dir, core_launcher_pid)").unwrap();
    assert!(spawn < install);
  }

  #[test]
  fn failed_source_validation_preserves_the_live_source_and_removes_the_candidate() {
    let unique = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
    let directory = std::env::temp_dir().join(format!("devdiary-source-validation-{unique}"));
    let source = directory.join("com.ysjblog.devdiary.background.plist");
    fs::create_dir_all(&directory).unwrap();
    fs::write(&source, "known-good-live-source").unwrap();

    let result = prepare_validated_launch_agent_source(&source, "invalid-candidate", |_| {
      Err("synthetic lint failure".to_string())
    });

    assert!(result.is_err());
    assert_eq!(fs::read_to_string(&source).unwrap(), "known-good-live-source");
    assert!(!fs::read_dir(&directory).unwrap().flatten().any(|entry| {
      entry.file_name().to_string_lossy().starts_with("com.ysjblog.devdiary.background.plist.candidate-")
    }));
    fs::remove_dir_all(directory).unwrap();
  }

  #[test]
  fn launcher_syntax_validation_happens_before_the_live_file_is_replaced() {
    let unique = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
    let directory = std::env::temp_dir().join(format!("devdiary-launcher-validation-{unique}"));
    let source = directory.join("devdiary-background-launcher.sh");
    fs::create_dir_all(&directory).unwrap();
    fs::write(&source, "known-good-launcher").unwrap();

    let result = stage_executable_file(&source, "#!/bin/bash\nif\n");
    assert!(result.is_err());
    assert_eq!(fs::read_to_string(&source).unwrap(), "known-good-launcher");
    assert!(!fs::read_dir(&directory).unwrap().flatten().any(|entry| {
      entry.file_name().to_string_lossy().starts_with("devdiary-background-launcher.sh.candidate-")
    }));
    fs::remove_dir_all(directory).unwrap();
  }

  #[test]
  fn validated_launcher_stays_staged_until_atomic_promotion() {
    let unique = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
    let directory = std::env::temp_dir().join(format!("devdiary-launcher-promotion-{unique}"));
    let source = directory.join("devdiary-background-launcher.sh");
    fs::create_dir_all(&directory).unwrap();
    fs::write(&source, "known-good-launcher").unwrap();

    let contents = "#!/bin/bash\nexit 0\n";
    let candidate = stage_executable_file(&source, contents).unwrap();
    assert_eq!(fs::read_to_string(&source).unwrap(), "known-good-launcher");
    assert_eq!(fs::read_to_string(&candidate).unwrap(), contents);
    assert_ne!(fs::metadata(&candidate).unwrap().permissions().mode() & 0o111, 0);
    promote_candidate(&candidate, &source, "background launcher").unwrap();
    assert_eq!(fs::read_to_string(&source).unwrap(), contents);
    fs::remove_dir_all(directory).unwrap();
  }

  #[test]
  fn service_unload_waits_for_delayed_launchctl_state() {
    let mut checks = 0;
    let mut sleeps = 0;
    let result = super::wait_for_service_to_unload(|| { checks += 1; Ok(checks < 4) }, || sleeps += 1);
    assert!(result.is_ok());
    assert_eq!(checks, 4);
    assert_eq!(sleeps, 3);
  }

  #[test]
  fn service_unload_fails_closed_on_timeout_or_unknown_state() {
    let mut sleeps = 0;
    assert!(super::wait_for_service_to_unload(|| Ok(true), || sleeps += 1).is_err());
    assert_eq!(sleeps, 30);
    assert!(super::wait_for_service_to_unload(|| Err("unknown".into()), || panic!("must not retry unknown state")).is_err());
  }

  #[test]
  fn launchctl_print_parser_distinguishes_missing_service_from_unverified_state() {
    assert_eq!(launchctl_loaded_from_print_output(true, "service details"), Ok(true));
    assert_eq!(launchctl_loaded_from_print_output(false, "Could not find service"), Ok(false));
    assert!(launchctl_loaded_from_print_output(false, "Operation not permitted").is_err());
  }

  #[test]
  fn launchagent_refuses_a_temporary_home_that_does_not_belong_to_the_current_account() {
    let unique = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
    let directory = std::env::temp_dir().join(format!("devdiary-home-boundary-{unique}"));
    let app_home = directory.join("isolated-home");
    let account_home = directory.join("account-home");
    fs::create_dir_all(&app_home).unwrap();
    fs::create_dir_all(&account_home).unwrap();
    assert!(validate_home_matches_account(&account_home, &account_home).is_ok());
    assert!(validate_home_matches_account(&app_home, &account_home).is_err());
    fs::remove_dir_all(directory).unwrap();
  }

  #[test]
  fn failed_launchagent_attempt_can_restore_the_previous_owned_registration() {
    let unique = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
    let directory = std::env::temp_dir().join(format!("devdiary-registration-rollback-{unique}"));
    let app_dir = directory.join("Application Support/DevDiary");
    let registration = directory.join("Library/LaunchAgents/com.ysjblog.devdiary.background.plist");
    let old_source = directory.join("old.plist");
    let new_source = directory.join("new.plist");
    fs::create_dir_all(registration.parent().unwrap()).unwrap();
    fs::create_dir_all(old_source.parent().unwrap()).unwrap();
    fs::create_dir_all(app_dir.join("logs")).unwrap();
    fs::write(&old_source, background_launch_agent_plist(
      "com.ysjblog.devdiary.background",
      &directory.join("devdiary-background-launcher.sh"),
      Path::new("/tmp/core"), Path::new("/tmp/home"), &app_dir.join("logs"),
    )).unwrap();
    fs::write(&new_source, "new source").unwrap();
    symlink(&old_source, &registration).unwrap();

    let snapshot = snapshot_devdiary_registration(
      &registration, &new_source, "com.ysjblog.devdiary.background", &app_dir,
    ).unwrap();
    replace_devdiary_registration_link(
      &registration, &new_source, "com.ysjblog.devdiary.background", &app_dir,
    ).unwrap();
    assert_eq!(fs::read_link(&registration).unwrap(), new_source);
    restore_devdiary_registration(&registration, &new_source, &snapshot).unwrap();
    assert_eq!(fs::read_link(&registration).unwrap(), old_source);
    fs::remove_dir_all(directory).unwrap();
  }

  #[test]
  fn core_node_resolution_falls_back_when_the_homebrew_node22_path_is_missing() {
    let (directory, fallback) = temporary_executable("node");
    let resolved = first_executable_node(&[
      directory.join("missing-node"),
      fallback.clone(),
    ]);
    assert_eq!(resolved, Some(fallback));
    fs::remove_dir_all(directory).unwrap();
  }

  #[test]
  fn core_node_resolution_keeps_the_first_available_runtime() {
    let (first_dir, first) = temporary_executable("node-first");
    let (second_dir, second) = temporary_executable("node-second");
    let resolved = first_executable_node(&[first.clone(), second]);
    assert_eq!(resolved, Some(first));
    fs::remove_dir_all(first_dir).unwrap();
    fs::remove_dir_all(second_dir).unwrap();
  }

  #[test]
  fn core_node_resolution_prefers_the_bundled_runtime() {
    let (bundle_dir, bundled_node) = temporary_executable("node");
    let (fallback_dir, fallback_node) = temporary_executable("node-fallback");
    let resolved = first_executable_node(&[bundled_node.clone(), fallback_node]);
    assert_eq!(resolved, Some(bundled_node));
    fs::remove_dir_all(bundle_dir).unwrap();
    fs::remove_dir_all(fallback_dir).unwrap();
  }

  #[test]
  fn legacy_background_cleanup_requires_all_devdiary_ownership_markers() {
    let app_dir = Path::new("/tmp/DevDiary");
    let accepted = r#"<key>Label</key><string>legacy.devdiary.background</string><key>ProgramArguments</key><array><string>/tmp/devdiary-background-launcher.sh</string><string>run</string></array><key>StandardOutPath</key><string>/tmp/DevDiary/logs/background.out</string>"#;
    assert_eq!(
      legacy_devdiary_background_label(accepted, "current.devdiary.background", app_dir),
      Some("legacy.devdiary.background".to_string())
    );
    let missing_run = accepted.replace("<string>run</string>", "<string>once</string>");
    assert_eq!(legacy_devdiary_background_label(&missing_run, "current.devdiary.background", app_dir), None);
    let unrelated_logs = accepted.replace("/tmp/DevDiary/logs", "/tmp/other/logs");
    assert_eq!(legacy_devdiary_background_label(&unrelated_logs, "current.devdiary.background", app_dir), None);
  }

  fn temporary_manifest(contents: &str) -> (PathBuf, PathBuf) {
    let unique = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
    let sequence = TEMP_SEQUENCE.fetch_add(1, Ordering::Relaxed);
    let directory = std::env::temp_dir().join(format!("devdiary-manifest-test-{unique}-{sequence}"));
    fs::create_dir_all(&directory).unwrap();
    let manifest = directory.join("core-runtime.json");
    fs::write(&manifest, contents).unwrap();
    (directory, manifest)
  }

  #[test]
  fn core_api_origin_reads_the_bound_port_from_a_live_manifest() {
    let (dir, manifest) = temporary_manifest(
      r#"{"service":"devdiary-core","runtime":{"host":"127.0.0.1","port":4322,"pid":4242}}"#,
    );
    let resolved = resolve_core_api_origin_from_manifest(&manifest, |pid| pid == 4242);
    assert_eq!(resolved, Some("http://127.0.0.1:4322".to_string()));
    fs::remove_dir_all(dir).unwrap();
  }

  #[test]
  fn core_api_origin_accepts_integral_json_number_encodings_like_the_js_consumer() {
    for contents in [
      r#"{"service":"devdiary-core","runtime":{"host":"127.0.0.1","port":4322.0,"pid":4242.0}}"#,
      r#"{"service":"devdiary-core","runtime":{"host":"127.0.0.1","port":4.322e3,"pid":4.242e3}}"#,
    ] {
      let (dir, manifest) = temporary_manifest(contents);
      assert_eq!(
        resolve_core_api_origin_from_manifest(&manifest, |pid| pid == 4242),
        Some("http://127.0.0.1:4322".to_string()),
        "{contents}",
      );
      fs::remove_dir_all(dir).unwrap();
    }
  }

  #[test]
  fn core_api_origin_ignores_a_manifest_whose_owner_pid_is_dead() {
    let (dir, manifest) = temporary_manifest(
      r#"{"service":"devdiary-core","runtime":{"host":"127.0.0.1","port":4322,"pid":999999}}"#,
    );
    let resolved = resolve_core_api_origin_from_manifest(&manifest, |_| false);
    assert_eq!(resolved, None);
    fs::remove_dir_all(dir).unwrap();
  }

  #[test]
  fn core_api_origin_ignores_a_non_loopback_manifest() {
    let (dir, manifest) = temporary_manifest(
      r#"{"service":"devdiary-core","runtime":{"host":"example.com","port":4322,"pid":4242}}"#,
    );
    let resolved = resolve_core_api_origin_from_manifest(&manifest, |_| true);
    assert_eq!(resolved, None);
    fs::remove_dir_all(dir).unwrap();
  }

  #[test]
  fn core_api_origin_ignores_a_manifest_with_the_wrong_service_name() {
    let (dir, manifest) = temporary_manifest(
      r#"{"service":"something-else","runtime":{"host":"127.0.0.1","port":4322,"pid":4242}}"#,
    );
    let resolved = resolve_core_api_origin_from_manifest(&manifest, |_| true);
    assert_eq!(resolved, None);
    fs::remove_dir_all(dir).unwrap();
  }

  #[test]
  fn core_api_origin_ignores_malformed_json() {
    let (dir, manifest) = temporary_manifest("not json");
    let resolved = resolve_core_api_origin_from_manifest(&manifest, |_| true);
    assert_eq!(resolved, None);
    fs::remove_dir_all(dir).unwrap();
  }

  #[test]
  fn core_api_origin_ignores_a_missing_manifest_file() {
    let missing = std::env::temp_dir().join("devdiary-manifest-test-missing/core-runtime.json");
    let resolved = resolve_core_api_origin_from_manifest(&missing, |_| true);
    assert_eq!(resolved, None);
  }

  #[test]
  fn core_api_origin_rejects_a_manifest_with_no_pid() {
    let (dir, manifest) = temporary_manifest(
      r#"{"service":"devdiary-core","runtime":{"host":"127.0.0.1","port":4322}}"#,
    );
    let resolved = resolve_core_api_origin_from_manifest(&manifest, |_| false);
    assert_eq!(resolved, None);
    fs::remove_dir_all(dir).unwrap();
  }

  #[test]
  fn core_api_origin_requires_positive_numeric_pid_and_bounded_port() {
    for contents in [
      r#"{"service":"devdiary-core","runtime":{"host":"127.0.0.1","port":4322,"pid":"4242"}}"#,
      r#"{"service":"devdiary-core","runtime":{"host":"127.0.0.1","port":4322,"pid":0}}"#,
      r#"{"service":"devdiary-core","runtime":{"host":"127.0.0.1","port":4322,"pid":-1}}"#,
      r#"{"service":"devdiary-core","runtime":{"host":"127.0.0.1","port":65536,"pid":4242}}"#,
      r#"{"service":"devdiary-core","runtime":{"host":"127.0.0.1","port":4322.5,"pid":4242}}"#,
    ] {
      let (dir, manifest) = temporary_manifest(contents);
      assert_eq!(resolve_core_api_origin_from_manifest(&manifest, |_| true), None, "{contents}");
      fs::remove_dir_all(dir).unwrap();
    }
  }

  #[test]
  fn core_api_origin_rejects_top_level_url_runtime_disagreement() {
    let (dir, manifest) = temporary_manifest(
      r#"{"service":"devdiary-core","url":"http://127.0.0.1:4999","runtime":{"host":"127.0.0.1","port":4322,"pid":4242}}"#,
    );
    assert_eq!(resolve_core_api_origin_from_manifest(&manifest, |_| true), None);
    fs::remove_dir_all(dir).unwrap();
  }

  #[test]
  fn fixed_port_fallback_is_bounded() {
    assert_eq!(fallback_core_api_origin_from_port(Some("65535")), "http://127.0.0.1:65535");
    assert_eq!(fallback_core_api_origin_from_port(Some(" 4400 ")), "http://127.0.0.1:4400");
    assert_eq!(fallback_core_api_origin_from_port(Some("004400")), "http://127.0.0.1:4400");
    for value in [None, Some(""), Some("0"), Some("-1"), Some("+4400"), Some("65536"), Some("4317.5"), Some("bad")] {
      assert_eq!(fallback_core_api_origin_from_port(value), "http://127.0.0.1:4317");
    }
  }
}
