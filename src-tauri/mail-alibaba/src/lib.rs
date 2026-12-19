//! Alibaba enterprise mail: TLS-only transport and account-scoped local state.
pub mod directory_preferences;
pub mod inline_images;
mod forward;
mod inbox;
mod journal;
mod outbox;
pub use outbox::{compose_attached, draft_attachments};
pub use forward::save_forward_draft;
pub const DRAFT_ATTACHMENT_SCHEMA: &str = include_str!("draft_attachments.sql");

#[derive(serde::Serialize)]
pub struct ManagementReceipt<T> {
    pub completed: Vec<T>,
    pub incomplete: Vec<T>,
    pub unknown: Vec<T>,
    pub error: Option<&'static str>,
}

impl<T> Default for ManagementReceipt<T> {
    fn default() -> Self {
        Self { completed: Vec::new(), incomplete: Vec::new(), unknown: Vec::new(), error: None }
    }
}

pub fn parse_reply_headers(address: &str, subject: &str) -> Option<(String, String)> {
    if [address, subject]
        .iter()
        .any(|header| header.len() > 4096 || header.chars().any(char::is_control))
    {
        return None;
    }
    let source = format!("To: {address}\r\nSubject: {subject}\r\n\r\n");
    let message = mail_parser::MessageParser::new().parse(source.as_bytes())?;
    let mut addresses = message.to()?.mailboxes();
    let recipient = addresses.next()?.address()?.to_owned();
    addresses.next().is_none().then(|| (recipient, message.subject().unwrap_or_default().to_owned()))
}

pub use inbox::{Attachment, Cursor, Folder, Letter, Page, Summary};
pub use journal::{initialize_cache, Account, Mailbox, StoredDraft};
use std::time::Duration;

pub type Result<T> = std::result::Result<T, &'static str>;
const TIMEOUT: Duration = Duration::from_secs(15);
const MAX_MESSAGE: usize = 4 * 1024 * 1024;
const MAX_HEADER: usize = 65536;
pub const IMAP_HOST: &str = "imap.qiye.aliyun.com";
pub const SMTP_HOST: &str = "smtp.qiye.aliyun.com";

type ConnectionObserver = Box<dyn Fn(&std::net::TcpStream) -> Result<()> + Send + Sync>;

impl Alibaba {
    pub fn observe_imap_connection(&mut self, observe: impl Fn(&std::net::TcpStream) -> Result<()> + Send + Sync + 'static) {
        self.connection_observer = Some(Box::new(observe));
    }
}

/// Production endpoints are fixed. Only private loopback fixtures can override them.
pub struct Alibaba {
    imap_host: String,
    imap_port: u16,
    smtp_host: String,
    smtp_port: u16,
    extra_root: Option<Vec<u8>>,
    connection_observer: Option<ConnectionObserver>,
}
impl Default for Alibaba {
    fn default() -> Self {
        Self {
            imap_host: IMAP_HOST.into(),
            imap_port: 993,
            smtp_host: SMTP_HOST.into(),
            smtp_port: 465,
            extra_root: None,
            connection_observer: None,
        }
    }
}
#[cfg(test)]
mod tests;
