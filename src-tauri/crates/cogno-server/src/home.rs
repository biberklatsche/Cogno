//! The home of `cogno-server`, `~/.cogno-server`: its identity, the paired
//! machines, the host's endpoint file and the socket its commands use. It is
//! apart from the app's home, so the two never get in each other's way.

use std::os::unix::fs::{DirBuilderExt, MetadataExt};
use std::path::{Path, PathBuf};

const HOME_DIRECTORY_NAME: &str = ".cogno-server";

pub fn path() -> Result<PathBuf, String> {
    let user_home = dirs::home_dir().ok_or("Could not find your home directory.")?;
    Ok(user_home.join(HOME_DIRECTORY_NAME))
}

/// The program runs with the rights of the user who starts it: what someone
/// may do on the server is what that user may do.
pub fn refuse_root() -> Result<(), String> {
    // SAFETY: takes nothing and cannot fail.
    if unsafe { libc::geteuid() } == 0 {
        return Err("cogno-server does not run as root. \
             Start it as the user whose shells it opens."
            .to_string());
    }
    Ok(())
}

/// Makes sure the home is there and this user's alone. Others use this
/// machine too: a home they can open gives them the key and the socket.
pub fn open(home: &Path) -> Result<(), String> {
    let shown = home.display();
    let created = std::fs::DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(home);
    created.map_err(|error| format!("Could not create {shown}: {error}"))?;
    // Not what a link points to: the folder itself is checked.
    let found = std::fs::symlink_metadata(home)
        .map_err(|error| format!("Could not read {shown}: {error}"))?;
    if !found.is_dir() {
        return Err(format!("{shown} is not a folder."));
    }
    // SAFETY: takes nothing and cannot fail.
    if found.uid() != unsafe { libc::geteuid() } {
        return Err(format!("{shown} belongs to another user."));
    }
    if found.mode() & 0o077 != 0 {
        return Err(format!(
            "Others can open {shown}. Close it to them with: chmod 700 {shown}"
        ));
    }
    Ok(())
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    /// A folder of this test's own. Short: a socket's path may not be long.
    pub(crate) fn temp() -> PathBuf {
        let name = uuid::Uuid::new_v4().simple().to_string();
        std::env::temp_dir().join(format!("cs-{}", &name[..8]))
    }

    #[test]
    fn a_new_home_is_this_users_alone() {
        let home = temp().join("home");

        open(&home).unwrap();

        let mode = std::fs::metadata(&home).unwrap().permissions().mode();
        assert_eq!(mode & 0o777, 0o700);
    }

    #[test]
    fn a_home_others_can_open_is_refused_with_what_to_do() {
        let home = temp();
        std::fs::create_dir_all(&home).unwrap();
        std::fs::set_permissions(&home, std::fs::Permissions::from_mode(0o750)).unwrap();

        let refused = open(&home).unwrap_err();

        assert!(refused.contains("chmod 700"), "{refused}");
    }

    #[test]
    fn a_link_in_place_of_the_home_is_refused() {
        let folder = temp();
        std::fs::create_dir_all(&folder).unwrap();
        let home = temp();
        std::os::unix::fs::symlink(&folder, &home).unwrap();

        assert!(open(&home).is_err());
    }
}
