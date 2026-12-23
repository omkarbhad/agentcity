//! What a session is doing right now, read from its own log.
//!
//! A tool call stays open until its result arrives, and a turn stays open until
//! the log says it ended. Between two polls the state lives in the file's cursor.

use serde::{Deserialize, Serialize};

/// A command can be quiet for a long time; a model rarely is.
const RUNNING_WINDOW_SECS: i64 = 15 * 60;
const THINKING_WINDOW_SECS: i64 = 5 * 60;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum TurnState {
    Thinking,
    Running,
    /// The agent asked the user something and waits for the answer.
    Asking,
    /// The last tool call failed and the agent has not moved on yet.
    Failed,
    Done,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenCall {
    id: String,
    tool: String,
    since_ms: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Turn {
    pub state: TurnState,
    pub since_ms: i64,
    /// Time of the last line that said something about the turn.
    seen_ms: i64,
    /// Name of the tool that is running, as the agent calls it.
    pub tool: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    open: Vec<OpenCall>,
}

impl Turn {
    /// An agent that was stopped by force leaves its turn open, so no turn is trusted for ever.
    pub fn is_active(&self, now_ms: i64) -> bool {
        let quiet_secs = (now_ms - self.seen_ms).max(0) / 1000;
        match self.state {
            TurnState::Running | TurnState::Asking => quiet_secs <= RUNNING_WINDOW_SECS,
            TurnState::Thinking | TurnState::Failed => quiet_secs <= THINKING_WINDOW_SECS,
            TurnState::Done => false,
        }
    }
}

/// Follows a turn through the lines of a log. `None` until the log says something.
#[derive(Debug, Default)]
pub struct TurnReader(pub Option<Turn>);

impl TurnReader {
    pub fn from_json(json: Option<&str>) -> Self {
        Self(json.and_then(|raw| serde_json::from_str(raw).ok()))
    }

    pub fn to_json(&self) -> Option<String> {
        self.0.as_ref().and_then(|turn| serde_json::to_string(turn).ok())
    }

    fn enter(&mut self, state: TurnState, since_ms: i64, seen_ms: i64, tool: Option<String>, open: Vec<OpenCall>) {
        // Thinking in several steps is still one stretch of thinking.
        let since_ms = match &self.0 {
            Some(turn) if turn.state == state && turn.tool == tool => turn.since_ms.min(since_ms),
            _ => since_ms,
        };
        self.0 = Some(Turn { state, since_ms, seen_ms, tool, open });
    }

    fn take_open(&mut self) -> Vec<OpenCall> {
        self.0.as_mut().map(|turn| std::mem::take(&mut turn.open)).unwrap_or_default()
    }

    /// The user wrote: a new turn, whatever was still open.
    pub fn start(&mut self, ts_ms: i64) {
        self.enter(TurnState::Thinking, ts_ms, ts_ms, None, Vec::new());
    }

    /// The agent reasons or writes without calling a tool.
    pub fn think(&mut self, ts_ms: i64) {
        if self.0.as_ref().is_some_and(|turn| !turn.open.is_empty()) {
            return;
        }
        self.enter(TurnState::Thinking, ts_ms, ts_ms, None, Vec::new());
    }

    pub fn call(&mut self, id: &str, tool: &str, ts_ms: i64) {
        let mut open = self.take_open();
        open.push(OpenCall { id: id.to_string(), tool: tool.to_string(), since_ms: ts_ms });
        self.settle(open, false, ts_ms);
    }

    /// Name of an open call's tool.
    pub fn tool_of(&self, id: &str) -> Option<&str> {
        let call = self.0.as_ref()?.open.iter().find(|call| call.id == id)?;
        Some(&call.tool)
    }

    /// The result of a call. A call this reader never saw cannot be judged.
    pub fn result(&mut self, id: &str, failed: bool, ts_ms: i64) {
        let mut open = self.take_open();
        let known = open.iter().position(|call| call.id == id).map(|at| open.remove(at)).is_some();
        self.settle(open, failed && known, ts_ms);
    }

    pub fn end(&mut self, ts_ms: i64) {
        self.enter(TurnState::Done, ts_ms, ts_ms, None, Vec::new());
    }

    fn settle(&mut self, open: Vec<OpenCall>, failed: bool, ts_ms: i64) {
        let Some(call) = open.iter().find(|call| asks_the_user(&call.tool)).or(open.last()) else {
            let state = if failed { TurnState::Failed } else { TurnState::Thinking };
            return self.enter(state, ts_ms, ts_ms, None, open);
        };
        let state = if asks_the_user(&call.tool) { TurnState::Asking } else { TurnState::Running };
        let (since_ms, tool) = (call.since_ms, Some(call.tool.clone()));
        self.enter(state, since_ms, ts_ms, tool, open);
    }
}

fn asks_the_user(tool: &str) -> bool {
    matches!(tool, "AskUserQuestion" | "ExitPlanMode" | "request_user_input")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn state(reader: &TurnReader) -> (TurnState, i64, Option<&str>) {
        let turn = reader.0.as_ref().expect("a turn");
        (turn.state, turn.since_ms, turn.tool.as_deref())
    }

    #[test]
    fn follows_one_turn_from_the_question_to_the_end() {
        let mut reader = TurnReader::default();
        assert!(reader.0.is_none());
        reader.start(10);
        reader.think(20);
        assert_eq!(state(&reader), (TurnState::Thinking, 10, None));
        reader.call("a", "Bash", 30);
        assert_eq!(state(&reader), (TurnState::Running, 30, Some("Bash")));
        reader.result("a", true, 40);
        assert_eq!(state(&reader), (TurnState::Failed, 40, None));
        reader.think(50);
        assert_eq!(state(&reader), (TurnState::Thinking, 50, None));
        reader.end(60);
        assert_eq!(state(&reader), (TurnState::Done, 60, None));
        assert!(!reader.0.unwrap().is_active(60));
    }

    #[test]
    fn a_slow_call_keeps_running_while_others_come_back() {
        let mut reader = TurnReader::default();
        reader.call("build", "Bash", 10);
        reader.call("read", "Read", 11);
        reader.result("read", false, 12);
        assert_eq!(state(&reader), (TurnState::Running, 10, Some("Bash")));
        // The state survives the pause between two polls.
        let mut later = TurnReader::from_json(reader.to_json().as_deref());
        later.think(13);
        assert_eq!(state(&later), (TurnState::Running, 10, Some("Bash")));
        later.result("build", false, 90);
        assert_eq!(state(&later), (TurnState::Thinking, 90, None));
    }

    #[test]
    fn a_quiet_command_counts_longer_than_a_quiet_model() {
        const MINUTE: i64 = 60_000;
        let mut reader = TurnReader::default();
        reader.call("build", "Bash", 0);
        assert!(reader.0.as_ref().unwrap().is_active(10 * MINUTE));
        assert!(!reader.0.as_ref().unwrap().is_active(16 * MINUTE));
        reader.result("build", false, 20 * MINUTE);
        assert!(reader.0.as_ref().unwrap().is_active(24 * MINUTE));
        assert!(!reader.0.as_ref().unwrap().is_active(26 * MINUTE));
    }

    #[test]
    fn a_question_waits_for_the_user() {
        let mut reader = TurnReader::default();
        reader.call("q", "AskUserQuestion", 5);
        reader.call("r", "Read", 6);
        assert_eq!(state(&reader), (TurnState::Asking, 5, Some("AskUserQuestion")));
    }

    #[test]
    fn a_new_turn_forgets_a_call_that_never_came_back() {
        let mut reader = TurnReader::default();
        reader.call("lost", "Bash", 5);
        reader.start(9);
        assert_eq!(state(&reader), (TurnState::Thinking, 9, None));
    }

    #[test]
    fn ignores_what_it_cannot_judge() {
        assert!(TurnReader::from_json(Some("active")).0.is_none());
        let mut reader = TurnReader::default();
        reader.result("never seen", true, 7);
        assert_eq!(state(&reader), (TurnState::Thinking, 7, None));
    }
}
