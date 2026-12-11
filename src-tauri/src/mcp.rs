//! `cogno mcp`: an MCP server on stdin and stdout, for a coding agent that
//! runs in a Cogno terminal. It lets the agent work Cogno itself - run an
//! action, see what is open, read and change a setting - in the window that
//! shows its terminal. Each tool call is one question through the host of
//! this machine, the way `cogno action run` asks (`relayed.rs`): the host
//! passes it to the Cogno that shows the terminal, and that Cogno refuses
//! it when it is on another machine.
//!
//! Outside a Cogno terminal there is no window to act in: the server still
//! answers - an agent takes a server that fails to start for a fault - but
//! has no tools.
//!
//! The protocol is JSON-RPC 2.0, one message per line. Only what a server
//! with tools needs is here: `initialize`, `ping`, `tools/list`, `tools/call`.
//! A tool call may wait for the window; it runs on its own thread, so `ping`
//! and the next calls are answered meanwhile.

use std::io::{BufRead, Write};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use cogno_host::once::AskError;
use serde_json::{json, Value};

use crate::relayed::{self, ActionRunStatus, Answer, Question, SHOWN_ELSEWHERE};

/// The protocol version this server speaks when the client names none.
const PROTOCOL_VERSION: &str = "2025-06-18";
/// The versions this server speaks; a client asking for another is told
/// `PROTOCOL_VERSION` and decides itself.
const PROTOCOL_VERSIONS: [&str; 3] = ["2024-11-05", "2025-03-26", PROTOCOL_VERSION];
/// How long a tool call waits for the Cogno that shows the terminal. A bit
/// longer than that Cogno waits for its window.
const PATIENCE: Duration = Duration::from_secs(15);

/// Said when Cogno did not answer in time: it may still do what was asked.
const MAY_STILL_HAPPEN: &str =
    "What was asked may still happen. Check with get_state or read_settings before trying again.";
/// A message longer than this is no request of an agent; it is not kept.
const LONGEST_MESSAGE: usize = 1024 * 1024;

const INVALID_REQUEST: i64 = -32600;
const METHOD_NOT_FOUND: i64 = -32601;
const INVALID_PARAMS: i64 = -32602;
const PARSE_ERROR: i64 = -32700;

/// Serves until stdin closes, and until the calls under way are answered.
/// Returns the exit code.
pub fn run() -> i32 {
    let asker = own_terminal().map(Arc::new);
    let stdout = Arc::new(Mutex::new(std::io::stdout()));
    let mut stdin = std::io::stdin().lock();
    let mut calls: Vec<std::thread::JoinHandle<()>> = Vec::new();
    while let Ok(Some(line)) = read_line(&mut stdin, LONGEST_MESSAGE) {
        let message = match line {
            Line::Text(text) if text.trim().is_empty() => continue,
            Line::Text(text) => serde_json::from_str::<Value>(&text),
            Line::NotText => {
                send(&stdout, &error(Value::Null, PARSE_ERROR, "Not UTF-8"));
                continue;
            }
            Line::TooLong => {
                let refusal = error(Value::Null, INVALID_REQUEST, "The message is too long");
                send(&stdout, &refusal);
                continue;
            }
        };
        let Ok(message) = message else {
            send(&stdout, &error(Value::Null, PARSE_ERROR, "Not JSON"));
            continue;
        };
        if is_tool_call(&message) {
            let (asker, stdout) = (asker.clone(), stdout.clone());
            calls.retain(|call| !call.is_finished());
            calls.push(std::thread::spawn(move || {
                let asker = asker.as_deref().map(|asker| asker as &dyn Ask);
                if let Some(reply) = respond(&message, asker) {
                    send(&stdout, &reply);
                }
            }));
            continue;
        }
        let asker = asker.as_deref().map(|asker| asker as &dyn Ask);
        if let Some(reply) = respond(&message, asker) {
            if !send(&stdout, &reply) {
                break;
            }
        }
    }
    for call in calls {
        let _ = call.join();
    }
    0
}

/// One line of stdin, as far as it can be read.
#[derive(Debug, PartialEq)]
enum Line {
    Text(String),
    NotText,
    TooLong,
}

