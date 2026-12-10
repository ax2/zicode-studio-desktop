use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use reqwest::{Client, Url};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::future::Future;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    time::{timeout, Duration},
};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;
use zeroize::Zeroizing;
pub const READ: &str = "https://www.googleapis.com/auth/gmail.readonly";
pub const SEND: &str = "https://www.googleapis.com/auth/gmail.send";
pub const MODIFY: &str = "https://www.googleapis.com/auth/gmail.modify";
pub type Result<T> = std::result::Result<T, &'static str>;

pub(super) fn requested_scope(send: bool, modify: bool) -> String {
    [(READ, true), (SEND, send), (MODIFY, modify)]
        .into_iter()
        .filter_map(|(scope, requested)| requested.then_some(scope))
        .collect::<Vec<_>>()
        .join(" ")
}

pub(super) async fn until_cancelled<T>(
    stop: &CancellationToken,
    request: impl Future<Output = Result<T>>,
) -> Result<T> {
    tokio::select! {
        biased;
        _ = stop.cancelled() => Err("gmail_cancelled"),
        result = request => result,
    }
}

pub struct Config {
    pub id: String,
    pub secret: Zeroizing<String>,
}
#[derive(Serialize, Deserialize)]
struct StoredConfig {
    id: String,
    secret: String,
}
impl Drop for StoredConfig {
    fn drop(&mut self) {
        use zeroize::Zeroize;
        self.secret.zeroize();
    }
}
impl Config {
    fn checked(id: String, secret: String) -> Result<Self> {
        let secret = Zeroizing::new(secret);
        if !id.ends_with(".apps.googleusercontent.com")
            || id.len() > 256
            || id.chars().any(|c| c.is_whitespace() || c.is_control())
            || secret.is_empty()
            || secret.len() > 2048
            || secret.chars().any(char::is_control)
        {
            return Err("gmail_client_invalid");
        }
        Ok(Self { id, secret })
    }
    pub fn save(key: &str, id: String, secret: String) -> Result<()> {
        let config = Self::checked(id, secret)?;
        let stored = StoredConfig {
            id: config.id,
            secret: config.secret.to_string(),
        };
        let encoded = Zeroizing::new(
            serde_json::to_string(&stored).map_err(|_| "gmail_credentials_unavailable")?,
        );
        keyring::Entry::new(super::SERVICE, &format!("{key}:oauth-client"))
            .and_then(|entry| entry.set_password(&encoded))
            .map_err(|_| "gmail_credentials_unavailable")
    }
    pub fn clear(key: &str) -> Result<()> {
        match keyring::Entry::new(super::SERVICE, &format!("{key}:oauth-client"))
            .and_then(|entry| entry.delete_credential())
        {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(_) => Err("gmail_credentials_unavailable"),
        }
    }
    pub fn load(key: &str) -> Result<Self> {
        let entry = keyring::Entry::new(super::SERVICE, &format!("{key}:oauth-client"))
            .map_err(|_| "gmail_credentials_unavailable")?;
        match entry.get_password() {
            Ok(raw) => {
                let stored: StoredConfig = serde_json::from_str(&Zeroizing::new(raw))
                    .map_err(|_| "gmail_credentials_unavailable")?;
                return Self::checked(stored.id.clone(), stored.secret.clone())
                    .map_err(|_| "gmail_client_not_configured");
            }
            Err(keyring::Error::NoEntry) => {}
            Err(_) => return Err("gmail_credentials_unavailable"),
        }
        Self::load_environment()
    }
    pub fn load_environment() -> Result<Self> {
        let id =
            std::env::var("STUDIO_GMAIL_CLIENT_ID").map_err(|_| "gmail_client_not_configured")?;
        let secret = std::env::var("STUDIO_GMAIL_CLIENT_SECRET")
            .map_err(|_| "gmail_client_not_configured")?;
        Self::checked(id, secret).map_err(|_| "gmail_client_not_configured")
    }
}
pub struct Login {
    listener: TcpListener,
    pub redirect: String,
    pub state: String,
    pub verifier: Zeroizing<String>,
}
impl Login {
    pub async fn bind() -> Result<Self> {
        let listener = TcpListener::bind(("127.0.0.1", 0))
            .await
            .map_err(|_| "gmail_loopback_unavailable")?;
        let redirect = format!(
            "http://{}/oauth2/callback",
            listener
                .local_addr()
                .map_err(|_| "gmail_loopback_unavailable")?
        );
        Ok(Self {
            listener,
            redirect,
            state: Uuid::new_v4().simple().to_string(),
            verifier: Zeroizing::new(format!(
                "{}{}",
                Uuid::new_v4().simple(),
                Uuid::new_v4().simple()
            )),
        })
    }
    pub fn url(&self, id: &str, address: &str, send: bool, modify: bool) -> Result<Url> {
        let mut url =
            Url::parse("https://accounts.google.com/o/oauth2/v2/auth").map_err(|_| "gmail_url")?;
        let scope = requested_scope(send, modify);
        url.query_pairs_mut().extend_pairs([
            ("client_id", id),
            ("response_type", "code"),
            ("redirect_uri", self.redirect.as_str()),
            ("access_type", "offline"),
            ("prompt", "consent"),
            ("scope", scope.as_str()),
            ("state", self.state.as_str()),
            (
                "code_challenge",
                URL_SAFE_NO_PAD
                    .encode(Sha256::digest(self.verifier.as_bytes()))
                    .as_str(),
            ),
            ("code_challenge_method", "S256"),
            ("login_hint", address),
        ]);
        Ok(url)
    }
    pub(super) async fn open_and_wait(
        &self,
        url: Url,
        stop: &CancellationToken,
        open: impl FnOnce(&str) -> std::result::Result<(), String> + Send + 'static,
    ) -> Result<Zeroizing<String>> {
        let launch_stop = stop.clone();
        tokio::task::spawn_blocking(move || {
            if launch_stop.is_cancelled() {
                return Err("gmail_cancelled");
            }
            open(url.as_str()).map_err(|_| "gmail_browser_unavailable")
        })
        .await
        .map_err(|_| "gmail_browser_unavailable")??;
        self.wait(stop).await
    }

