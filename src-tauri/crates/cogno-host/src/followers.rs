//! Who follows what programs report in every session of this machine:
//! this machine's app, and paired machines while the app shares them.

use std::collections::HashMap;
use std::sync::Mutex;

use crate::host::{Client, ClientId};
use crate::sync::lock;

#[derive(Default)]
struct State {
    clients: HashMap<ClientId, Client>,
    /// The client that shares what this machine's programs report; none while nobody does.
    shared_by: Option<ClientId>,
}

impl State {
    fn may_follow(&self, client: &Client) -> bool {
        client.machine().is_none() || self.shared_by.is_some()
    }

    fn on_other_machines(&self) -> Vec<Client> {
        self.clients
            .values()
            .filter(|client| client.machine().is_some())
            .cloned()
            .collect()
    }
}

#[derive(Default)]
pub(crate) struct Followers(Mutex<State>);

impl Followers {
    pub fn add(&self, client: &Client) {
        lock(&self.0).clients.insert(client.id, client.clone());
    }

    pub fn may_follow(&self, client: &Client) -> bool {
        lock(&self.0).may_follow(client)
    }

    /// `by` shares what this machine's programs report, or no more. The followers for whom
    /// that is a change.
    pub fn share(&self, by: ClientId, on: bool) -> Vec<Client> {
        let mut state = lock(&self.0);
        let before = state.shared_by.is_some();
        state.shared_by = on.then_some(by);
        if before == on {
            return Vec::new();
        }
        state.on_other_machines()
    }

    /// `client` is gone, and what it shared with it: the followers for whom
    /// that is a change.
    pub fn gone(&self, client: ClientId) -> Vec<Client> {
        let mut state = lock(&self.0);
        state.clients.remove(&client);
        if state.shared_by.take_if(|by| *by == client).is_none() {
            return Vec::new();
        }
        state.on_other_machines()
    }

    /// Hands every client that may follow now to `say`.
    pub fn tell(&self, say: impl Fn(&Client)) {
        let following: Vec<Client> = {
            let state = lock(&self.0);
            let may = |client: &&Client| state.may_follow(client);
            state.clients.values().filter(may).cloned().collect()
        };
        for client in &following {
            say(client);
        }
    }
}