/// The next line without its line break; `None` once the input ended. A
/// line past `longest` bytes is read to its end and not kept.
fn read_line(input: &mut impl BufRead, longest: usize) -> std::io::Result<Option<Line>> {
    let mut bytes = Vec::new();
    let mut too_long = false;
    let mut read_any = false;
    loop {
        let available = input.fill_buf()?;
        if available.is_empty() {
            break;
        }
        read_any = true;
        let (taken, ended) = match available.iter().position(|&byte| byte == b'\n') {
            Some(at) => (at + 1, true),
            None => (available.len(), false),
        };
        if !too_long {
            bytes.extend_from_slice(&available[..taken]);
            if bytes.len() > longest + 1 {
                too_long = true;
                bytes = Vec::new();
            }
        }
        input.consume(taken);
        if ended {
            break;
        }
    }
    if !read_any {
        return Ok(None);
    }
    if too_long {
        return Ok(Some(Line::TooLong));
    }
    while matches!(bytes.last(), Some(b'\n' | b'\r')) {
        bytes.pop();
    }
    Ok(Some(match String::from_utf8(bytes) {
        Ok(text) => Line::Text(text),
        Err(_) => Line::NotText,
    }))
}

/// Writes one reply as a line; `false` once nobody reads.
fn send(stdout: &Mutex<std::io::Stdout>, reply: &Value) -> bool {
    let mut stdout = stdout
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    writeln!(stdout, "{reply}")
        .and_then(|_| stdout.flush())
        .is_ok()
}

/// A single tool call that wants an answer: it may wait for the window.
fn is_tool_call(message: &Value) -> bool {
    message.get("id").is_some()
        && message.get("method").and_then(Value::as_str) == Some("tools/call")
}

/// Asks the Cogno that shows the agent's terminal. There is none outside a
/// Cogno terminal: there `None` stands where an asker would.
trait Ask {
    fn ask(&self, question: Question) -> Result<Answer, String>;
}

struct HostAsker {
    terminal_id: String,
    /// The host's endpoint file, when it had to be read from the agent.
    endpoint: Option<std::path::PathBuf>,
}

/// The terminal the agent runs in. Its own environment says it, unless the
/// agent started this server with a few variables only (Codex does): then
/// the agent's own environment, which the terminal's shell gave it, says it.
fn own_terminal() -> Option<HostAsker> {
    use cogno_host::env_vars::{COGNO_HOST, COGNO_TERMINAL_ID};
    if let Some(terminal_id) = relayed::own_terminal_id() {
        return Some(HostAsker {
            terminal_id,
            endpoint: None,
        });
    }
    let inherited = crate::ancestor_environment::nearest_with(COGNO_TERMINAL_ID)?;
    let value = |name: &str| {
        inherited
            .iter()
            .find(|(variable, value)| variable == name && !value.is_empty())
            .map(|(_, value)| value.clone())
    };
    Some(HostAsker {
        terminal_id: value(COGNO_TERMINAL_ID)?,
        endpoint: value(COGNO_HOST).map(std::path::PathBuf::from),
    })
}

impl Ask for HostAsker {
    fn ask(&self, question: Question) -> Result<Answer, String> {
        let endpoint = match &self.endpoint {
            Some(endpoint) => endpoint.clone(),
            None => crate::host_endpoint::host_endpoint()
                .map_err(|error| format!("Cogno could not be found: {error}"))?,
        };
        match relayed::ask_terminal(&endpoint, self.terminal_id.clone(), &question, PATIENCE) {
            Ok(Some(answer)) => Ok(answer),
            Ok(None) => Err("Cogno answered in words this one does not know.".into()),
            Err(AskError::Unreached(_)) => Err("Cogno is not running.".into()),
            Err(other) => Err(format!(
                "Cogno did not answer in time ({other}). {MAY_STILL_HAPPEN}"
            )),
        }
    }
}

/// The reply to one message, a batch answered as one; none for
/// notifications.
fn respond(message: &Value, asker: Option<&dyn Ask>) -> Option<Value> {
    match message {
        Value::Array(batch) if batch.is_empty() => {
            Some(error(Value::Null, INVALID_REQUEST, "An empty batch"))
        }
        Value::Array(batch) => {
            let replies: Vec<Value> = batch
                .iter()
                .filter_map(|message| respond_one(message, asker))
                .collect();
            (!replies.is_empty()).then_some(Value::Array(replies))
        }
        message => respond_one(message, asker),
    }
}

