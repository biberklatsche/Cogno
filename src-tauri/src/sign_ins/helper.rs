//! Cogno as git's credential helper (gitcredentials(7)), both ends of it.
//!
//! The helper side: git starts this binary as `cogno git-credential
//! get|store|erase`. It reads what git asks on stdin, asks the running Cogno
//! through the host of this machine and prints the answer. It holds no token itself and
//! exits 0 whatever happens: a helper that says nothing is one git simply
//! moves past.
//!
//! The app side (`answer`) decides what git gets. An origin signed in here
//! gets its token from the backend alone. Any other origin is the business of
//! the run that asked: its window signs in or takes a typed credential. Git
//! typed in a terminal gets no answer for such an origin and asks there
//! itself.

use super::{git_config, now, Credential, SignIns};
use crate::commands::run_questions::{Asked, RunQuestions, SESSION_ENV, TOKEN_ENV};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::io::Read;
use std::sync::Mutex;
use tauri::{AppHandle, Manager};

/// How long the helper waits for the app: longer than any question to a
/// window stays open, so the app ends the wait and not the helper.
const HELPER_WAIT: std::time::Duration = std::time::Duration::from_secs(60 * 60);
/// Git's operations (gitcredentials(7)) this helper acts on. `store` says that
/// a credential worked: what was typed in a run counts from then on. A request
/// with any other operation is none: the helper sends nothing, the app reads
/// none.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Operation {
    Get,
    Store,
    Erase,
}

impl Operation {
    fn named(name: &str) -> Option<Self> {
        match name {
            "get" => Some(Self::Get),
            "store" => Some(Self::Store),
            "erase" => Some(Self::Erase),
            _ => None,
        }
    }
}

/// The kind of question a credential request is; the payload names the origin.
const CREDENTIAL_KIND: &str = "credential";
/// The kind that tells the run git reported its credential for an origin as
/// rejected. Asked like a question, so the run has heard of it before git
/// ends: its failure then needs no message read to be understood.
const REJECTED_KIND: &str = "credential_rejected";

/// What the window answers to a credential request.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
enum WindowAnswer {
    /// The person signed in in the browser; the backend holds the token.
    SignedIn,
    /// Typed by hand, handed to git as it is; once it worked kept as a
    /// sign-in with `remember`, else for an hour.
    Typed {
        username: String,
        password: String,
        remember: bool,
    },
}

/// How long a credential typed by hand is handed out again: one push must not
/// ask for every fetch that follows.
const TYPED_SECONDS: u64 = 60 * 60;

/// What the helper asks the running Cogno.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Request {
    pub operation: Operation,
    pub protocol: Option<String>,
    pub host: Option<String>,
    /// The name git already has for the request, from the remote's url.
    pub username: Option<String>,
    /// The credential git reports as rejected (`erase`) or as working (`store`).
    pub password: Option<String>,
}

/// What git gets back.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Reply {
    Credential {
        username: String,
        password: String,
    },
    /// Git goes on as if this helper were not there: to the next helper, then
    /// to its own prompt.
    Nothing,
    /// The person refused: git must not go on to ask through askpass.
    Quit,
}

impl From<Credential> for Reply {
    fn from(credential: Credential) -> Self {
        Reply::Credential {
            username: credential.username,
            password: credential.password,
        }
    }
}

/// A credential typed by hand.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Login {
    origin: String,
    /// The user git named when it asked; the person may have typed another.
    asked: Option<String>,
    credential: Credential,
    /// Whether to keep it as a sign-in once it worked.
    remember: bool,
    /// The second it is forgotten at.
    until: u64,
    /// The run it was typed in, until git reports that it worked. A host may
    /// turn a login down without git calling it rejected (a token without the
    /// right scope): no other run may get it then, or nobody is asked again.
    unproven_in: Option<String>,
}

impl Login {
    fn is_for(&self, username: Option<&str>) -> bool {
        match &self.asked {
            Some(asked) => username == Some(asked.as_str()),
            None => username.is_none_or(|name| name == self.credential.username),
        }
    }
}

/// Credentials typed by hand. Kept in memory only: one the person asked to
/// keep becomes a sign-in (`keep_typed`).
#[derive(Default)]
pub struct Typed(Mutex<Vec<Login>>);

impl Typed {
    /// Takes the place of what was typed for the same question before.
    fn add(&self, login: Login) {
        let mut typed = self.0.lock().unwrap();
        typed.retain(|other| other.origin != login.origin || other.asked != login.asked);
        typed.push(login);
    }

