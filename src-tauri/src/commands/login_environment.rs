use std::sync::Once;
#[cfg(unix)]
use std::sync::{Condvar, Mutex};
use std::time::Duration;

/// Environment values captured from the user's real login shell.
///
/// GUI processes on macOS (and some Linux setups) are started by launchd/systemd
/// with a minimal environment. The values captured here serve as a baseline so
/// spawned terminals see the same PATH as the user's normal terminal, even
/// when shell integration or rc replay is unavailable. The locale is handled
/// separately by `fallback_lang`.
#[derive(Debug, Clone, Default)]
pub struct LoginEnvironment {
    pub path: Option<String>,
}

#[cfg(unix)]
static LOGIN_ENVIRONMENT: Mutex<Option<LoginEnvironment>> = Mutex::new(None);
#[cfg(unix)]
static LOGIN_ENVIRONMENT_READY: Condvar = Condvar::new();
static DETECTION_STARTED: Once = Once::new();

/// Starts detection on a background thread so the first shell spawn does not
/// pay the login-shell startup cost. Safe to call multiple times.
pub fn prefetch_login_environment() {
    DETECTION_STARTED.call_once(|| {
        std::thread::spawn(|| {
            // Cheap; warmed first so it never waits on the login shell.
            fallback_lang();
            #[cfg(unix)]
            {
                let environment = LoginEnvironment {
                    path: detect_login_path(),
                };
                log::info!(
                    target: "login_environment",
                    "login environment detected path_present={}",
                    environment.path.is_some()
                );
                remember(environment);
            }
        });
    });
}

#[cfg(unix)]
fn remember(environment: LoginEnvironment) {
    let mut slot = LOGIN_ENVIRONMENT
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    *slot = Some(environment);
    LOGIN_ENVIRONMENT_READY.notify_all();
}

/// The login environment captured last, if any, without waiting.
#[cfg(unix)]
fn remembered_path() -> Option<String> {
    LOGIN_ENVIRONMENT
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .as_ref()
        .and_then(|environment| environment.path.clone())
}

/// Returns the captured login environment, waiting at most `max_wait` for the
/// background detection to finish. Falls back to an empty environment so a
/// slow or hanging login shell can never block a terminal spawn for long;
/// later spawns pick up the detected values once available. `current_path`
/// detects it again, so a terminal opened after it sees what it found.
#[cfg(unix)]
pub fn get_login_environment(max_wait: Duration) -> LoginEnvironment {
    prefetch_login_environment();

    let slot = LOGIN_ENVIRONMENT
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let (slot, _) = LOGIN_ENVIRONMENT_READY
        .wait_timeout_while(slot, max_wait, |value| value.is_none())
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    slot.clone().unwrap_or_default()
}

/// The PATH a terminal or run started now gets. Windows has no login shell to
/// wait for, and a process keeps the PATH it started with: the registry is
/// read afresh for each (two registry values), so a program installed after
/// Cogno started runs in the next terminal.
#[cfg(windows)]
pub fn get_login_environment(_max_wait: Duration) -> LoginEnvironment {
    LoginEnvironment {
        path: current_path(),
    }
}

/// The PATH a shell started now would get, read afresh, so a program
/// installed after Cogno started is found. Unix asks the login shell again;
/// on Windows the process keeps the PATH it started with, so the machine's
/// and the user's PATH are read from the registry, where installers put them.
#[cfg(unix)]
pub fn current_path() -> Option<String> {
    match detect_login_path() {
        Some(path) => {
            // What a new terminal gets from now on, too.
            remember(LoginEnvironment {
                path: Some(path.clone()),
            });
            Some(path)
        }
        // A login shell that timed out this once: the PATH it gave before
        // beats the bare one a GUI app is started with.
        None => remembered_path().or_else(|| std::env::var("PATH").ok()),
    }
}