fn respond_one(message: &Value, asker: Option<&dyn Ask>) -> Option<Value> {
    if !message.is_object() {
        return Some(error(Value::Null, INVALID_REQUEST, "Not a request"));
    }
    // A notification (no id) is never answered.
    let id = message.get("id")?.clone();
    let method = message.get("method").and_then(Value::as_str).unwrap_or("");
    let params = message.get("params").cloned().unwrap_or(Value::Null);
    let reply = match method {
        "initialize" => result(id, initialize(&params, asker)),
        "ping" => result(id, json!({})),
        "tools/list" => result(id, json!({ "tools": tools(asker) })),
        "tools/call" => match call(&params, asker) {
            Ok(called) => result(id, called),
            Err(message) => error(id, INVALID_PARAMS, &message),
        },
        _ => error(id, METHOD_NOT_FOUND, &format!("Unknown method {method}")),
    };
    Some(reply)
}

fn result(id: Value, result: Value) -> Value {
    json!({ "jsonrpc": "2.0", "id": id, "result": result })
}

fn error(id: Value, code: i64, message: &str) -> Value {
    json!({ "jsonrpc": "2.0", "id": id, "error": { "code": code, "message": message } })
}

fn initialize(params: &Value, asker: Option<&dyn Ask>) -> Value {
    let version = params
        .get("protocolVersion")
        .and_then(Value::as_str)
        .filter(|asked| PROTOCOL_VERSIONS.contains(asked))
        .unwrap_or(PROTOCOL_VERSION);
    let instructions = if asker.is_some() {
        "Works the Cogno terminal app you run in, in the window that shows your terminal: \
         run its actions, see which workspaces, tabs and panes are open, read and change its settings."
    } else {
        "This is not a Cogno terminal, so there is nothing to work here."
    };
    json!({
        "protocolVersion": version,
        "capabilities": { "tools": {} },
        "serverInfo": { "name": "cogno", "version": env!("CARGO_PKG_VERSION") },
        "instructions": instructions,
    })
}

fn tools(asker: Option<&dyn Ask>) -> Value {
    if asker.is_none() {
        return json!([]);
    }
    all_tools()
}

/// Whether `name` is one of the tools this server offers.
fn offered(name: &str) -> bool {
    all_tools()
        .as_array()
        .is_some_and(|tools| tools.iter().any(|tool| tool["name"] == name))
}

fn all_tools() -> Value {
    let nothing = json!({ "type": "object", "properties": {} });
    json!([
        {
            "name": "list_actions",
            "description": "Lists Cogno's actions: name, what it does, and whether it runs now \
                (`dispatched`) or belongs to a feature that is off (`inactive`). \
                Arguments an action takes are named in its description.",
            "inputSchema": nothing,
        },
        {
            "name": "run_action",
            "description": "Runs one of Cogno's actions in the window that shows your terminal, \
                for example `new_tab`, `select_workspace_1` or `open_settings`. \
                Use list_actions for the names.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "name": { "type": "string", "description": "The action's name." },
                    "args": {
                        "type": "array",
                        "items": { "type": "string" },
                        "description": "Arguments, for actions that take some."
                    }
                },
                "required": ["name"]
            },
        },
        {
            "name": "get_state",
            "description": "What is open in the window that shows your terminal: workspaces, \
                their tabs and panes with their folders. Your own pane is marked `own`.",
            "inputSchema": nothing,
        },
        {
            "name": "read_settings",
            "description": "Cogno's settings: key, description, the values it takes, its default \
                and its current value, and whether the user's settings file sets it. \
                Without a query it lists all of them.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "query": {
                        "type": "string",
                        "description": "Words a setting's key or description must contain, \
                            for example `font` or `theme`."
                    }
                }
            },
        },
        {
            "name": "change_setting",
            "description": "Changes one setting, written to the user's settings file as an edit \
                by hand would be. The value is spelled as in that file: `true`, `14`, `paper`, \
                a list as `a, b`. Without a value the setting goes back to its default.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "key": { "type": "string", "description": "The setting's key, e.g. `font.size`." },
                    "value": { "type": "string", "description": "The new value; leave out to reset." }
                },
                "required": ["key"]
            },
        },
    ])
}

