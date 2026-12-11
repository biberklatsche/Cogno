//! Questions a window was asked and has not answered yet. Whoever asks keeps
//! the receiver and waits on it; the window answers by the question's id,
//! and only the window that was asked can. `T` is what the asker notes about
//! a question (the run it belongs to, or nothing).

use serde_json::Value;
use std::collections::HashMap;
use std::sync::Mutex;
use tokio::sync::oneshot;

pub struct Pending<T> {
    pub window: String,
    pub about: T,
    answer: oneshot::Sender<Option<Value>>,
}

impl<T> Pending<T> {
    /// Nobody will answer: the one waiting gets `None`.
    pub fn close(self) {
        let _ = self.answer.send(None);
    }
}

pub struct WindowAsks<T> {
    pending: Mutex<HashMap<String, Pending<T>>>,
}

impl<T> Default for WindowAsks<T> {
    fn default() -> Self {
        Self {
            pending: Mutex::new(HashMap::new()),
        }
    }
}

impl<T> WindowAsks<T> {
    /// A new question to `window`: its id, and where its answer arrives.
    pub fn open(&self, window: &str, about: T) -> (String, oneshot::Receiver<Option<Value>>) {
        let request_id = uuid::Uuid::new_v4().simple().to_string();
        let (sender, receiver) = oneshot::channel();
        self.pending.lock().unwrap().insert(
            request_id.clone(),
            Pending {
                window: window.to_string(),
                about,
                answer: sender,
            },
        );
        (request_id, receiver)
    }

    /// The answer of `window`; from any other window the question stays open.
    pub fn answer(&self, request_id: &str, window: &str, answer: Option<Value>) -> bool {
        let mut pending = self.pending.lock().unwrap();
        if pending
            .get(request_id)
            .is_none_or(|entry| entry.window != window)
        {
            return false;
        }
        pending
            .remove(request_id)
            .is_some_and(|entry| entry.answer.send(answer).is_ok())
    }

    pub fn forget(&self, request_id: &str) -> Option<Pending<T>> {
        self.pending.lock().unwrap().remove(request_id)
    }

    /// Takes every open question `about` matches, with its id.
    pub fn forget_where(&self, about: impl Fn(&T) -> bool) -> Vec<(String, Pending<T>)> {
        let mut pending = self.pending.lock().unwrap();
        let ids: Vec<String> = pending
            .iter()
            .filter(|(_, entry)| about(&entry.about))
            .map(|(id, _)| id.clone())
            .collect();
        ids.into_iter()
            .filter_map(|id| pending.remove(&id).map(|entry| (id, entry)))
            .collect()
    }

    pub fn any(&self, about: impl Fn(&T) -> bool) -> bool {
        self.pending
            .lock()
            .unwrap()
            .values()
            .any(|entry| about(&entry.about))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_window_that_was_asked_answers_and_only_once() {
        let asks = WindowAsks::<()>::default();
        let (id, mut receiver) = asks.open("main", ());

        assert!(!asks.answer(&id, "second", None));
        assert!(receiver.try_recv().is_err());

        assert!(asks.answer(&id, "main", Some(Value::from("secret"))));
        assert_eq!(receiver.try_recv(), Ok(Some(Value::from("secret"))));
        assert!(!asks.answer(&id, "main", Some(Value::from("again"))));
    }

    #[test]
    fn an_answer_for_an_unknown_or_forgotten_question_is_refused() {
        let asks = WindowAsks::<()>::default();
        assert!(!asks.answer("nope", "main", None));
        let (id, _receiver) = asks.open("main", ());
        assert!(asks.forget(&id).is_some());
        assert!(!asks.answer(&id, "main", Some(Value::from("late"))));
    }

    #[test]
    fn questions_are_found_and_taken_by_what_they_are_about() {
        let asks = WindowAsks::<&str>::default();
        let (_first, _r1) = asks.open("main", "s1");
        let (_second, _r2) = asks.open("main", "s2");

        assert!(asks.any(|session| *session == "s1"));
        assert_eq!(asks.forget_where(|session| *session == "s1").len(), 1);
        assert!(!asks.any(|session| *session == "s1"));
        assert!(asks.any(|session| *session == "s2"));
    }
}
