//! How git learns of Cogno as its credential helper without the user's git
//! config ever being touched: a config file in the Cogno home that only this
//! module writes, and that the runner and every shell include through the
//! environment (`GIT_CONFIG_COUNT`, git 2.31 and later).
//!
//! The file names this binary as a helper for every host - git puts it behind
//! the user's own helpers - and as the only helper for each origin signed in
//! here. For those no other helper sees `get`, `store` or `erase`, so no copy
//! of the token ends up in a keychain helper that forgets when it runs out.

use std::io;
use std::path::{Path, PathBuf};

const FILE: &str = "git-credentials.gitconfig";
/// Names this binary to the helper line; a path in an environment variable
/// survives the translation into a WSL distro (`WSLENV` `/p`).
pub const HELPER_ENV: &str = "COGNO_GIT_CREDENTIAL";
/// What git appends its operation to: `cogno git-credential get`.
pub const SUBCOMMAND: &str = "git-credential";

pub fn path(cogno_home: &Path) -> PathBuf {
    cogno_home.join(FILE)
}

fn helper_line() -> String {
    // A leading `!` makes git run the rest with its shell, on Windows too.
    format!("\thelper = \"!\\\"${HELPER_ENV}\\\" {SUBCOMMAND}\"\n")
}

fn render(origins: &[String]) -> String {
    let mut content = String::from(
        "# Written by Cogno; changes are overwritten. See ARCHITECTURE.md, \"Anmeldungen\".\n[credential]\n",
    );
    content.push_str(&helper_line());
    for origin in origins {
        content.push_str(&format!("[credential \"{origin}\"]\n\thelper =\n"));
        content.push_str(&helper_line());
    }
    content
}

/// Rewrites the file for the origins signed in right now.
pub fn write(cogno_home: &Path, origins: &[String]) -> io::Result<()> {
    cogno_host::private_file::write_atomically(&path(cogno_home), render(origins).as_bytes())
}

/// What a process Cogno starts needs for git to read the file.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Environment {
    pub variables: Vec<(String, String)>,
    /// The names for a `WSLENV` list, paths marked for translation. The
    /// config entries the process already had are among them, as they are:
    /// git in the distro reads `GIT_CONFIG_COUNT` entries and fails on a
    /// missing one.
    pub wslenv: Vec<String>,
}

/// `count` is the `GIT_CONFIG_COUNT` the process already gets, whose entries
/// stay in place. Empty when this binary cannot be named.
pub fn environment_for(app: &tauri::AppHandle, count: Option<&str>) -> Environment {
    use tauri::Manager;

    let Ok(helper) = std::env::current_exe() else {
        return Environment::default();
    };
    environment(app.state::<super::SignIns>().cogno_home(), &helper, count)
}

/// What a run gets (`Request::Run`), on the host of the Cogno home
/// `cogno_home`: behind the config entries this app's own environment
/// brings. Empty when this binary cannot be named.
pub fn environment_of_home(cogno_home: &Path) -> Environment {
    let Ok(helper) = std::env::current_exe() else {
        return Environment::default();
    };
    let count = std::env::var("GIT_CONFIG_COUNT").ok();
    environment(cogno_home, &helper, count.as_deref())
}

fn environment(cogno_home: &Path, helper: &Path, count: Option<&str>) -> Environment {
    let index = count
        .and_then(|value| value.parse::<u32>().ok())
        .unwrap_or(0);
    let variables = vec![
        (HELPER_ENV.to_string(), helper.display().to_string()),
        ("GIT_CONFIG_COUNT".to_string(), (index + 1).to_string()),
        (
            format!("GIT_CONFIG_KEY_{index}"),
            "include.path".to_string(),
        ),
        (
            format!("GIT_CONFIG_VALUE_{index}"),
            path(cogno_home).display().to_string(),
        ),
    ];
    let own = [
        format!("{HELPER_ENV}/p"),
        "GIT_CONFIG_COUNT".to_string(),
        format!("GIT_CONFIG_KEY_{index}"),
        format!("GIT_CONFIG_VALUE_{index}/p"),
    ];
    let earlier = (0..index)
        .flat_map(|earlier| ["KEY", "VALUE"].map(|part| format!("GIT_CONFIG_{part}_{earlier}")));
    Environment {
        variables,
        wslenv: own.into_iter().chain(earlier).collect(),
    }
}

/// The origin git asks for: scheme and host, with the port when there is one.
/// Only http and https have credential helpers; anything else is no origin.
pub fn origin_of(protocol: &str, host: &str) -> Option<String> {
    normalize_origin(&format!("{protocol}://{host}"))
}

/// An origin in the one spelling the index, the file and git's requests share.
pub fn normalize_origin(origin: &str) -> Option<String> {
    let url = reqwest::Url::parse(origin).ok()?;
    if !url.username().is_empty() {
        return None;
    }
    if url.path() != "/" || url.query().is_some() || url.fragment().is_some() {
        return None;
    }
    spell(&url)
}

/// The origin of a sign-in in the browser: an origin over https. The token
/// goes there with every request, and over http anybody on the way reads it.
pub fn sign_in_origin(origin: &str) -> Option<String> {
    normalize_origin(origin).filter(|origin| origin.starts_with("https://"))
}