fn call(params: &Value, asker: Option<&dyn Ask>) -> Result<Value, String> {
    let tool = params
        .get("name")
        .and_then(Value::as_str)
        .ok_or("A tool call names its tool")?;
    let arguments = params.get("arguments").cloned().unwrap_or(json!({}));
    let Some(asker) = asker else {
        return Ok(tool_error(
            "Not in a Cogno terminal: there is no window to act in.",
        ));
    };
    let question = match tool {
        "list_actions" => Question::ListActions,
        "run_action" => Question::RunAction {
            name: string(&arguments, "name").ok_or("run_action needs a name")?,
            args: action_args(arguments.get("args"))?,
        },
        // Every other tool is what only the window knows: it reads the tool
        // and its arguments as the agent gave them (`agent-questions.service.ts`).
        other if offered(other) => Question::AskWindow {
            request: json!({ "tool": tool, "arguments": arguments }),
        },
        other => return Err(format!("Unknown tool {other}")),
    };
    Ok(match asker.ask(question) {
        Ok(answer) => outcome(tool, answer),
        Err(message) => tool_error(&message),
    })
}

/// The arguments of an action, as the text `cogno action run` would get. An
/// agent may give 42 or true where text is asked; anything else is refused:
/// an action run with fewer arguments than given does something else.
fn action_args(given: Option<&Value>) -> Result<Vec<String>, String> {
    const REFUSAL: &str = "run_action takes args as a list of texts";
    match given {
        None | Some(Value::Null) => Ok(Vec::new()),
        Some(Value::Array(args)) => args
            .iter()
            .map(|arg| match arg {
                Value::String(text) => Ok(text.clone()),
                Value::Number(_) | Value::Bool(_) => Ok(arg.to_string()),
                _ => Err(REFUSAL.to_string()),
            })
            .collect(),
        Some(_) => Err(REFUSAL.to_string()),
    }
}

fn string(arguments: &Value, key: &str) -> Option<String> {
    arguments.get(key).and_then(Value::as_str).map(String::from)
}

/// What the agent is told of Cogno's answer.
fn outcome(tool: &str, answer: Answer) -> Value {
    match answer {
        Answer::Actions { actions } => tool_text(&json!(actions).to_string()),
        Answer::ActionRun { status } => match status {
            ActionRunStatus::Dispatched => tool_text("The action ran."),
            ActionRunStatus::Inactive => tool_error("The action belongs to a feature that is off."),
            ActionRunStatus::NotFound => tool_error("There is no such action. See list_actions."),
            ActionRunStatus::Unknown => {
                tool_error("Cogno answered in words this one does not know.")
            }
        },
        // The window's reply; `{ error }` when it could not do it.
        Answer::Window { reply: Some(reply) } => match reply.get("error").and_then(Value::as_str) {
            Some(message) => tool_error(message),
            None => tool_text(&reply.to_string()),
        },
        Answer::Window { reply: None } => tool_error(&format!(
            "The window that shows this terminal did not answer in time. {MAY_STILL_HAPPEN}"
        )),
        Answer::Refused => tool_error(SHOWN_ELSEWHERE),
        _ => tool_error(&format!("This Cogno does not know {tool} yet.")),
    }
}

fn tool_text(text: &str) -> Value {
    json!({ "content": [{ "type": "text", "text": text }], "isError": false })
}

