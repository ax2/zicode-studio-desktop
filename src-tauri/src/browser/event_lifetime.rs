//! A native page must stop delivering UI events before its controller closes.
use super::EngineEvent;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc,
};
pub(super) type Emit = Arc<dyn Fn(EngineEvent) + Send + Sync>;

// SourceChanged may precede DocumentTitleChanged on a same-document traversal.
// Bind the next meaningful title to this controller's visit.
#[derive(Default)]
pub(super) struct RouteTitle(Option<PendingRouteTitle>);

struct PendingRouteTitle {
    started: std::time::Instant,
    id: super::VisitId,
    url: String,
}

impl PendingRouteTitle {
    fn accepts(&self, title: &str) -> bool {
        // On Windows, an empty document title can be reported as the address
        // without its scheme. Keep the pending visit for the page's title.
        let title = title.trim();
        let address = self
            .url
            .split_once("://")
            .map_or(self.url.as_str(), |(_, address)| address);
        !title.is_empty() && title != self.url && title != address
    }
}

impl RouteTitle {
    pub fn observe(&mut self, event: &mut EngineEvent) {
        match event {
            EngineEvent::Visited {
                same_document: true,
                url,
                visit,
                ..
            } => {
                let id = super::VisitId::default();
                self.0 = Some(PendingRouteTitle {
                    started: std::time::Instant::now(),
                    id: id.clone(),
                    url: url.clone(),
                });
                *visit = Some(id);
            }
            EngineEvent::Title { visit, title, .. }
                if self
                    .0
                    .as_ref()
                    .is_some_and(|pending| pending.accepts(title)) =>
            {
                // Later changes such as notification badges aren't navigation titles.
                if let Some(pending) = self.0.take() {
                    if pending.started.elapsed() < std::time::Duration::from_secs(1) {
                        *visit = Some(pending.id);
                    }
                }
            }
            EngineEvent::Visited { .. }
            | EngineEvent::NavigationStarted { .. }
            | EngineEvent::Loading {
                finished: false, ..
            } => self.0 = None,
            _ => {}
        }
    }
}
pub(super) struct EventLifetime {
    live: Arc<AtomicBool>,
    emit: Emit,
}
impl EventLifetime {
    pub fn new(emit: Emit) -> (Self, Emit) {
        let live = Arc::new(AtomicBool::new(true));
        let check = live.clone();
        (
            Self {
                live,
                emit: emit.clone(),
            },
            Arc::new(move |event| {
                if check.load(Ordering::Acquire) {
                    emit(event);
                }
            }),
        )
    }
    pub fn is_live(&self) -> bool {
        self.live.load(Ordering::Acquire)
    }
    pub fn live_check(&self) -> impl Fn() -> bool + use<> {
        let live = self.live.clone();
        move || live.load(Ordering::Acquire)
    }
    pub fn retire(&self) {
        self.live.store(false, Ordering::Release);
    }
    pub fn on_failure<F: Fn() + 'static>(&self, tab: String, hide: F) -> impl Fn() + use<F> {
        let live = self.live.clone();
        let emit = self.emit.clone();
        move || {
            if live.swap(false, Ordering::AcqRel) {
                hide();
                emit(EngineEvent::ProcessFailed { tab: tab.clone() });
            }
        }
    }
}
impl Drop for EventLifetime {
    fn drop(&mut self) {
        self.retire();
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;
    fn title(value: &str) -> EngineEvent {
        EngineEvent::Title {
            tab: "same-restored-id".into(),
            title: value.into(),
            visit: None,
        }
    }
    #[test]
    fn route_title_is_one_shot_and_invalidated_by_navigation() {
        let mut route = RouteTitle::default();
        let mut visit = EngineEvent::Visited {
            tab: "tab".into(),
            url: "https://example.org/a".into(),
            title: "old".into(),
            same_document: true,
            transient: false,
            visit: None,
        };
        route.observe(&mut visit);
        for value in ["", "  ", "https://example.org/a", "example.org/a"] {
            let mut empty = title(value);
            route.observe(&mut empty);
            assert!(matches!(empty, EngineEvent::Title { visit: None, .. }));
        }
        let mut first = title("new");
        route.observe(&mut first);
        assert!(matches!(first, EngineEvent::Title { visit: Some(_), .. }));
        let mut late = title("badge");
        route.observe(&mut late);
        assert!(matches!(late, EngineEvent::Title { visit: None, .. }));
        route.observe(&mut visit);
        route.observe(&mut EngineEvent::NavigationStarted { tab: "tab".into() });
        route.observe(&mut late);
        assert!(matches!(late, EngineEvent::Title { visit: None, .. }));
    }

    #[test]
    fn retired_page_cannot_update_recreated_identity() {
        let received = Arc::new(Mutex::new(Vec::new()));
        let sink = received.clone();
        let emit: Emit = Arc::new(move |event| {
            if let EngineEvent::Title { title, .. } = event {
                sink.lock().unwrap().push(title);
            }
        });
        let (old, old_callback) = EventLifetime::new(emit.clone());
        old_callback(title("before close"));
        old.retire();
        let (_new, new_callback) = EventLifetime::new(emit);
        old_callback(title("late old title"));
        new_callback(title("restored page"));
        assert_eq!(*received.lock().unwrap(), ["before close", "restored page"]);
    }
    #[test]
    fn process_failure_hides_and_retires_before_emitting_once() {
        use std::cell::Cell;
        use std::rc::Rc;

        let received = Arc::new(Mutex::new(Vec::new()));
        let sink = received.clone();
        let emit: Emit = Arc::new(move |event| {
            let mut events = sink.lock().unwrap();
            match event {
                EngineEvent::ProcessFailed { tab } => events.push(tab),
                EngineEvent::Title { title, .. } => events.push(title),
                _ => {}
            }
        });
        let (page, callback) = EventLifetime::new(emit.clone());
        let (peer, peer_callback) = EventLifetime::new(emit);
        let hidden = Rc::new(Cell::new(0));
        let hide = hidden.clone();
        let same_page_callback = callback.clone();
        let crash = page.on_failure("failed tab".into(), move || {
            hide.set(hide.get() + 1);
            same_page_callback(title("late synchronous event"));
        });
        crash();
        crash();
        callback(title("late callback"));
        peer_callback(title("peer callback"));
        assert_eq!(hidden.get(), 1);
        assert!(!page.is_live());
        assert!(peer.is_live());
        assert_eq!(*received.lock().unwrap(), ["failed tab", "peer callback"]);
    }

    #[test]
    fn failed_creation_drop_revokes_callbacks_without_retiring_peer() {
        let count = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let sink = count.clone();
        let emit: Emit = Arc::new(move |_| {
            sink.fetch_add(1, Ordering::SeqCst);
        });
        let (failed, callback) = EventLifetime::new(emit.clone());
        let (_peer, peer_callback) = EventLifetime::new(emit);
        drop(failed);
        callback(title("late"));
        peer_callback(title("peer"));
        assert_eq!(count.load(Ordering::SeqCst), 1);
    }
}
