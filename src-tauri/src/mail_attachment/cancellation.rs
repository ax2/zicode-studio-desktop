//! One live preview per request. Downloads and other mail operations never register.
use std::{
    collections::HashMap,
    net::{Shutdown, TcpStream},
    sync::{Arc, LazyLock, Mutex},
};
use tokio_util::sync::CancellationToken;

const ERROR: &str = "mail_preview_cancelled";
type Key = (String, String, String, uuid::Uuid);
static ACTIVE: LazyLock<Mutex<HashMap<Key, Arc<Transfer>>>> = LazyLock::new(Default::default);

#[derive(Default)]
pub(crate) struct Transfer {
    stop: CancellationToken,
    socket: Mutex<Option<TcpStream>>,
}

impl Transfer {
    pub(crate) fn bind(&self, stream: &TcpStream) -> Result<(), &'static str> {
        let mut socket = self.socket.lock().map_err(|_| ERROR)?;
        self.check()?;
        *socket = Some(stream.try_clone().map_err(|_| ERROR)?);
        Ok(())
    }

    pub(crate) fn check(&self) -> Result<(), &'static str> {
        if self.stop.is_cancelled() {
            Err(ERROR)
        } else {
            Ok(())
        }
    }

    pub(crate) fn preview_token(&self) -> CancellationToken {
        self.stop.child_token()
    }

    pub(crate) async fn cancelled(&self) {
        self.stop.cancelled().await;
    }
}

pub(crate) struct Registration {
    key: Key,
    pub(crate) transfer: Arc<Transfer>,
}

fn key(provider: &str, window: &str, account: &str, id: &str) -> Result<Key, &'static str> {
    Ok((
        provider.into(),
        window.into(),
        account.into(),
        uuid::Uuid::parse_str(id).map_err(|_| ERROR)?,
    ))
}

pub(crate) fn register(
    provider: &str,
    window: &str,
    account: &str,
    id: &str,
) -> Result<Registration, &'static str> {
    let key = key(provider, window, account, id)?;
    let mut active = ACTIVE.lock().map_err(|_| ERROR)?;
    if active.contains_key(&key) {
        return Err(ERROR);
    }
    let transfer = Arc::new(Transfer::default());
    active.insert(key.clone(), transfer.clone());
    Ok(Registration { key, transfer })
}

impl Drop for Registration {
    fn drop(&mut self) {
        if let Ok(mut active) = ACTIVE.lock() {
            active.remove(&self.key);
        }
    }
}

pub(crate) fn cancel(
    provider: &str,
    window: &str,
    account: &str,
    id: &str,
) -> Result<(), &'static str> {
    let key = key(provider, window, account, id)?;
    let transfer = ACTIVE.lock().map_err(|_| ERROR)?.get(&key).cloned();
    if let Some(transfer) = transfer {
        transfer.stop.cancel();
        if let Some(stream) = transfer.socket.lock().map_err(|_| ERROR)?.take() {
            let _ = stream.shutdown(Shutdown::Both);
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{io::Read, net::TcpListener, time::Duration};

    #[tokio::test]
    async fn closes_only_the_requested_socket_and_rejects_a_late_connection() {
        let id = uuid::Uuid::new_v4().to_string();
        let request = register("alibaba", "main", "a", &id).unwrap();
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let stream = TcpStream::connect(listener.local_addr().unwrap()).unwrap();
        let (mut peer, _) = listener.accept().unwrap();
        peer.set_read_timeout(Some(Duration::from_secs(2))).unwrap();
        request.transfer.bind(&stream).unwrap();
        cancel("gmail", "main", "a", &id).unwrap();
        cancel("alibaba", "other", "a", &id).unwrap();
        cancel("alibaba", "main", "b", &id).unwrap();
        assert!(request.transfer.check().is_ok());
        assert!(register("alibaba", "main", "a", &id).is_err());
        cancel("alibaba", "main", "a", &id).unwrap();
        tokio::time::timeout(Duration::from_secs(1), request.transfer.cancelled())
            .await
            .unwrap();
        assert_eq!(peer.read(&mut [0]).unwrap(), 0);
        assert!(request.transfer.bind(&stream).is_err());
        drop(request);
        assert!(register("alibaba", "main", "a", &id).is_ok());
    }
}