#[cfg(windows)]
pub fn current_path() -> Option<String> {
    use winapi::um::winreg::{HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE};

    // The order Windows builds a new process's PATH in: the machine's, then the
    // user's; then what only this process has. Each folder once: the process's
    // PATH mostly repeats the other two.
    let mut seen = std::collections::HashSet::new();
    let folders: Vec<String> = [
        registry_string(
            HKEY_LOCAL_MACHINE,
            r"SYSTEM\CurrentControlSet\Control\Session Manager\Environment",
            "Path",
        ),
        registry_string(HKEY_CURRENT_USER, "Environment", "Path"),
        std::env::var("PATH").ok(),
    ]
    .into_iter()
    .flatten()
    .flat_map(|path| path.split(';').map(str::to_owned).collect::<Vec<_>>())
    .filter(|folder| !folder.trim().is_empty() && seen.insert(folder.to_lowercase()))
    .collect();
    (!folders.is_empty()).then(|| folders.join(";"))
}

/// A string value of the registry, with `%VARIABLES%` expanded.
#[cfg(windows)]
fn registry_string(root: winapi::shared::minwindef::HKEY, key: &str, name: &str) -> Option<String> {
    use std::os::windows::ffi::OsStrExt;
    use winapi::shared::minwindef::DWORD;
    use winapi::shared::winerror::ERROR_SUCCESS;
    use winapi::um::winreg::{RegGetValueW, RRF_RT_REG_EXPAND_SZ, RRF_RT_REG_SZ};

    let wide = |text: &str| -> Vec<u16> {
        std::ffi::OsStr::new(text)
            .encode_wide()
            .chain(std::iter::once(0))
            .collect()
    };
    let (key, name) = (wide(key), wide(name));
    // Asking for REG_SZ lets RegGetValueW expand a REG_EXPAND_SZ.
    let flags = RRF_RT_REG_SZ | RRF_RT_REG_EXPAND_SZ;
    let mut size: DWORD = 0;
    let status = unsafe {
        RegGetValueW(
            root,
            key.as_ptr(),
            name.as_ptr(),
            flags,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            &mut size,
        )
    };
    if status != ERROR_SUCCESS as i32 || size == 0 {
        return None;
    }
    let mut buffer = vec![0u16; (size as usize).div_ceil(2)];
    let status = unsafe {
        RegGetValueW(
            root,
            key.as_ptr(),
            name.as_ptr(),
            flags,
            std::ptr::null_mut(),
            buffer.as_mut_ptr().cast(),
            &mut size,
        )
    };
    if status != ERROR_SUCCESS as i32 {
        return None;
    }
    let length = buffer
        .iter()
        .position(|&unit| unit == 0)
        .unwrap_or(buffer.len());
    Some(String::from_utf16_lossy(&buffer[..length]))
}

#[cfg(unix)]
const PATH_MARKER_BEGIN: &str = "COGNO_LOGIN_PATH_BEGIN>";
#[cfg(unix)]
const PATH_MARKER_END: &str = "<COGNO_LOGIN_PATH_END";

#[cfg(unix)]
fn detect_login_path() -> Option<String> {
    let shell = login_shell_executable();

    // Interactive login first: version managers like nvm often only initialize
    // in interactive shells. Fall back to a plain login shell if that fails.
    for flags in [&["-l", "-i", "-c"][..], &["-l", "-c"][..]] {
        match run_shell_for_path(&shell, flags) {
            Some(path) => return Some(path),
            None => log::warn!(
                target: "login_environment",
                "login PATH capture failed shell={} flags={:?}",
                shell,
                flags
            ),
        }
    }
    None
}

#[cfg(unix)]
fn login_shell_executable() -> String {
    let fallback = if cfg!(target_os = "macos") {
        "/bin/zsh"
    } else {
        "/bin/bash"
    };

    std::env::var("SHELL")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty() && std::path::Path::new(s).exists())
        .unwrap_or_else(|| fallback.to_string())
}