    /// The credential typed for `origin` that `session` may use; when git
    /// names a user, only that user's.
    fn get(&self, origin: &str, username: Option<&str>, session: &str) -> Option<Credential> {
        let mut typed = self.0.lock().unwrap();
        typed.retain(|login| login.until > now());
        typed
            .iter()
            .find(|login| {
                login.origin == origin
                    && login.is_for(username)
                    && login
                        .unproven_in
                        .as_deref()
                        .is_none_or(|run| run == session)
            })
            .map(|login| login.credential.clone())
    }

    /// Git reported `password` as working for `origin`: the login typed in
    /// `session`, if it was that one.
    fn proven(&self, origin: &str, password: &str, session: &str) -> Option<Login> {
        let mut typed = self.0.lock().unwrap();
        let login = typed.iter_mut().find(|login| {
            login.origin == origin
                && login.credential.password == password
                && login.unproven_in.as_deref() == Some(session)
        })?;
        login.unproven_in = None;
        Some(login.clone())
    }

    /// The run `session` is over: what never worked in it is of no use to another.
    pub fn run_ended(&self, session: &str) {
        self.0
            .lock()
            .unwrap()
            .retain(|login| login.unproven_in.as_deref() != Some(session));
    }

    /// Git reported `password` as rejected for `origin`.
    fn forget(&self, origin: &str, password: &str) {
        self.0
            .lock()
            .unwrap()
            .retain(|login| login.origin != origin || login.credential.password != password);
    }
}

/// Answers the helper. `session` is the runner session git runs in; `None`
/// for git typed in a terminal.
pub async fn answer(app: &AppHandle, session: Option<&str>, request: Request) -> Reply {
    let (Some(protocol), Some(host)) = (&request.protocol, &request.host) else {
        return Reply::Nothing;
    };
    let Some(origin) = git_config::origin_of(protocol, host) else {
        return Reply::Nothing;
    };
    let sign_ins = app.state::<SignIns>();
    let typed = app.state::<Typed>();
    let questions = app.state::<RunQuestions>();

    if request.operation == Operation::Store {
        if let (Some(session), Some(password)) = (session, &request.password) {
            if let Some(login) = typed.proven(&origin, password, session) {
                let asked = login.asked.as_deref();
                if login.remember && sign_ins.keep_typed(&origin, asked, &login.credential).await {
                    typed.forget(&origin, password);
                }
            }
        }
        return Reply::Nothing;
    }

    if request.operation == Operation::Erase {
        if let Some(password) = &request.password {
            typed.forget(&origin, password);
            sign_ins.rejected(&origin, password).await;
        }
        if let Some(session) = session {
            questions
                .tell(
                    app,
                    session,
                    REJECTED_KIND,
                    serde_json::json!({ "origin": origin }),
                )
                .await;
        }
        return Reply::Nothing;
    }

    let username = request.username.as_deref();
    if let Some(credential) = sign_ins.credential(&origin, username).await {
        return credential.into();
    }
    // Git typed in a terminal gets what is signed in and nothing else: what
    // a run's dialog took belongs to the runs, and git asks in the terminal.
    let Some(session) = session else {
        return Reply::Nothing;
    };
    if let Some(credential) = typed.get(&origin, username, session) {
        return credential.into();
    }
    let answer = match questions
        .ask(
            app,
            session,
            CREDENTIAL_KIND,
            serde_json::json!({ "origin": origin, "username": username }),
        )
        .await
    {
        Asked::Answered(answer) => serde_json::from_value::<WindowAnswer>(answer).ok(),
        Asked::Refused => None,
        // The run has nobody for credentials, or is over: git goes on.
        Asked::Unanswered => return Reply::Nothing,
    };
    match answer {
        Some(WindowAnswer::SignedIn) => match sign_ins.credential(&origin, username).await {
            Some(credential) => credential.into(),
            None => Reply::Quit,
        },
        Some(WindowAnswer::Typed {
            username,
            password,
            remember,
        }) => {
            let credential = Credential { username, password };
            // What git could not be told is not kept either: it would be
            // handed out for an hour and never arrive, and nobody asked again.
            if !tellable(&credential.username, &credential.password) {
                return Reply::Nothing;
            }
            typed.add(Login {
                origin,
                asked: request.username.clone(),
                credential: credential.clone(),
                remember,
                until: now() + TYPED_SECONDS,
                unproven_in: Some(session.to_string()),
            });
            credential.into()
        }
        None => Reply::Quit,
    }
}

/// What git wrote: `key=value` lines up to an empty one.
fn parse(input: &str) -> HashMap<String, String> {
    input
        .lines()
        .take_while(|line| !line.is_empty())
        .filter_map(|line| line.split_once('='))
        .map(|(key, value)| (key.to_string(), value.to_string()))
        .collect()
}