fn tool_error(text: &str) -> Value {
    json!({ "content": [{ "type": "text", "text": text }], "isError": true })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

    struct Fake {
        answer: Result<Answer, String>,
        asked: RefCell<Vec<Question>>,
    }

    impl Fake {
        fn answering(answer: Result<Answer, String>) -> Self {
            Self {
                answer,
                asked: RefCell::new(vec![]),
            }
        }
    }

    impl Ask for Fake {
        fn ask(&self, question: Question) -> Result<Answer, String> {
            self.asked.borrow_mut().push(question);
            self.answer.clone()
        }
    }

    /// The reply to one line, as `run` gives it.
    fn handle_line(line: &str, asker: Option<&dyn Ask>) -> Option<Value> {
        match serde_json::from_str::<Value>(line) {
            Ok(message) => respond(&message, asker),
            Err(_) => Some(error(Value::Null, PARSE_ERROR, "Not JSON")),
        }
    }

    fn reply(line: &str, asker: Option<&dyn Ask>) -> Value {
        handle_line(line, asker).expect("a reply")
    }

    fn call_line(tool: &str, arguments: Value) -> String {
        json!({ "jsonrpc": "2.0", "id": 7, "method": "tools/call",
                "params": { "name": tool, "arguments": arguments } })
        .to_string()
    }

    #[test]
    fn initialize_takes_the_clients_version_and_offers_tools() {
        let asker = Fake::answering(Ok(Answer::Unknown));
        let answer = reply(
            r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26"}}"#,
            Some(&asker),
        );
        assert_eq!(answer["id"], 1);
        assert_eq!(answer["result"]["protocolVersion"], "2025-03-26");
        assert_eq!(answer["result"]["serverInfo"]["name"], "cogno");
        assert!(answer["result"]["capabilities"]["tools"].is_object());

        let unknown = reply(
            r#"{"jsonrpc":"2.0","id":2,"method":"initialize","params":{"protocolVersion":"2099-01-01"}}"#,
            Some(&asker),
        );
        assert_eq!(unknown["result"]["protocolVersion"], PROTOCOL_VERSION);
    }

    #[test]
    fn a_notification_gets_no_reply() {
        let asker = Fake::answering(Ok(Answer::Unknown));
        assert_eq!(
            handle_line(
                r#"{"jsonrpc":"2.0","method":"notifications/initialized"}"#,
                Some(&asker)
            ),
            None
        );
    }

    #[test]
    fn an_unknown_method_and_broken_json_are_errors() {
        let asker = Fake::answering(Ok(Answer::Unknown));
        let unknown = reply(
            r#"{"jsonrpc":"2.0","id":2,"method":"resources/list"}"#,
            Some(&asker),
        );
        assert_eq!(unknown["error"]["code"], METHOD_NOT_FOUND);
        let broken = reply("{not json", Some(&asker));
        assert_eq!(broken["error"]["code"], PARSE_ERROR);
    }

    #[test]
    fn in_a_cogno_terminal_there_are_tools_and_outside_none() {
        let inside = Fake::answering(Ok(Answer::Unknown));
        let listed = reply(
            r#"{"jsonrpc":"2.0","id":3,"method":"tools/list"}"#,
            Some(&inside),
        );
        let names: Vec<&str> = listed["result"]["tools"]
            .as_array()
            .unwrap()
            .iter()
            .map(|tool| tool["name"].as_str().unwrap())
            .collect();
        assert_eq!(
            names,
            [
                "list_actions",
                "run_action",
                "get_state",
                "read_settings",
                "change_setting"
            ]
        );

        let listed = reply(r#"{"jsonrpc":"2.0","id":3,"method":"tools/list"}"#, None);
        assert_eq!(listed["result"]["tools"], json!([]));
        let called = reply(&call_line("get_state", json!({})), None);
        assert_eq!(called["result"]["isError"], true);
    }

    #[test]
    fn run_action_asks_as_cogno_action_run_does() {
        let asker = Fake::answering(Ok(Answer::ActionRun {
            status: ActionRunStatus::Dispatched,
        }));
        let called = reply(
            &call_line(
                "run_action",
                json!({ "name": "select_tab_1", "args": ["x"] }),
            ),
            Some(&asker),
        );
        assert_eq!(called["result"]["isError"], false);
        assert_eq!(
            asker.asked.borrow()[0],
            Question::RunAction {
                name: "select_tab_1".into(),
                args: vec!["x".into()]
            }
        );
    }

    #[test]
    fn run_action_takes_numbers_as_text_and_refuses_what_is_no_text() {
        let asker = Fake::answering(Ok(Answer::ActionRun {
            status: ActionRunStatus::Dispatched,
        }));
        reply(
            &call_line("run_action", json!({ "name": "a", "args": [42, true] })),
            Some(&asker),
        );
        assert_eq!(
            asker.asked.borrow()[0],
            Question::RunAction {
                name: "a".into(),
                args: vec!["42".into(), "true".into()]
            }
        );

        for args in [json!("x"), json!([["x"]])] {
            let refused = reply(
                &call_line("run_action", json!({ "name": "a", "args": args })),
                Some(&asker),
            );
            assert!(refused.get("error").is_some());
        }
        assert_eq!(asker.asked.borrow().len(), 1);
    }

    #[test]
    fn a_setting_change_goes_to_the_window_and_its_refusal_back_to_the_agent() {
        let asker = Fake::answering(Ok(Answer::Window {
            reply: Some(json!({ "error": "color.theme: One of cogno, paper" })),
        }));
        let called = reply(
            &call_line(
                "change_setting",
                json!({ "key": "color.theme", "value": "pink" }),
            ),
            Some(&asker),
        );
        assert_eq!(called["result"]["isError"], true);
        assert_eq!(
            called["result"]["content"][0]["text"],
            "color.theme: One of cogno, paper"
        );
        assert_eq!(
            asker.asked.borrow()[0],
            Question::AskWindow {
                request: json!({
                    "tool": "change_setting",
                    "arguments": { "key": "color.theme", "value": "pink" }
                })
            }
        );
    }

    #[test]
    fn what_the_window_answers_goes_to_the_agent_as_it_is() {
        let asker = Fake::answering(Ok(Answer::Window {
            reply: Some(json!({ "changed": "font.size", "value": "16" })),
        }));
        let called = reply(
            &call_line(
                "change_setting",
                json!({ "key": "font.size", "value": "16" }),
            ),
            Some(&asker),
        );
        assert_eq!(called["result"]["isError"], false);
        assert_eq!(
            called["result"]["content"][0]["text"],
            r#"{"changed":"font.size","value":"16"}"#
        );
    }

    #[test]
    fn a_window_that_does_not_answer_in_time_may_still_act() {
        let asker = Fake::answering(Ok(Answer::Window { reply: None }));
        let called = reply(
            &call_line("change_setting", json!({ "key": "a" })),
            Some(&asker),
        );
        assert_eq!(called["result"]["isError"], true);
        assert!(called["result"]["content"][0]["text"]
            .as_str()
            .unwrap()
            .ends_with(MAY_STILL_HAPPEN));
    }

    #[test]
    fn an_unknown_tool_is_an_error_and_asks_nobody() {
        let asker = Fake::answering(Ok(Answer::Unknown));
        let called = reply(&call_line("delete_everything", json!({})), Some(&asker));
        assert_eq!(called["error"]["code"], INVALID_PARAMS);
        assert!(asker.asked.borrow().is_empty());
    }

    #[test]
    fn a_batch_is_answered_as_one_and_what_is_no_request_is_refused() {
        let asker = Fake::answering(Ok(Answer::Unknown));
        let batch = reply(
            r#"[{"jsonrpc":"2.0","id":1,"method":"ping"},
                {"jsonrpc":"2.0","method":"notifications/initialized"},
                {"jsonrpc":"2.0","id":2,"method":"ping"}]"#,
            Some(&asker),
        );
        let ids: Vec<&Value> = batch.as_array().unwrap().iter().map(|r| &r["id"]).collect();
        assert_eq!(ids, [&json!(1), &json!(2)]);

        assert_eq!(reply("[]", Some(&asker))["error"]["code"], INVALID_REQUEST);
        assert_eq!(reply("5", Some(&asker))["error"]["code"], INVALID_REQUEST);
        assert_eq!(
            handle_line(
                r#"[{"jsonrpc":"2.0","method":"notifications/initialized"}]"#,
                Some(&asker)
            ),
            None
        );
    }

    #[test]
    fn lines_are_read_as_bytes_and_a_bad_or_long_one_does_not_end_the_input() {
        let mut input: &[u8] = b"{\"a\":1}\r\n\xff\xfe\n0123456789\nlast";
        let lines: Vec<Line> = std::iter::from_fn(|| read_line(&mut input, 8).unwrap()).collect();
        assert_eq!(
            lines,
            [
                Line::Text(r#"{"a":1}"#.into()),
                Line::NotText,
                Line::TooLong,
                Line::Text("last".into()),
            ]
        );
    }

    #[test]
    fn a_terminal_another_machine_shows_is_refused() {
        let asker = Fake::answering(Ok(Answer::Refused));
        let called = reply(&call_line("get_state", json!({})), Some(&asker));
        assert_eq!(called["result"]["isError"], true);
        assert_eq!(called["result"]["content"][0]["text"], SHOWN_ELSEWHERE);
    }

    #[test]
    fn cogno_not_running_is_a_tool_error_not_a_crash() {
        let asker = Fake::answering(Err("Cogno is not running.".into()));
        let called = reply(&call_line("list_actions", json!({})), Some(&asker));
        assert_eq!(called["result"]["isError"], true);
        assert_eq!(
            called["result"]["content"][0]["text"],
            "Cogno is not running."
        );
    }
}
