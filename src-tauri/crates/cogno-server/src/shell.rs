//! The shell a server offers: the login shell of its user if that is Bash
//! or Zsh, else Bash. It is started with the shell integration; the `cogno`
//! command is not in it, it would name this program.

use std::ffi::CStr;
use std::path::{Path, PathBuf};

use cogno_host::protocol::{OfferedProfile, ShellProfile, ShellType};
use cogno_host::shells::shell_type_of;

use crate::integration;

/// The profile paired machines start shells by.
pub fn profile() -> Result<OfferedProfile, String> {
    let bash = || which::which("bash").ok();
    let (shell_type, path) = pick(login_shell(), |path| path.is_file(), bash)
        .ok_or("cogno-server needs Bash or Zsh for the shells it opens. Neither was found.")?;
    let (name, args) = match shell_type {
        ShellType::Zsh => ("zsh", vec!["-l".to_string(), "-i".to_string()]),
        _ => ("bash", Vec::new()),
    };
    Ok(OfferedProfile {
        name: name.to_string(),
        profile: ShellProfile {
            shell_type,
            path: Some(path.to_string_lossy().into_owned()),
            args: Some(args),
            env: None,
            working_dir: None,
            enable_shell_integration: Some(true),
            inject_cogno_cli: Some(false),
            load_user_rc: None,
        },
        integration_version: integration::VERSION.to_string(),
    })
}

/// The login shell if it is one Cogno integrates with, else Bash.
fn pick(
    login: Option<PathBuf>,
    is_file: impl Fn(&Path) -> bool,
    bash: impl FnOnce() -> Option<PathBuf>,
) -> Option<(ShellType, PathBuf)> {
    let integrated = login.filter(|path| is_file(path)).and_then(|path| {
        // Bash and Zsh are the shells the program brings scripts for (`build.rs`).
        let shell_type = shell_type_of(path.to_str()?)
            .filter(|shell_type| matches!(shell_type, ShellType::Bash | ShellType::Zsh))?;
        Some((shell_type, path))
    });
    integrated.or_else(|| bash().map(|path| (ShellType::Bash, path)))
}

/// What the system's user database names as this user's shell.
fn login_shell() -> Option<PathBuf> {
    let mut entry = std::mem::MaybeUninit::<libc::passwd>::uninit();
    let mut text = vec![0 as libc::c_char; 16 * 1024];
    let mut found = std::ptr::null_mut();
    // SAFETY: `entry` and `text` live for the call and as long as what it
    // points `found` to is read.
    let failed = unsafe {
        libc::getpwuid_r(
            libc::geteuid(),
            entry.as_mut_ptr(),
            text.as_mut_ptr(),
            text.len(),
            &mut found,
        )
    };
    if failed != 0 || found.is_null() {
        return None;
    }
    // SAFETY: the call succeeded, so the entry is filled and its shell is a
    // string within `text`.
    let shell = unsafe { CStr::from_ptr((*found).pw_shell) };
    let shell = shell.to_str().ok().filter(|shell| !shell.is_empty())?;
    Some(PathBuf::from(shell))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn picked(login: &str, bash: Option<&str>) -> Option<(ShellType, PathBuf)> {
        pick(Some(login.into()), |_| true, || bash.map(PathBuf::from))
    }

    #[test]
    fn the_login_shell_is_offered_if_it_is_bash_or_zsh() {
        let zsh = picked("/usr/bin/zsh", Some("/bin/bash")).unwrap();
        assert_eq!(zsh, (ShellType::Zsh, "/usr/bin/zsh".into()));
        let bash = picked("/opt/bin/bash", Some("/bin/bash")).unwrap();
        assert_eq!(bash, (ShellType::Bash, "/opt/bin/bash".into()));
    }

    #[test]
    fn any_other_login_shell_gives_way_to_bash() {
        let fish = picked("/usr/bin/fish", Some("/bin/bash")).unwrap();
        assert_eq!(fish, (ShellType::Bash, "/bin/bash".into()));
        assert_eq!(picked("/usr/bin/fish", None), None);
        // One that is named and not there.
        let gone = pick(Some("/bin/zsh".into()), |_| false, || None);
        assert_eq!(gone, None);
    }

    #[test]
    fn this_user_has_a_login_shell_and_no_cogno_command_in_what_is_offered() {
        assert!(login_shell().is_some());
        let offered = profile().unwrap();
        assert_eq!(offered.profile.inject_cogno_cli, Some(false));
        assert_eq!(offered.integration_version, integration::VERSION);
        assert!(!integration::FILES.is_empty());
    }
}