/// Whether git can be told this name and password: a value with a line
/// break could smuggle a second attribute in.
fn tellable(username: &str, password: &str) -> bool {
    !format!("{username}{password}").contains(['\n', '\r', '\0'])
}

/// What git reads back. An answer that cannot be told is not given at all.
fn render(reply: &Reply) -> String {
    match reply {
        Reply::Credential { username, password } if tellable(username, password) => {
            format!("username={username}\npassword={password}\n")
        }
        Reply::Credential { .. } | Reply::Nothing => String::new(),
        Reply::Quit => "quit=1\n".to_string(),
    }
}

pub fn run_helper(operation: &str) -> i32 {
    let mut input = String::new();
    let _ = std::io::stdin().read_to_string(&mut input);
    let Some(operation) = Operation::named(operation) else {
        return 0;
    };
    let mut asked = parse(&input);
    let session = std::env::var(SESSION_ENV).ok();
    let request = Request {
        operation,
        protocol: asked.remove("protocol"),
        host: asked.remove("host"),
        username: asked.remove("username"),
        password: asked.remove("password"),
    };
    // Git says after every access that its credential worked. Only a run can
    // have had one typed; git in a terminal need not bother the app.
    if operation == Operation::Store && session.is_none() {
        return 0;
    }
    // A rejection matters to the run it happened in, or by the credential
    // that was rejected; with neither there is nothing to tell.
    if operation == Operation::Erase && session.is_none() && request.password.is_none() {
        return 0;
    }
    print!("{}", render(&ask_app(session, request)));
    0
}

/// The terminal of the session a paired machine's run belongs to
/// (`Host::run`), or the one git runs in. The run's comes first: the app may
/// itself have been started in a terminal.
fn terminal_git_runs_for() -> Option<String> {
    use cogno_host::env_vars::{COGNO_RUN_TERMINAL, COGNO_TERMINAL_ID};
    [COGNO_RUN_TERMINAL, COGNO_TERMINAL_ID]
        .into_iter()
        .filter_map(|name| std::env::var(name).ok())
        .find(|terminal_id| !terminal_id.is_empty())
}

