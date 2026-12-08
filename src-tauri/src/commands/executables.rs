//! Where a program the user runs in a terminal lives: looked up in the PATH a
//! shell started now would get (`login_environment::current_path`), not in
//! the app's own, which on macOS and Linux is often shorter and on Windows is
//! as old as the app.

use std::collections::HashMap;

/// For each name that is found, the full path of its program. One PATH
/// lookup for all names: on Unix that is a login shell started per call.
#[tauri::command]
pub async fn find_executables(names: Vec<String>) -> HashMap<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let path = super::login_environment::current_path();
        find_in(&names, path.as_deref())
    })
    .await
    .unwrap_or_default()
}

fn find_in(names: &[String], path: Option<&str>) -> HashMap<String, String> {
    let Some(path) = path else {
        return HashMap::new();
    };
    let cwd = std::env::temp_dir();
    names
        .iter()
        .filter_map(|name| {
            // `which` adds the PATHEXT endings on Windows (`codex` finds `codex.cmd`).
            which::which_in(name, Some(path), &cwd)
                .ok()
                .map(|found| (name.clone(), found.display().to_string()))
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn folder_with_program(name: &str) -> std::path::PathBuf {
        let folder =
            std::env::temp_dir().join(format!("cogno-executables-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&folder).unwrap();
        let file = folder.join(if cfg!(windows) {
            format!("{}.exe", name)
        } else {
            name.to_string()
        });
        fs::write(&file, "").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&file, fs::Permissions::from_mode(0o755)).unwrap();
        }
        folder
    }

    #[test]
    fn finds_a_program_in_the_given_path_and_leaves_out_the_rest() {
        let folder = folder_with_program("cogno-test-agent");
        let path = folder.display().to_string();

        let found = find_in(
            &[
                "cogno-test-agent".to_string(),
                "cogno-no-such-agent".to_string(),
            ],
            Some(&path),
        );

        assert_eq!(found.len(), 1);
        assert!(found["cogno-test-agent"].starts_with(&path));
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn without_a_path_nothing_is_found() {
        assert!(find_in(&["sh".to_string()], None).is_empty());
    }
}
