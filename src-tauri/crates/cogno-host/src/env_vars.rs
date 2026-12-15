//! The names of the environment variables Cogno sets for a shell. The shell
//! integration scripts and the `cogno` command line read them by these names.

/// Set to `1`: the shell runs in Cogno.
pub const COGNO: &str = "COGNO";
pub const TERM: &str = "TERM";
pub const TERM_PROGRAM: &str = "TERM_PROGRAM";
pub const PATH: &str = "PATH";
pub const LANG: &str = "LANG";
/// Where zsh looks for its `.zshrc`.
pub const ZDOTDIR: &str = "ZDOTDIR";

/// Tells one start of a shell from every other.
pub const COGNO_SESSION_ID: &str = "COGNO_SESSION_ID";
/// The app's terminal the shell belongs to.
pub const COGNO_TERMINAL_ID: &str = "COGNO_TERMINAL_ID";
/// The endpoint file of the host that runs the shell: a `cogno` typed in it
/// reaches that host, whatever build it is.
pub const COGNO_HOST: &str = "COGNO_HOST";
/// Set only with shell integration: where its scripts lie.
pub const COGNO_INTEGRATION_ROOT: &str = "COGNO_INTEGRATION_ROOT";
/// What a shell's integration vouches for what it says with; the app knows it
/// by the same name (`SESSION_TOKEN_VARIABLE`).
pub const COGNO_SESSION_TOKEN: &str = "COGNO_SESSION_TOKEN";
pub const COGNO_LOG_DIR: &str = "COGNO_LOG_DIR";
pub const COGNO_ALLOW_USER_RC: &str = "COGNO_ALLOW_USER_RC";
pub const COGNO_LOGIN_PATH: &str = "COGNO_LOGIN_PATH";
pub const COGNO_PATH_PREFIX: &str = "COGNO_PATH_PREFIX";
pub const COGNO_WORKING_DIR: &str = "COGNO_WORKING_DIR";
pub const COGNO_CLI_PATH: &str = "COGNO_CLI_PATH";
/// PowerShell: the named pipe its integration takes line editor actions on.
pub const COGNO_LINE_EDITOR_PIPE_NAME: &str = "COGNO_LINE_EDITOR_PIPE_NAME";
/// zsh: the FIFO its integration takes line editor actions on.
pub const COGNO_LINE_EDITOR_PIPE: &str = "COGNO_LINE_EDITOR_PIPE";
/// bash: the file its integration reads a line editor action from.
pub const COGNO_LINE_EDITOR_FILE: &str = "COGNO_LINE_EDITOR_FILE";

/// Set for a process a run started (`Request::Run`), not for a shell: the
/// helpers it asks through read them (askpass, git's credential helper).
/// The prompt session of a run a window of this machine started, and the
/// token its processes present with what they ask.
pub const COGNO_RUN_SESSION: &str = "COGNO_RUN_SESSION";
pub const COGNO_RUN_TOKEN: &str = "COGNO_RUN_TOKEN";
/// The terminal of the session a paired machine's run belongs to: what git
/// asks there goes to the Cogno that session belongs to, on this machine.
pub const COGNO_RUN_TERMINAL: &str = "COGNO_RUN_TERMINAL";
/// Where git and ssh ask when they have no terminal, whether ssh does so
/// even when it has one, and whether git may ask in one.
pub const GIT_ASKPASS: &str = "GIT_ASKPASS";
pub const SSH_ASKPASS: &str = "SSH_ASKPASS";
pub const SSH_ASKPASS_REQUIRE: &str = "SSH_ASKPASS_REQUIRE";
pub const GIT_TERMINAL_PROMPT: &str = "GIT_TERMINAL_PROMPT";
/// Whether Git Credential Manager may open its own window to ask.
pub const GCM_INTERACTIVE: &str = "GCM_INTERACTIVE";