/// Asks the Cogno that started what git runs in: the run's, under the run's
/// token, or the one the terminal's shell belongs to - on the machine git
/// runs on, whoever shows that terminal. `Nothing` when there is nobody to
/// ask or no answer came.
fn ask_app(session: Option<String>, request: Request) -> Reply {
    use crate::relayed::{self, Answer, Question};
    use cogno_host::protocol::Addressee;

    let (to, token) = match session {
        Some(session) => (
            Addressee::PromptSession { session },
            Some(std::env::var(TOKEN_ENV).unwrap_or_default()),
        ),
        // In a terminal, or in a run a paired machine started for one.
        None => match terminal_git_runs_for() {
            Some(terminal_id) => (Addressee::TerminalOwner { terminal_id }, None),
            None => return Reply::Nothing,
        },
    };
    let Ok(endpoint) = crate::host_endpoint::host_endpoint() else {
        return Reply::Nothing;
    };
    let question = relayed::encode(&Question::Credential { token, request });
    let deadline = std::time::Instant::now() + HELPER_WAIT;
    let answered = cogno_host::once::ask(&endpoint, to, question, Some(deadline));
    match answered.ok().and_then(|answer| relayed::decode(&answer)) {
        Some(Answer::Credential { reply }) => reply,
        _ => Reply::Nothing,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const ORIGIN: &str = "https://gitlab.com";

    fn credential(password: &str) -> Credential {
        Credential {
            username: "me".into(),
            password: password.into(),
        }
    }

    #[test]
    fn reads_gits_attributes_up_to_the_empty_line() {
        let asked = parse(
            "protocol=https\nhost=gitlab.com:8443\nwwwauth[]=Basic realm=\"GitLab\"\n\nignored=1\n",
        );

        assert_eq!(asked.get("protocol").map(String::as_str), Some("https"));
        assert_eq!(
            asked.get("host").map(String::as_str),
            Some("gitlab.com:8443")
        );
        assert_eq!(
            asked.get("wwwauth[]").map(String::as_str),
            Some("Basic realm=\"GitLab\"")
        );
        assert!(!asked.contains_key("ignored"));
    }

    #[test]
    fn acts_on_gits_three_operations_and_on_nothing_else() {
        assert_eq!(Operation::named("get"), Some(Operation::Get));
        assert_eq!(Operation::named("erase"), Some(Operation::Erase));
        assert_eq!(Operation::named("store"), Some(Operation::Store));
        assert_eq!(Operation::named("capability"), None);
        assert_eq!(Operation::named(""), None);
    }

    #[test]
    fn a_request_with_another_operation_is_none_for_the_app() {
        let asked = |operation: &str| {
            serde_json::from_value::<Request>(serde_json::json!({
                "operation": operation,
                "protocol": "https",
                "host": "gitlab.com",
                "username": null,
                "password": null,
            }))
        };

        assert_eq!(asked("get").unwrap().operation, Operation::Get);
        assert_eq!(asked("erase").unwrap().operation, Operation::Erase);
        assert!(asked("capability").is_err());
    }

    #[test]
    fn prints_what_git_reads_back() {
        assert_eq!(
            render(&Reply::from(credential("token"))),
            "username=me\npassword=token\n"
        );
        assert_eq!(render(&Reply::Nothing), "");
        assert_eq!(render(&Reply::Quit), "quit=1\n");
    }

    #[test]
    fn a_credential_with_a_line_break_cannot_be_told() {
        assert!(tellable("me", "token"));
        assert!(!tellable("me", "token\n"));
        assert!(!tellable("me\r", "token"));
    }

    #[test]
    fn an_answer_that_would_add_a_line_is_not_given() {
        assert_eq!(render(&Reply::from(credential("x\nquit=1"))), "");
    }

    #[test]
    fn a_reply_reads_the_same_on_both_ends() {
        for reply in [
            Reply::from(credential("token")),
            Reply::Nothing,
            Reply::Quit,
        ] {
            let wire = serde_json::json!(reply);
            assert_eq!(serde_json::from_value::<Reply>(wire).unwrap(), reply);
        }
    }

    fn login(password: &str) -> Login {
        Login {
            origin: ORIGIN.into(),
            asked: None,
            credential: credential(password),
            remember: false,
            until: now() + TYPED_SECONDS,
            unproven_in: Some("run".into()),
        }
    }

    #[test]
    fn a_typed_credential_is_handed_out_until_git_reports_it_rejected() {
        let typed = Typed::default();
        typed.add(login("token"));

        assert_eq!(typed.get(ORIGIN, None, "run"), Some(credential("token")));
        assert_eq!(
            typed.get(ORIGIN, Some("me"), "run"),
            Some(credential("token"))
        );
        assert_eq!(typed.get(ORIGIN, Some("somebody-else"), "run"), None);
        typed.forget(ORIGIN, "another");
        assert_eq!(typed.get(ORIGIN, None, "run"), Some(credential("token")));

        typed.forget(ORIGIN, "token");
        assert_eq!(typed.get(ORIGIN, None, "run"), None);
    }

    #[test]
    fn another_run_gets_a_typed_credential_only_once_it_worked() {
        let typed = Typed::default();
        typed.add(login("token"));

        assert_eq!(typed.get(ORIGIN, None, "next"), None);
        assert_eq!(typed.proven(ORIGIN, "another", "run"), None);
        assert_eq!(typed.proven(ORIGIN, "token", "next"), None);
        assert!(typed.proven(ORIGIN, "token", "run").is_some());

        assert_eq!(typed.get(ORIGIN, None, "next"), Some(credential("token")));
        // Git says so after every access; it is news once.
        assert_eq!(typed.proven(ORIGIN, "token", "run"), None);
    }

    #[test]
    fn the_end_of_a_run_leaves_only_what_worked_in_it() {
        let typed = Typed::default();
        typed.add(login("token"));
        typed.run_ended("another");
        assert!(typed.proven(ORIGIN, "token", "run").is_some());
        typed.run_ended("run");
        assert_eq!(typed.get(ORIGIN, None, "next"), Some(credential("token")));

        typed.add(login("token"));
        typed.run_ended("run");
        assert!(typed.0.lock().unwrap().is_empty());
    }

    #[test]
    fn a_credential_typed_for_a_user_git_named_answers_that_question_again() {
        let typed = Typed::default();
        typed.add(Login {
            asked: Some("myorg".into()),
            ..login("token")
        });

        assert_eq!(
            typed.get(ORIGIN, Some("myorg"), "run"),
            Some(credential("token"))
        );
        assert_eq!(typed.get(ORIGIN, Some("somebody-else"), "run"), None);
    }

    #[test]
    fn a_typed_credential_is_forgotten_when_its_time_is_up() {
        let typed = Typed::default();
        typed.add(Login {
            until: now() - 1,
            ..login("token")
        });

        assert_eq!(typed.get(ORIGIN, None, "run"), None);
        assert!(typed.0.lock().unwrap().is_empty());
    }
}
