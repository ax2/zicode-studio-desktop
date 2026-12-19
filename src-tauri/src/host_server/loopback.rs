use std::net::{Ipv4Addr, SocketAddr};
use tokio::net::TcpListener;

// Legacy WebView storage is scoped to the Host origin. Try a second stable
// range if the entire original range is unavailable. Never expose workspace
// and runtime controls beyond the local machine.
fn addresses(prefer_stable: bool) -> Vec<SocketAddr> {
    (57620..57652)
        .chain(47620..47652)
        .filter(|_| prefer_stable)
        .chain([0])
        .map(|port| SocketAddr::from((Ipv4Addr::LOCALHOST, port)))
        .collect()
}

pub(super) async fn bind(prefer_stable: bool) -> std::io::Result<TcpListener> {
    // Tokio tries each address in order, without a separate probe/bind race.
    TcpListener::bind(addresses(prefer_stable).as_slice()).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preserves_port_priority_and_uses_only_loopback() {
        let candidates = addresses(true);
        assert!(candidates.iter().all(|a| a.ip() == Ipv4Addr::LOCALHOST));
        let ports: Vec<_> = candidates.iter().map(SocketAddr::port).collect();
        assert_eq!(&ports[..32], (57620..57652).collect::<Vec<_>>());
        assert_eq!(&ports[32..64], (47620..47652).collect::<Vec<_>>());
        assert_eq!(&ports[64..], &[0]);
        assert_eq!(addresses(false), &candidates[64..]);
    }

    #[tokio::test]
    async fn skips_occupied_addresses_then_reuses_the_first_available_port() {
        let first = bind(false).await.unwrap();
        let second = bind(false).await.unwrap();
        let a = first.local_addr().unwrap();
        let b = second.local_addr().unwrap();
        let choices = [a, b, addresses(false)[0]];
        let fallback = TcpListener::bind(choices.as_slice()).await.unwrap();
        let actual = fallback.local_addr().unwrap();
        assert_eq!(actual.ip(), Ipv4Addr::LOCALHOST);
        assert_ne!(actual.port(), 0);
        assert_ne!(actual, a);
        assert_ne!(actual, b);
        drop(second);
        let reused = TcpListener::bind(choices.as_slice()).await.unwrap();
        assert_eq!(reused.local_addr().unwrap(), b);
        drop(first);
        let preferred = TcpListener::bind(choices.as_slice()).await.unwrap();
        assert_eq!(preferred.local_addr().unwrap(), a);
    }
}
