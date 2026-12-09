//! For a process that has one question to ask through this machine's host
//! and nothing else to do with it: `cogno action run` typed in a terminal,
//! the askpass helper git and ssh start. Without a Cogno that runs there is
//! nobody to ask.

use std::io;
use std::net::TcpStream;
use std::path::Path;
use std::time::{Duration, Instant};

use crate::local_host;
use crate::protocol::{Addressee, HostError, HostErrorCode, Request, Response};
use crate::wire::{self, ClientHello, ClientMessage, HostMessage};

/// How long the hellos, and writing what is asked, may take: a host that
/// stalls must not hold up a prompt.
const EXCHANGE_PATIENCE: Duration = Duration::from_secs(2);
/// The id of the one request `ask` makes.
const QUESTION_ID: u64 = 1;

/// Why `ask` brought back no answer.
#[derive(Debug)]
pub enum AskError {
    /// No host took the question: nothing was asked.
    Unreached(io::Error),
    /// A host is there, but speaks no version this one does: nothing was
    /// asked either.
    Incompatible(io::Error),
    /// Asked, but no answer came - in time, or before the host hung up.
    /// The one asked may have acted on it all the same.
    Unanswered(io::Error),
    /// The host refused it (`NoAddressee`, `NoAnswer`).
    Refused(HostError),
}

impl std::fmt::Display for AskError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            AskError::Unreached(error) => write!(formatter, "no Cogno host took it: {error}"),
            AskError::Incompatible(error) => write!(formatter, "{error}"),
            AskError::Unanswered(error) => write!(formatter, "no answer came: {error}"),
            AskError::Refused(error) => formatter.write_str(&error.message),
        }
    }
}

/// Asks `question` - JSON text the host passes on unread - of the client
/// `to` names, through the host, and waits for its answer until
/// `deadline` (`None`: as long as it takes, for a prompt the user answers).
pub fn ask(
    endpoint: &Path,
    to: Addressee,
    question: String,
    deadline: Option<Instant>,
) -> Result<String, AskError> {
    let mut stream = introduced(endpoint).map_err(|error| {
        if error.kind() == io::ErrorKind::Unsupported {
            AskError::Incompatible(error)
        } else {
            AskError::Unreached(error)
        }
    })?;
    wire::write_client_message(
        &mut stream,
        ClientMessage::Request {
            id: QUESTION_ID,
            request: Request::Ask { to, question },
        },
    )
    .map_err(AskError::Unreached)?;
    match answer_within(&mut stream, deadline).map_err(AskError::Unanswered)? {
        Ok(Response::Answered { answer }) => Ok(answer),
        Ok(_) => Err(AskError::Refused(HostError::new(
            HostErrorCode::Unknown,
            "The host answered something else",
        ))),
        Err(error) => Err(AskError::Refused(error)),
    }
}

/// The reply to the question, read past whatever else the host sends.
fn answer_within(
    stream: &mut TcpStream,
    deadline: Option<Instant>,
) -> io::Result<Result<Response, HostError>> {
    loop {
        // Without a deadline, as long as the one asked takes.
        let mut patience = None;
        if let Some(deadline) = deadline {
            let left = deadline.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return Err(io::Error::new(
                    io::ErrorKind::TimedOut,
                    "no answer came in time",
                ));
            }
            patience = Some(left);
        }
        stream.set_read_timeout(patience)?;
        match wire::read_host_message(stream)? {
            Some(HostMessage::Reply { id, reply }) if id == QUESTION_ID => return Ok(reply),
            Some(_) => continue,
            None => {
                return Err(io::Error::new(
                    io::ErrorKind::UnexpectedEof,
                    "the Cogno host hung up before the answer came",
                ))
            }
        }
    }
}