/// The origin git asks credentials for when it talks to `remote` - a remote's
/// url, with whatever user and path it has. `None` for a remote without
/// credentials: ssh, a path.
pub fn origin_of_remote(remote: &str) -> Option<String> {
    spell(&reqwest::Url::parse(remote.trim()).ok()?)
}

/// The one spelling: lower case, the scheme's own port left out.
fn spell(url: &reqwest::Url) -> Option<String> {
    if !matches!(url.scheme(), "http" | "https") {
        return None;
    }
    let host = url.host_str()?;
    Some(match url.port() {
        Some(port) => format!("{}://{host}:{port}", url.scheme()),
        None => format!("{}://{host}", url.scheme()),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cogno_is_a_helper_for_all_hosts_and_the_only_one_for_signed_in_origins() {
        let content = render(&["https://gitlab.com".to_string()]);

        assert_eq!(
            content.lines().skip(1).collect::<Vec<_>>(),
            vec![
                "[credential]",
                "\thelper = \"!\\\"$COGNO_GIT_CREDENTIAL\\\" git-credential\"",
                "[credential \"https://gitlab.com\"]",
                "\thelper =",
                "\thelper = \"!\\\"$COGNO_GIT_CREDENTIAL\\\" git-credential\"",
            ]
        );
    }

    #[test]
    fn the_include_goes_behind_config_already_in_the_environment() {
        let home = Path::new("/home/me/.cogno");
        let exe = Path::new("/opt/Cogno/cogno");

        assert_eq!(
            environment(home, exe, None).variables,
            vec![
                (
                    "COGNO_GIT_CREDENTIAL".to_string(),
                    "/opt/Cogno/cogno".to_string()
                ),
                ("GIT_CONFIG_COUNT".to_string(), "1".to_string()),
                ("GIT_CONFIG_KEY_0".to_string(), "include.path".to_string()),
                (
                    "GIT_CONFIG_VALUE_0".to_string(),
                    path(home).display().to_string()
                ),
            ]
        );
        let after_two = environment(home, exe, Some("2")).variables;
        assert_eq!(after_two[1].1, "3");
        assert_eq!(after_two[2].0, "GIT_CONFIG_KEY_2");
    }

    #[test]
    fn paths_are_translated_for_a_wsl_distro() {
        let shared = environment(Path::new("C:\\h"), Path::new("C:\\c.exe"), None).wslenv;

        assert_eq!(
            shared,
            vec![
                "COGNO_GIT_CREDENTIAL/p",
                "GIT_CONFIG_COUNT",
                "GIT_CONFIG_KEY_0",
                "GIT_CONFIG_VALUE_0/p"
            ]
        );
    }

    #[test]
    fn config_already_in_the_environment_goes_into_the_distro_too() {
        let shared = environment(Path::new("C:\\h"), Path::new("C:\\c.exe"), Some("2")).wslenv;

        assert_eq!(
            shared,
            vec![
                "COGNO_GIT_CREDENTIAL/p",
                "GIT_CONFIG_COUNT",
                "GIT_CONFIG_KEY_2",
                "GIT_CONFIG_VALUE_2/p",
                "GIT_CONFIG_KEY_0",
                "GIT_CONFIG_VALUE_0",
                "GIT_CONFIG_KEY_1",
                "GIT_CONFIG_VALUE_1",
            ]
        );
    }

    #[test]
    fn a_remote_asks_for_the_origin_it_is_served_from() {
        assert_eq!(
            origin_of_remote("https://me@GitLab.com:443/group/repo.git"),
            Some("https://gitlab.com".into())
        );
        assert_eq!(
            origin_of_remote("http://git.firma.de:8080/repo"),
            Some("http://git.firma.de:8080".into())
        );
        // An origin is its own.
        assert_eq!(
            origin_of_remote("https://gitlab.com"),
            Some("https://gitlab.com".into())
        );
        assert_eq!(origin_of_remote("git@github.com:user/repo.git"), None);
        assert_eq!(origin_of_remote("ssh://git@github.com/user/repo.git"), None);
        assert_eq!(origin_of_remote("C:\\repos\\one"), None);
        assert_eq!(origin_of_remote("/srv/git/repo.git"), None);
    }

    #[test]
    fn an_origin_is_scheme_host_and_port_and_nothing_else() {
        assert_eq!(
            origin_of("https", "gitlab.com"),
            Some("https://gitlab.com".into())
        );
        assert_eq!(
            origin_of("https", "GitLab.com:8443"),
            Some("https://gitlab.com:8443".into())
        );
        assert_eq!(
            origin_of("https", "gitlab.com:443"),
            Some("https://gitlab.com".into())
        );
        assert_eq!(origin_of("ssh", "gitlab.com"), None);
        assert_eq!(normalize_origin("https://gitlab.com/group"), None);
        assert_eq!(normalize_origin("https://me@gitlab.com"), None);
        // Nothing that could break out of the section header in the file.
        assert_eq!(normalize_origin("https://a\"]\n[x"), None);
    }

    #[test]
    fn a_sign_in_has_an_origin_over_https_only() {
        assert_eq!(
            sign_in_origin("https://GitLab.com/"),
            Some("https://gitlab.com".into())
        );
        assert_eq!(sign_in_origin("http://gitlab.com"), None);
        assert_eq!(sign_in_origin("https://gitlab.com/group"), None);
    }
}
