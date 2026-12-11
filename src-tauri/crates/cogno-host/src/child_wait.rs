//! Waiting for a child process that may not end on its own.

use std::process::{Child, ExitStatus};
use std::time::{Duration, Instant};

/// Waits for `child` until `deadline`; past it the child is killed and
/// reaped. `None` when it was killed or could not be waited for.
pub fn wait_until(child: &mut Child, deadline: Instant) -> Option<ExitStatus> {
    loop {
        match child.try_wait() {
            Ok(Some(status)) => return Some(status),
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(25)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
        }
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::process::Command;

    #[test]
    fn a_child_that_ends_in_time_is_waited_for_and_one_that_does_not_is_killed() {
        let mut quick = Command::new("sh").args(["-c", "exit 3"]).spawn().unwrap();
        let status = wait_until(&mut quick, Instant::now() + Duration::from_secs(5));
        assert_eq!(status.and_then(|status| status.code()), Some(3));

        let mut slow = Command::new("sleep").arg("30").spawn().unwrap();
        assert_eq!(
            wait_until(&mut slow, Instant::now() + Duration::from_millis(100)),
            None
        );
    }
}
