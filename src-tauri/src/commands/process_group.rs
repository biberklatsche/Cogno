//! A child started with everything it starts in turn: in a process group of
//! its own on Unix, in a job object on Windows. Ending it ends them all, so a
//! timeout leaves nothing behind - git's ssh, a credential helper waiting on
//! a browser, the node process behind an agent's `.cmd`.

use std::io;
use std::process::{Child, Command};

#[cfg(windows)]
use cogno_host::process_job::ProcessJob;
#[cfg(unix)]
use std::os::unix::process::CommandExt;

pub(crate) struct GroupChild {
    pub child: Child,
    #[cfg(windows)]
    job: Option<ProcessJob>,
}

impl GroupChild {
    /// Starts `command`, with the stdio it was given.
    pub fn spawn(command: &mut Command) -> io::Result<Self> {
        #[cfg(unix)]
        command.process_group(0);
        let child = command.spawn()?;
        // A command that cannot join a job (a restricted job around Cogno
        // itself) still runs; ending it then ends the command alone.
        #[cfg(windows)]
        let job = match ProcessJob::tracking(child.id()) {
            Ok(job) => Some(job),
            Err(error) => {
                log::warn!(
                    target: "command_runner",
                    "pid={} could not join a job object: {}",
                    child.id(),
                    error
                );
                None
            }
        };
        Ok(Self {
            child,
            #[cfg(windows)]
            job,
        })
    }

    /// Ends the child and everything it started, and reaps the child.
    pub fn end(&mut self) {
        // The group's id is the child's (process_group(0)).
        #[cfg(unix)]
        unsafe {
            libc::kill(-(self.child.id() as i32), libc::SIGKILL);
        }
        #[cfg(windows)]
        if let Some(job) = &self.job {
            job.terminate();
        }
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}