#[cfg(unix)]
fn path_capture_command(shell: &str) -> String {
    let shell_name = std::path::Path::new(shell)
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or(shell);

    if shell_name == "fish" {
        // In fish, "$PATH" inside quotes joins the list with spaces.
        format!(
            "printf '%s%s%s' '{}' (string join : $PATH) '{}'",
            PATH_MARKER_BEGIN, PATH_MARKER_END
        )
    } else {
        format!(
            "printf '%s%s%s' '{}' \"$PATH\" '{}'",
            PATH_MARKER_BEGIN, PATH_MARKER_END
        )
    }
}

#[cfg(unix)]
fn run_shell_for_path(shell: &str, flags: &[&str]) -> Option<String> {
    use std::io::Read;
    use std::process::{Command, Stdio};
    use std::time::{Duration, Instant};

    const TIMEOUT: Duration = Duration::from_secs(5);

    let mut child = Command::new(shell)
        .args(flags)
        .arg(path_capture_command(shell))
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;

    // Drain stdout on a separate thread so a chatty rc file cannot fill the
    // pipe buffer and deadlock the child.
    let mut stdout = child.stdout.take()?;
    let (sender, receiver) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let mut buffer = String::new();
        let _ = stdout.read_to_string(&mut buffer);
        let _ = sender.send(buffer);
    });

    let deadline = Instant::now() + TIMEOUT;
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) => {
                if Instant::now() >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    return None;
                }
                std::thread::sleep(Duration::from_millis(25));
            }
            Err(_) => return None,
        }
    }

    let output = receiver.recv_timeout(Duration::from_secs(1)).ok()?;
    parse_marked_path(&output)
}

/// Extracts the PATH between the markers. Uses the last BEGIN marker so noise
/// printed by rc files before or around the payload is ignored.
#[cfg(unix)]
fn parse_marked_path(output: &str) -> Option<String> {
    let start = output.rfind(PATH_MARKER_BEGIN)? + PATH_MARKER_BEGIN.len();
    let end = output[start..].find(PATH_MARKER_END)? + start;
    let path = output[start..end].trim().to_string();
    if path.is_empty() {
        None
    } else {
        Some(path)
    }
}

/// UTF-8 locale for spawned shells when the app process has none.
///
/// macOS GUI processes start without LANG, and a Linux app launched outside a
/// desktop session can too. Without a UTF-8 locale TUI programs misrender and
/// `pbcopy` reads piped UTF-8 as MacRoman ("grün" -> "gr√ºn"). Resolved
/// independently of the login PATH capture so a slow login shell can never
/// leave a terminal without it.
pub fn fallback_lang() -> Option<String> {
    static FALLBACK_LANG: std::sync::OnceLock<Option<String>> = std::sync::OnceLock::new();
    FALLBACK_LANG
        .get_or_init(|| {
            let lang = if process_has_locale(|name| std::env::var(name).ok()) {
                None
            } else {
                detect_lang()
            };
            log::info!(target: "login_environment", "fallback lang={:?}", lang);
            lang
        })
        .clone()
}

fn process_has_locale(get_env: impl Fn(&str) -> Option<String>) -> bool {
    ["LC_ALL", "LC_CTYPE", "LANG"]
        .iter()
        .any(|name| get_env(name).is_some_and(|value| !value.trim().is_empty()))
}

/// Derive LANG from the system locale like Terminal.app does.
#[cfg(target_os = "macos")]
fn detect_lang() -> Option<String> {
    use std::process::Command;
    let apple_locale = Command::new("/usr/bin/defaults")
        .args(["read", "-g", "AppleLocale"])
        .output()
        .ok()
        .filter(|output| output.status.success())
        .and_then(|output| String::from_utf8(output.stdout).ok());

    Some(lang_from_apple_locale(apple_locale.as_deref(), |lang| {
        std::path::Path::new("/usr/share/locale")
            .join(lang)
            .is_dir()
    }))
}

