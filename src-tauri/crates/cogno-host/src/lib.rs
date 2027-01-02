//! The host: everything Cogno runs on the machine where the shell runs -
//! PTYs, the processes under them, the shells installed there. It runs in
//! the app (`local_host`) and knows no window and no webview: its clients
//! send requests and take events (`protocol`), over a byte stream (`wire`).

mod attachment;
pub mod child_wait;
pub mod console;
pub mod env_vars;
mod environment_builder;
mod files;
mod flow_control;
mod followers;
mod host;
pub mod identity;
mod kept_output;
mod line_editor;
pub mod local_host;
pub mod login_environment;
pub mod once;
pub mod private_file;
pub mod process_group;
#[cfg(windows)]
pub mod process_job;
mod processes;
mod program_status;
pub mod protocol;
mod relay;
pub mod runner;
mod server;
mod sessions;
mod shared_session;
mod shell_integration;
mod shell_process;
mod shell_spawner;
pub mod shells;
#[cfg(windows)]
mod shipped_conpty;
pub mod starter;
pub mod sync;
pub mod wire;

pub use host::EventSink;
