//! What one client of the host has for another: a question to answer, for
//! the client that shows a terminal or owns a prompt session, or for the
//! Cogno of this machine. The host
//! routes it and passes it on; what it says is the clients' business.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, MutexGuard};

use crate::host::{Client, ClientId, EventSink};
use crate::protocol::{Event, HostError, HostErrorCode, RelayId, Response};
use crate::sync::lock;

/// A question on its way: whom the answer goes to, under which of its
/// request ids, and who is to answer.
struct Pending {
    asker: ClientId,
    request: u64,
    answerer: ClientId,
    /// The prompt session it was asked in, if it was asked in one.
    session: Option<String>,
}

fn sink_of(client: &Client) -> Arc<dyn EventSink> {
    client.sink.clone()
}

#[derive(Default)]
struct RelayState {
    /// The clients connected now: the one list of them. Who follows what programs report
    /// (`Followers`) and who read the sessions (`sessions::Readers`) are
    /// what clients asked for, not who is there.
    clients: HashMap<ClientId, Client>,
    /// Which client answers the prompts of a prompt session.
    prompt_owners: HashMap<String, ClientId>,
    pending: HashMap<RelayId, Pending>,
    next_relay: u64,
}

#[derive(Default)]
pub(crate) struct Relay {
    state: Mutex<RelayState>,
}

impl Relay {
    fn state(&self) -> MutexGuard<'_, RelayState> {
        lock(&self.state)
    }

    /// `client` is connected: questions can reach it.
    pub fn came(&self, client: &Client) {
        self.state().clients.insert(client.id, client.clone());
    }

    /// Where what the connected clients on paired machines hear goes.
    pub fn on_other_machines(&self) -> Vec<Arc<dyn EventSink>> {
        let state = self.state();
        let elsewhere = state.clients.values().filter(|c| c.machine().is_some());
        elsewhere.map(|client| client.sink.clone()).collect()
    }

    /// `client` is gone. What it was to answer fails for whoever asked; what
    /// it asked is answered to nobody; its prompts have no owner any more.
    pub fn gone(&self, client: ClientId) {
        let unanswered: Vec<(Arc<dyn EventSink>, u64)> = {
            let mut state = self.state();
            state.clients.remove(&client);
            state.prompt_owners.retain(|_, owner| *owner != client);
            let pending = std::mem::take(&mut state.pending);
            let mut unanswered = Vec::new();
            for (relay, question) in pending {
                if question.asker == client {
                    continue;
                }
                if question.answerer != client {
                    state.pending.insert(relay, question);
                    continue;
                }
                if let Some(asker) = state.clients.get(&question.asker) {
                    unanswered.push((asker.sink.clone(), question.request));
                }
            }
            unanswered
        };
        for (asker, request) in unanswered {
            asker.reply(
                request,
                Err(HostError::new(
                    HostErrorCode::NoAnswer,
                    "The Cogno that was to answer went away",
                )),
            );
        }
    }

    /// `client` answers the prompts of `session` from now on.
    pub fn own_prompts(&self, client: ClientId, session: String) {
        self.state().prompt_owners.insert(session, client);
    }

    /// `client` answers the prompts of `session` no more; another owner it
    /// was handed to keeps them.
    pub fn disown_prompts(&self, client: ClientId, session: &str) {
        let mut state = self.state();
        if state.prompt_owners.get(session) == Some(&client) {
            state.prompt_owners.remove(session);
        }
    }

    /// Who answers the prompts of `session`.
    pub fn prompt_owner(&self, session: &str) -> Option<ClientId> {
        self.state().prompt_owners.get(session).copied()
    }

    /// The Cogno of this machine: the client here that has a name. One that
    /// connected anew counts before the connection it lost.
    pub fn cogno_of_this_machine(&self) -> Option<ClientId> {
        let state = self.state();
        let here = state.clients.values().filter(|c| c.machine().is_none());
        here.filter(|client| client.name.is_some())
            .map(|client| client.id)
            .max_by_key(|id| id.0)
    }

    /// Whether a question asked in the prompt session `session` waits for
    /// its answer.
    pub fn asked_in(&self, session: &str) -> bool {
        let state = self.state();
        let mut pending = state.pending.values();
        pending.any(|question| question.session.as_deref() == Some(session))
    }

    /// Passes a question of `asker`, which waits under `request`, on to
    /// `answerer`, with the event `asked` makes of its relay id; `session`
    /// is the prompt session it was asked in. Fails with `NoAddressee` when
    /// `answerer` is not connected.
    pub fn ask(
        &self,
        asker: ClientId,
        request: u64,
        answerer: ClientId,
        session: Option<String>,
        asked: impl FnOnce(RelayId) -> Event,
    ) -> Result<(), HostError> {
        let (sink, relay) = {
            let mut state = self.state();
            let Some(sink) = state.clients.get(&answerer).map(sink_of) else {
                return Err(no_addressee());
            };
            state.next_relay += 1;
            let relay = RelayId(state.next_relay);
            state.pending.insert(
                relay,
                Pending {
                    asker,
                    request,
                    answerer,
                    session,
                },
            );
            (sink, relay)
        };
        sink.event(asked(relay));
        Ok(())
    }

    /// `from` answers the question `relay`: the asker gets the answer. Only
    /// the client the question went to answers it.
    pub fn answer(&self, from: ClientId, relay: RelayId, answer: String) {
        let asker = {
            let mut state = self.state();
            let question = match state.pending.remove(&relay) {
                Some(question) if question.answerer == from => question,
                other => {
                    if let Some(question) = other {
                        state.pending.insert(relay, question);
                    }
                    log::debug!(target: "host", "an answer to no question of the client: {relay:?}");
                    return;
                }
            };
            state
                .clients
                .get(&question.asker)
                .map(|asker| (asker.sink.clone(), question.request))
        };
        if let Some((asker, request)) = asker {
            asker.reply(request, Ok(Response::Answered { answer }));
        }
    }
}

/// Nobody is there to answer.
pub(crate) fn no_addressee() -> HostError {
    HostError::new(
        HostErrorCode::NoAddressee,
        "No Cogno shows that terminal or answers those prompts",
    )
}