/// Language and region are independent settings on macOS, so AppleLocale can
/// be a combination like "en_DE" that has no locale definition. Such a LANG
/// silently degrades to the C locale, hence the existence check.
#[cfg(any(target_os = "macos", all(test, unix)))]
fn lang_from_apple_locale(
    apple_locale: Option<&str>,
    locale_exists: impl Fn(&str) -> bool,
) -> String {
    const DEFAULT_LANG: &str = "en_US.UTF-8";

    // "de_DE@currency=EUR" -> "de_DE"
    let base = apple_locale
        .and_then(|value| value.trim().split('@').next())
        .unwrap_or_default()
        .replace('-', "_");
    if base.is_empty() || !base.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') {
        return DEFAULT_LANG.to_string();
    }

    let lang = format!("{}.UTF-8", base);
    if locale_exists(&lang) {
        lang
    } else {
        DEFAULT_LANG.to_string()
    }
}

#[cfg(all(unix, not(target_os = "macos")))]
fn detect_lang() -> Option<String> {
    // Desktop sessions provide LANG themselves; this only covers launches
    // with a bare environment.
    Some("C.UTF-8".to_string())
}

#[cfg(windows)]
fn detect_lang() -> Option<String> {
    None
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    #[test]
    fn parses_path_between_markers() {
        let output = format!(
            "rc noise\n{}/opt/homebrew/bin:/usr/bin{}\n",
            PATH_MARKER_BEGIN, PATH_MARKER_END
        );
        assert_eq!(
            parse_marked_path(&output),
            Some("/opt/homebrew/bin:/usr/bin".to_string())
        );
    }

    #[test]
    fn uses_last_begin_marker_when_rc_echoes_markers() {
        let output = format!(
            "echoed {b} fake\n{b}/real/path{e}",
            b = PATH_MARKER_BEGIN,
            e = PATH_MARKER_END
        );
        assert_eq!(parse_marked_path(&output), Some("/real/path".to_string()));
    }

    #[test]
    fn returns_none_without_markers() {
        assert_eq!(parse_marked_path("just noise"), None);
    }

    #[test]
    fn returns_none_for_empty_path() {
        let output = format!("{}{}", PATH_MARKER_BEGIN, PATH_MARKER_END);
        assert_eq!(parse_marked_path(&output), None);
    }

    #[test]
    fn captures_real_login_path() {
        // Runs the actual login shell; skipped implicitly if no shell exists.
        if let Some(path) = detect_login_path() {
            assert!(path.contains(':') || path.contains('/'));
        }
    }

    #[test]
    fn detects_locale_from_any_locale_variable() {
        let only = |name: &'static str, value: &'static str| {
            move |key: &str| (key == name).then(|| value.to_string())
        };
        assert!(process_has_locale(only("LANG", "de_DE.UTF-8")));
        assert!(process_has_locale(only("LC_CTYPE", "UTF-8")));
        assert!(process_has_locale(only("LC_ALL", "C")));
        assert!(!process_has_locale(only("LANG", "  ")));
        assert!(!process_has_locale(|_| None));
    }

    #[test]
    fn derives_lang_from_apple_locale() {
        let exists = |lang: &str| lang == "de_DE.UTF-8";
        assert_eq!(
            lang_from_apple_locale(Some("de_DE\n"), exists),
            "de_DE.UTF-8"
        );
        assert_eq!(
            lang_from_apple_locale(Some("de-DE@currency=EUR"), exists),
            "de_DE.UTF-8"
        );
    }

    #[test]
    fn falls_back_when_apple_locale_has_no_locale_definition() {
        let exists = |lang: &str| lang == "de_DE.UTF-8";
        assert_eq!(lang_from_apple_locale(Some("en_DE"), exists), "en_US.UTF-8");
        assert_eq!(
            lang_from_apple_locale(Some("../etc"), exists),
            "en_US.UTF-8"
        );
        assert_eq!(lang_from_apple_locale(Some(""), exists), "en_US.UTF-8");
        assert_eq!(lang_from_apple_locale(None, exists), "en_US.UTF-8");
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn detected_lang_is_an_installed_utf8_locale() {
        let lang = detect_lang().expect("macOS always yields a lang");
        assert!(lang.ends_with(".UTF-8"));
        assert!(std::path::Path::new("/usr/share/locale")
            .join(&lang)
            .is_dir());
    }
}