    pub async fn wait(&self, stop: &CancellationToken) -> Result<Zeroizing<String>> {
        tokio::select! { _=stop.cancelled()=>Err("gmail_cancelled"), result=timeout(Duration::from_secs(180),async {
            loop{let (mut stream,_) =self.listener.accept().await.map_err(|_|"gmail_loopback_unavailable")?;
                let parsed=timeout(Duration::from_secs(2),self.callback(&mut stream)).await.ok().flatten();
                let line=if parsed.is_some(){"200 OK"}else{"400 Bad Request"};
                let response=format!("HTTP/1.1 {line}\r\nContent-Type: text/plain; charset=utf-8\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nConnection: close\r\n\r\nReturn to ZiCode Studio.");
                let _=timeout(Duration::from_secs(1),stream.write_all(response.as_bytes())).await;
                if let Some(code)=parsed{return code}
            }
        })=>result.map_err(|_|"gmail_authorization_timeout")?}
    }
    async fn callback(&self, stream: &mut TcpStream) -> Option<Result<Zeroizing<String>>> {
        let mut bytes = Vec::new();
        let mut block = [0u8; 512];
        while !bytes.windows(4).any(|x| x == b"\r\n\r\n") {
            let n = stream.read(&mut block).await.ok()?;
            if n == 0 || bytes.len() + n > 8192 {
                return None;
            }
            bytes.extend_from_slice(&block[..n]);
        }
        let mut lines = std::str::from_utf8(&bytes).ok()?.split("\r\n");
        let parts: Vec<_> = lines.next()?.split(' ').collect();
        if parts.len() != 3
            || parts[0] != "GET"
            || parts[2] != "HTTP/1.1"
            || !parts[1].starts_with("/oauth2/callback?")
        {
            return None;
        }
        let base = Url::parse(&self.redirect).ok()?;
        let host = format!("127.0.0.1:{}", base.port()?);
        let hosts: Vec<_> = lines
            .filter_map(|line| line.split_once(':'))
            .filter(|(k, _)| k.eq_ignore_ascii_case("host"))
            .collect();
        if hosts.len() != 1 || hosts[0].1.trim() != host {
            return None;
        }
        let request = base.join(parts[1]).ok()?;
        let param = |key: &str| {
            let mut values = request
                .query_pairs()
                .filter(|(k, _)| k == key)
                .map(|(_, v)| v.into_owned());
            let v = values.next()?;
            if values.next().is_some() || v.is_empty() {
                None
            } else {
                Some(v)
            }
        };
        if param("state")? != self.state {
            return None;
        }
        if param("error").is_some() {
            return Some(Err("gmail_authorization_denied"));
        }
        Some(Ok(Zeroizing::new(param("code")?)))
    }
}

