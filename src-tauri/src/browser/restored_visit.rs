//! Identifies the one initial WebView2 navigation of a restored tab.
use reqwest::Url;

#[derive(Default)]
pub(super) struct RestoredVisit {
    expected: Option<Url>,
    navigation: Option<u64>,
}

impl RestoredVisit {
    pub(super) fn arm(&mut self, url: &str) {
        self.expected = (url != "about:blank")
            .then(|| Url::parse(url).ok())
            .flatten();
    }

    pub(super) fn unbound(&self) -> bool {
        self.expected.is_some()
    }

    pub(super) fn cancel_unstarted(&mut self) {
        self.expected = None;
    }

    // WebView2 keeps the same navigation ID through redirects. Call this only
    // when the current top-level NavigationStarting ID changes.
    pub(super) fn started(&mut self, id: u64, url: Option<&str>) {
        self.navigation = None;
        if url == Some("about:blank") {
            return;
        }
        if let Some(expected) = self.expected.take() {
            if url.and_then(|url| Url::parse(url).ok()) == Some(expected) {
                self.navigation = Some(id);
            }
        }
    }

    pub(super) fn complete(&mut self, id: u64) -> bool {
        if self.navigation == Some(id) {
            self.navigation = None;
            true
        } else {
            false
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn initial_restore_is_one_navigation_even_after_normalization_and_blank() {
        let mut visit = RestoredVisit::default();
        visit.arm("https://EXAMPLE.ORG");
        visit.started(1, Some("about:blank"));
        assert!(!visit.complete(1));
        visit.started(2, Some("https://example.org/"));
        assert!(!visit.complete(1)); // Stale completion must not consume the restored one.
        assert!(visit.complete(2)); // The final URL can have changed during a redirect.
        assert!(!visit.complete(2));
        visit.started(3, Some("https://example.org/"));
        assert!(!visit.complete(3)); // A later visit to that same URL is recorded.
    }

    #[test]
    fn user_navigation_does_not_inherit_an_unstarted_or_overtaken_restore() {
        let mut visit = RestoredVisit::default();
        visit.arm("https://example.org/");
        visit.cancel_unstarted();
        visit.started(1, Some("https://example.org/"));
        assert!(!visit.complete(1));

        visit.arm("https://example.org/");
        visit.started(2, Some("https://example.org/"));
        visit.started(3, Some("https://other.example/"));
        assert!(!visit.complete(2));
        assert!(!visit.complete(3));

        visit.arm("https://example.org/");
        visit.started(4, Some("https://other.example/"));
        assert!(!visit.complete(4));
        visit.started(5, Some("https://example.org/"));
        assert!(!visit.complete(5));
    }
}