/// A connection to the host `endpoint` names that has exchanged hellos.
pub(crate) fn introduced(endpoint: &Path) -> io::Result<TcpStream> {
    let stream = local_host::connect(endpoint)?;
    stream.set_read_timeout(Some(EXCHANGE_PATIENCE))?;
    stream.set_write_timeout(Some(EXCHANGE_PATIENCE))?;
    wire::introduce(
        &mut &stream,
        &mut &stream,
        &ClientHello::of_this_build(None),
    )?;
    Ok(stream)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::protocol::{Event, RelayId};
    use std::path::PathBuf;

    /// A host of this test's own, behind its endpoint file, for as long as
    /// the test runs.
    fn host() -> PathBuf {
        let (endpoint, host) = local_host::test_support::open();
        std::mem::forget(host);
        endpoint
    }

    /// A Cogno connected to it, as the app is.
    fn cogno(endpoint: &Path) -> TcpStream {
        let stream = introduced(endpoint).unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(10)))
            .unwrap();
        stream
    }

    fn next_event(stream: &mut TcpStream) -> Event {
        loop {
            if let Some(HostMessage::Event(event)) = wire::read_host_message(stream).unwrap() {
                return event;
            }
        }
    }

    /// Sends `request` and waits for its reply: requests of one client are
    /// taken in order, so what it posted before is in once this returns.
    fn request(stream: &mut TcpStream, id: u64, request: Request) {
        local_host::test_support::ask(stream, id, request).unwrap();
    }

    #[test]
    fn a_question_is_answered_by_the_cogno_it_went_to() {
        let endpoint = host();
        let mut app = cogno(&endpoint);
        request(
            &mut app,
            1,
            Request::OwnPrompts {
                session: "git-1".into(),
            },
        );
        let answering = std::thread::spawn(move || {
            let Event::Asked {
                relay,
                to,
                question,
            } = next_event(&mut app)
            else {
                panic!("no question came");
            };
            assert_eq!(
                to,
                Addressee::PromptSession {
                    session: "git-1".into()
                }
            );
            assert_eq!(question, r#"{"prompt":"Password:"}"#);
            wire::write_client_message(
                &mut app,
                ClientMessage::Post {
                    request: Request::Answer {
                        relay,
                        answer: r#""secret""#.into(),
                    },
                },
            )
            .unwrap();
            relay
        });
        let answer = ask(
            &endpoint,
            Addressee::PromptSession {
                session: "git-1".into(),
            },
            r#"{"prompt":"Password:"}"#.into(),
            Some(Instant::now() + Duration::from_secs(10)),
        )
        .unwrap();

        assert_eq!(answer, r#""secret""#);
        assert_eq!(answering.join().unwrap(), RelayId(1));
    }

    #[test]
    fn a_question_nobody_answers_is_refused_with_its_code() {
        let endpoint = host();
        let _app = cogno(&endpoint);

        let answer = ask(
            &endpoint,
            Addressee::Terminal {
                terminal_id: "nowhere".into(),
            },
            "{}".into(),
            Some(Instant::now() + Duration::from_secs(10)),
        );

        assert!(
            matches!(answer, Err(AskError::Refused(error)) if error.code == HostErrorCode::NoAddressee)
        );
    }

    #[test]
    fn a_question_without_a_host_was_never_asked() {
        let endpoint = std::env::temp_dir().join("cogno-once-test-nobody-asked.json");
        let answer = ask(
            &endpoint,
            Addressee::Terminal {
                terminal_id: "t1".into(),
            },
            "{}".into(),
            None,
        );
        assert!(matches!(answer, Err(AskError::Unreached(_))));
    }

    #[test]
    fn a_question_no_answer_comes_for_in_time_is_unanswered() {
        let endpoint = host();
        // Owns the session, and leaves the question lying.
        let mut app = cogno(&endpoint);
        request(
            &mut app,
            1,
            Request::OwnPrompts {
                session: "git-2".into(),
            },
        );

        let answer = ask(
            &endpoint,
            Addressee::PromptSession {
                session: "git-2".into(),
            },
            "{}".into(),
            Some(Instant::now() + Duration::from_millis(300)),
        );
        assert!(matches!(answer, Err(AskError::Unanswered(_))));
    }

    #[test]
    fn a_host_that_stalls_holds_up_no_question() {
        let endpoint = local_host::test_support::endpoint_of_a_stalled_host();
        let to = Addressee::PromptSession {
            session: "git-2".into(),
        };

        let started = Instant::now();
        assert!(ask(&endpoint, to, "{}".into(), None).is_err());
        assert!(started.elapsed() < EXCHANGE_PATIENCE * 3);
        let _ = std::fs::remove_file(&endpoint);
    }
}