pub fn client() -> Result<Client> {
    Client::builder()
        .https_only(true)
        .retry(reqwest::retry::never())
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(20))
        .build()
        .map_err(|_| "gmail_network")
}
#[derive(Deserialize)]
pub struct Tokens {
    pub access_token: String,
    pub refresh_token: Option<String>,
    pub scope: Option<String>,
}
pub async fn bytes(mut res: reqwest::Response, limit: usize) -> Result<Vec<u8>> {
    let mut out = Vec::new();
    while let Some(chunk) = res.chunk().await.map_err(|_| "gmail_network")? {
        if chunk.len() > limit.saturating_sub(out.len()) {
            return Err("gmail_response_too_large");
        }
        out.extend_from_slice(&chunk)
    }
    Ok(out)
}
pub async fn tokens(
    client: &Client,
    url: &str,
    cfg: &Config,
    grant: &[(&str, &str)],
) -> Result<Tokens> {
    let mut fields = vec![
        ("client_id", cfg.id.as_str()),
        ("client_secret", cfg.secret.as_str()),
    ];
    fields.extend_from_slice(grant);
    let res = client
        .post(url)
        .form(&fields)
        .send()
        .await
        .map_err(|_| "gmail_network")?;
    let success = res.status().is_success();
    let body = Zeroizing::new(bytes(res, 24_576).await?);
    if !success {
        let data = serde_json::from_slice::<serde_json::Value>(&body).ok();
        return Err(
            if data.as_ref().and_then(|x| x["error"].as_str()) == Some("invalid_grant") {
                "gmail_reauthorize"
            } else {
                "gmail_token_failed"
            },
        );
    }
    let tok: Tokens = serde_json::from_slice(&body).map_err(|_| "gmail_invalid_response")?;
    if tok.access_token.is_empty() {
        return Err("gmail_invalid_response");
    }
    Ok(tok)
}

#[cfg(test)]
mod client_config_tests {
    use super::Config;

    #[test]
    fn validates_oauth_client_credentials_before_storage() {
        let valid = Config::checked(
            "fixture.apps.googleusercontent.com".into(),
            "fixture-secret".into(),
        )
        .unwrap();
        assert_eq!(valid.id, "fixture.apps.googleusercontent.com");
        assert!(Config::checked("invalid".into(), "fixture-secret".into()).is_err());
        assert!(Config::checked(
            "bad id.apps.googleusercontent.com".into(),
            "fixture-secret".into()
        )
        .is_err());
        assert!(Config::checked(valid.id.clone(), String::new()).is_err());
        assert!(Config::checked(valid.id.clone(), "line\nbreak".into()).is_err());
        assert!(Config::checked(valid.id, "x".repeat(2049)).is_err());
    }

    #[cfg(windows)]
    #[test]
    #[ignore = "Opt-in: writes only randomly named synthetic Windows credentials"]
    fn windows_client_settings_are_saved_and_removed_independently() {
        use std::panic::{catch_unwind, resume_unwind};
        use uuid::Uuid;

        let first = format!("synthetic-client-{}", Uuid::new_v4());
        let second = format!("synthetic-client-{}", Uuid::new_v4());
        let first_id = "fixture-one.apps.googleusercontent.com";
        let second_id = "fixture-two.apps.googleusercontent.com";
        let result = catch_unwind(|| {
            Config::save(&first, first_id.into(), "fixture-secret-one".into()).unwrap();
            Config::save(&second, second_id.into(), "fixture-secret-two".into()).unwrap();
            let saved = Config::load(&first).unwrap();
            assert_eq!(saved.id, first_id);
            assert!(*saved.secret == "fixture-secret-one");

            Config::clear(&first).unwrap();
            Config::clear(&first).unwrap();
            let cleared = Config::load(&first).ok().map(|config| config.id);
            let fallback = Config::load_environment().ok().map(|config| config.id);
            assert_eq!(cleared, fallback);
            let saved = Config::load(&second).unwrap();
            assert_eq!(saved.id, second_id);
            assert!(*saved.secret == "fixture-secret-two");
        });
        let first_cleanup = Config::clear(&first);
        let second_cleanup = Config::clear(&second);
        if let Err(error) = result {
            resume_unwind(error);
        }
        first_cleanup.unwrap();
        second_cleanup.unwrap();
    }
}
