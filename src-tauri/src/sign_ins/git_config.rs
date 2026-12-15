//! How git learns of Cogno as its credential helper without the user's git
//! config ever being touched: a config file in the Cogno home that only this
//! module writes, and that the runner and every shell include through the
//! environment (`GIT_CONFIG_COUNT`, git 2.31 and later).
//!
//! The file names this binary as a helper for every host - git puts it behind
//! the user's own helpers - and as the only helper for each origin signed in
//! in the browser. For those no other helper sees `get`, `store` or `erase`, so no copy
//! of the token ends up in a keychain helper that forgets when it runs out.

use std::io;
use std::path::{Path, PathBuf};

use cogno_host::runner::RunEnvironment;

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

/// Rewrites the file for the origins signed in in the browser right now.
pub fn write(cogno_home: &Path, origins: &[String]) -> io::Result<()> {
    cogno_host::private_file::write_atomically(&path(cogno_home), render(origins).as_bytes())
}

/// What a process Cogno starts needs for git to read the file: a shell, and a
/// run on this machine's host (`Request::Run`). `count` is the
/// `GIT_CONFIG_COUNT` the process already gets, whose entries stay in place.
/// Empty when this binary cannot be named.
pub fn environment_for(cogno_home: &Path, count: Option<&str>) -> RunEnvironment {
    let Ok(helper) = std::env::current_exe() else {
        return RunEnvironment::default();
    };
    environment(cogno_home, &helper, count)
}

fn environment(cogno_home: &Path, helper: &Path, count: Option<&str>) -> RunEnvironment {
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
    RunEnvironment {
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

/// Where the login of one user of `origin` is kept: the origin with the name
/// before the host, as a remote's url has it.
pub fn login_key(origin: &str, username: &str) -> Option<String> {
    let mut url = reqwest::Url::parse(origin).ok()?;
    url.set_username(username).ok()?;
    Some(url.as_str().trim_end_matches('/').to_string())
}

/// The origin a sign-in kept under `key` is for: `key` is that origin or one
/// of its `login_key`s. `None` for any other spelling.
pub fn origin_of_key(key: &str) -> Option<String> {
    let url = reqwest::Url::parse(key).ok()?;
    let origin = sign_in_origin(&spell(&url)?)?;
    let name = url.username();
    let spelled = if name.is_empty() {
        origin.clone()
    } else {
        origin.replacen("://", &format!("://{name}@"), 1)
    };
    (spelled == key).then_some(origin)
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
    fn a_login_key_names_the_user_and_leads_back_to_the_origin() {
        let origin = "https://git.firma.de:8443";

        for name in ["alice", "alice@firma.de", "a/b:c"] {
            let key = login_key(origin, name).unwrap();
            assert_ne!(key, origin);
            assert_eq!(origin_of_key(&key), Some(origin.to_string()));
        }
        assert_eq!(
            login_key(origin, "alice"),
            Some("https://alice@git.firma.de:8443".into())
        );
        assert_eq!(origin_of_key(origin), Some(origin.into()));
        assert_eq!(origin_of_key("http://alice@git.firma.de"), None);
        assert_eq!(origin_of_key("https://alice:secret@git.firma.de"), None);
        assert_eq!(origin_of_key("https://git.firma.de/repo"), None);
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
