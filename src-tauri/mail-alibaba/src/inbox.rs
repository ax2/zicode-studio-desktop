use super::*;
use mail_parser::MessageParser;
use native_tls::{TlsConnector, TlsStream};
use serde::{Deserialize, Serialize};
use std::{
    io::{self, Read, Write},
    net::{TcpStream, ToSocketAddrs},
    time::Instant,
};
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Cursor {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub folder: Option<String>,
    pub uid_validity: u32,
    pub before: u32,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Summary {
    pub uid: u32,
    pub subject: String,
    pub sender: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sender_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sent_at_ms: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub to: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cc: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unread: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub starred: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub snippet: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub has_attachments: Option<bool>,
    pub reply_to: String,
    pub message_id: Option<String>,
    pub size: u32,
    #[serde(default)]
    pub header_limited: bool,
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Attachment {
    pub id: usize,
    pub name: String,
    pub size: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) source: Option<AttachmentSource>,
}
#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AttachmentSource {
    section: Vec<u32>,
    content_id: Option<String>,
    md5: Option<String>,
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Letter {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub inline_images: Option<Vec<crate::inline_images::InlineImage>>,
    #[serde(default)]
    pub attachments: Vec<Attachment>,
    #[serde(default)]
    pub body_limited: bool,
    pub summary: Summary,
    pub text: String,
    pub html: Option<String>,
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Page {
    #[serde(default)]
    pub pending: bool,
    pub uid_validity: u32,
    pub messages: Vec<Summary>,
    pub next: Option<Cursor>,
}
#[derive(Serialize, Deserialize)]
pub struct Folder {
    pub id: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub delimiter: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none", rename = "specialUse", alias = "role")]
    pub special_use: Option<String>,
    #[serde(default, rename = "moveSupported", skip_serializing_if = "Option::is_none")]
    pub move_supported: Option<bool>,
}

fn unescape_mailbox_name(quoted: &str) -> Option<String> {
    let mut chars = quoted.chars();
    let mut decoded = String::with_capacity(quoted.len());
    while let Some(c) = chars.next() {
        let character = if c == '\\' {
            match chars.next()? {
                c @ ('\\' | '"') => c,
                _ => return None,
            }
        } else {
            c
        };
        decoded.push(character);
    }
    Some(decoded)
}

// IMAP modified UTF-7 uses UTF-16BE runs after '&', with ',' in place of '/'.
fn folder_name(mut wire: &str) -> Option<String> {
    use base64::{engine::general_purpose::STANDARD_NO_PAD, Engine};
    let mut name = String::new();
    while let Some((plain, tail)) = wire.split_once('&') {
        name.push_str(plain);
        let (encoded, rest) = tail.split_once('-')?;
        if encoded.is_empty() {
            name.push('&');
        } else {
            let bytes = STANDARD_NO_PAD.decode(encoded.replace(',', "/")).ok()?;
            if bytes.len() % 2 != 0 { return None; }
            let units = bytes.chunks_exact(2).map(|b| u16::from_be_bytes([b[0], b[1]]));
            for letter in char::decode_utf16(units) { name.push(letter.ok()?); }
        }
        wire = rest;
    }
    name.push_str(wire);
    Some(name)
}

#[cfg(test)]
mod folder_metadata_tests {
    use super::*;

    #[test]
    fn list_uses_the_actual_delimiter_and_keeps_legacy_folder_records_readable() {
        let raw = concat!(
            "* LIST (\\aRchiVe) \".\" \"Projects\"\r\n",
            "* LIST () \".\" \"Projects.&bUuL1Q-\"\r\n",
            "* LIST () NIL \"Flat/Archive\"\r\n",
            "* LIST () \"\\\\\" \"Path\\\\Folder\"\r\n",
            "* LIST (\\Noselect) \"/\" \"Nonselectable\"\r\n",
            "* LIST (\\NonExistent) \"/\" \"Gone\"\r\n",
            "A1 OK completed\r\n",
        );
        let folders = Alibaba::parse_folder_list(raw.as_bytes()).unwrap();
        let lookup = |id: &str| folders.iter().find(|row| row.id == id).unwrap();
        assert_eq!(folders.len(), 4);
        assert_eq!(lookup("Projects").delimiter.as_deref(), Some("."));
        assert_eq!(lookup("Projects").special_use.as_deref(), Some("archive"));
        let child = lookup("Projects.&bUuL1Q-");
        assert_eq!(child.name, "Projects.测试");
        assert_eq!(child.delimiter.as_deref(), Some("."));
        assert_eq!(lookup("Flat/Archive").delimiter, None);
        assert_eq!(lookup("Path\\Folder").delimiter.as_deref(), Some("\\"));

        let saved = serde_json::to_string(&folders).unwrap();
        let reopened: Vec<Folder> = serde_json::from_str(&saved).unwrap();
        assert_eq!(reopened.iter().find(|row| row.id == child.id).unwrap().delimiter.as_deref(), Some("."));
        let junk = Alibaba::parse_folder_list(b"* LIST (\\JuNk) \"/\" \"Provider Junk\"\r\nA1 OK completed\r\n").unwrap();
        assert_eq!(junk[0].special_use.as_deref(), Some("junk"));
        let legacy: Folder = serde_json::from_value(serde_json::json!({"id":"Old/Archive","name":"Old/Archive"})).unwrap();
        assert_eq!(legacy.delimiter, None);
        assert_eq!(legacy.special_use, None);
    }
}

struct Bounded {
    stream: TlsStream<TcpStream>,
    left: usize,
    deadline: Instant,
}
impl Read for Bounded {
    fn read(&mut self, out: &mut [u8]) -> io::Result<usize> {
        if self.left == 0 || Instant::now() >= self.deadline {
            return Err(io::Error::other("mail_read_limit"));
        }
        let len = out.len().min(self.left);
        let n = self.stream.read(&mut out[..len])?;
        self.left -= n;
        Ok(n)
    }
}
impl Write for Bounded {
    fn write(&mut self, b: &[u8]) -> io::Result<usize> {
        self.stream.write(b)
    }
    fn flush(&mut self) -> io::Result<()> {
        self.stream.flush()
    }
}
impl Alibaba {
    fn inbox(&self, address: &str, password: &str, folder: &str) -> Result<(imap::Session<Bounded>, u32, u32)> {
        self.inbox_with_limit(address, password, folder, 8 * 1024 * 1024)
    }
    fn inbox_with_limit(&self, address: &str, password: &str, folder: &str, limit: usize) -> Result<(imap::Session<Bounded>, u32, u32)> {
        let mut session = self.login(address, password, limit)?;
        let book = session.examine(folder).map_err(|_| "mail_inbox_unavailable")?;
        let validity = book.uid_validity.filter(|n| *n > 0).ok_or("mail_uid_validity")?;
        Ok((session, validity, book.exists))
    }
    fn login(&self, address: &str, password: &str, limit: usize) -> Result<imap::Session<Bounded>> {
        let mut tls = TlsConnector::builder();
        tls.min_protocol_version(Some(native_tls::Protocol::Tlsv12));
        if let Some(der) = &self.extra_root {
            tls.add_root_certificate(
                native_tls::Certificate::from_der(der).map_err(|_| "mail_tls")?,
            );
        }
        let deadline = Instant::now() + TIMEOUT;
        let tcp = (self.imap_host.as_str(), self.imap_port)
            .to_socket_addrs()
            .map_err(|_| "mail_connect")?
            .find_map(|ip| {
                TcpStream::connect_timeout(&ip, deadline.saturating_duration_since(Instant::now()))
                    .ok()
            })
            .ok_or("mail_connect")?;
        if let Some(observe) = &self.connection_observer { observe(&tcp)?; }
        tcp.set_read_timeout(Some(TIMEOUT))
            .and_then(|_| tcp.set_write_timeout(Some(TIMEOUT)))
            .map_err(|_| "mail_connect")?;
        let stream = tls
            .build()
            .map_err(|_| "mail_tls")?
            .connect(&self.imap_host, tcp)
            .map_err(|_| "mail_tls")?;
        let mut client = imap::Client::new(Bounded {
            stream,
            left: limit,
            deadline: Instant::now() + TIMEOUT * 2,
        });
        client.read_greeting().map_err(|_| "mail_protocol")?;
        client
            .login(address, password)
            .map_err(|(error, _)| match error {
                imap::error::Error::No(_) => "mail_client_password_or_admin_policy",
                _ => "mail_connect",
            })
    }
    pub(crate) fn folders(&self, address: &str, password: &str) -> Result<Vec<Folder>> {
        let mut session = self.login(address, password, 2 * 1024 * 1024)?;
        let capabilities = session.capabilities().ok();
        let special_use = capabilities.as_ref().is_some_and(|caps| caps.has_str("SPECIAL-USE"));
        let mut folders = Self::list_folders(&mut session, special_use)?;
        for folder in &mut folders {
            folder.move_supported = capabilities.as_ref().map(|caps| caps.has_str("MOVE"));
        }
        let _ = session.logout();
        Ok(folders)
    }

    fn list_folders(session: &mut imap::Session<Bounded>, special_use: bool) -> Result<Vec<Folder>> {
        let command = if special_use { "LIST \"\" \"*\" RETURN (SPECIAL-USE)" } else { "LIST \"\" \"*\"" };
        let response = session.run_command_and_read_response(command).map_err(|_| "mail_protocol")?;
        Self::parse_folder_list(&response)
    }

    fn parse_folder_list(response: &[u8]) -> Result<Vec<Folder>> {
        use imap_proto::types::{MailboxDatum, Response};
        use std::borrow::Cow;

        let mut folders = std::collections::BTreeMap::new();
        let mut remaining = response;
        while !remaining.is_empty() {
            let (rest, item) = imap_proto::parse_response(remaining).map_err(|_| "mail_protocol")?;
            let frame = &remaining[..remaining.len() - rest.len()];
            remaining = rest;
            let Response::MailboxData(MailboxDatum::List { flags, delimiter, name }) = item else {
                continue;
            };
            if flags.iter().any(|flag| {
                flag.eq_ignore_ascii_case("\\noselect") || flag.eq_ignore_ascii_case("\\nonexistent")
            }) {
                continue;
            }
            // The parser preserves escapes and drops the string form. The borrowed
            // mailbox ends before the closing quote only for quoted names.
            let quoted = frame.strip_suffix(b"\"\r\n").is_some_and(|prefix| {
                prefix.as_ptr_range().end == name.as_bytes().as_ptr_range().end
            });
            let name = if quoted && name.contains('\\') {
                let Some(name) = unescape_mailbox_name(name) else {
                    continue;
                };
                Cow::Owned(name)
            } else {
                Cow::Borrowed(name)
            };
            if name.is_empty() || name.chars().any(char::is_control) {
                continue;
            }
            let id = if name.eq_ignore_ascii_case("INBOX") { "INBOX" } else { &name };
            folders.entry(id.to_owned()).or_insert_with(|| Folder {
                id: id.to_owned(),
                name: folder_name(id).unwrap_or_else(|| id.to_owned()),
                delimiter: delimiter.and_then(unescape_mailbox_name).filter(|value| {
                    value.chars().count() == 1 && !value.chars().any(char::is_control)
                }),
                special_use: ["trash", "archive", "sent", "drafts", "junk"].into_iter()
                    .find(|role| flags.iter().filter_map(|flag| flag.strip_prefix('\\'))
                        .any(|flag| flag.eq_ignore_ascii_case(role)))
                    .map(str::to_owned),
                move_supported: None,
            });
        }
        Ok(folders.into_values().collect())
    }
    pub(crate) fn list(
        &self,
        address: &str,
        password: &str,
        folder: &str,
        cursor: Option<Cursor>,
        limit: u8,
        cached: Option<(u32, &[u32])>,
    ) -> Result<(Page, Vec<u32>)> {
        if !(1..=40).contains(&limit) || cursor.as_ref().is_some_and(|c| c.before == 0) {
            return Err("mail_invalid_page");
        }
        let (mut session, validity, exists) = self.inbox(address, password, folder)?;
        if cursor.as_ref().is_some_and(|c| c.uid_validity != validity) {
            return Err("mail_inbox_changed");
        }
        // Sequence positions are contiguous even when UIDs span billions. The exact UID cursor
        // normally costs one small lookup; if it was expunged, find its predecessor in <=32 probes.
        let end = match cursor.as_ref() {
            None => exists,
            Some(c) => older_end(&mut session, exists, c.before)?,
        };
        let start = end.saturating_sub(u32::from(limit) - 1).max(1);
        let messages = if end > 0 {
            let response = session
                .run_command_and_read_response(format!(
                    "FETCH {start}:{end} (UID RFC822.SIZE FLAGS BODY.PEEK[HEADER]<0.{MAX_HEADER}>)"
                ))
                .map_err(|_| "mail_list_failed")?;
            page_summaries(&response, start, end, cursor.as_ref().map(|c| c.before))?
        } else {
            Vec::new()
        };
        let next = if start > 1 {
            messages.last().map(|m| Cursor {
                folder: (folder != "INBOX").then(|| folder.to_owned()),
                before: m.uid,
                uid_validity: validity,
            })
        } else {
            None
        };
        let mut removed = Vec::new();
        // Cached UIDs are meaningful only under the selected mailbox's UIDVALIDITY.
        if let Some((_, cached)) = cached.filter(|(epoch, uids)| {
            cursor.is_none() && *epoch == validity && !uids.is_empty()
        }) {
            let page_ids: std::collections::HashSet<_> = messages.iter().map(|m| m.uid).collect();
            let mut older = Vec::new();
            for &uid in cached {
                if next.as_ref().is_some_and(|c| uid < c.before) {
                    older.push(uid);
                } else if !page_ids.contains(&uid) {
                    removed.push(uid);
                }
            }
            // Probe only previously downloaded UIDs outside the refreshed window.
            // UID SEARCH returns identifiers without downloading old message headers.
            for batch in older.chunks(128) {
                let ids = batch.iter().map(u32::to_string).collect::<Vec<_>>().join(",");
                let present = session.uid_search(format!("UID {ids}")).map_err(|_| "mail_list_failed")?;
                removed.extend(batch.iter().copied().filter(|uid| !present.contains(uid)));
            }
        }
        Ok((Page {
            pending: false,
            uid_validity: validity,
            messages,
            next,
        }, removed))
    }
}
// The imap crate flattens omitted FLAGS and FLAGS () to the same empty slice.
fn page_summaries(
    response: &[u8],
    start: u32,
    end: u32,
    before: Option<u32>,
) -> Result<Vec<Summary>> {
    use imap_proto::types::{AttributeValue, MessageSection, Response, SectionPath};

    let mut rows = Vec::new();
    let mut sequences = std::collections::HashSet::new();
    let mut remaining = response;
    while !remaining.is_empty() {
        let (rest, item) = imap_proto::parse_response(remaining).map_err(|_| "mail_protocol")?;
        remaining = rest;
        let Response::Fetch(sequence, attrs) = item else {
            continue;
        };
        let header = attrs.iter().find_map(|value| match value {
            AttributeValue::BodySection {
                section: Some(SectionPath::Full(MessageSection::Header)),
                data: Some(header),
                ..
            }
            | AttributeValue::Rfc822Header(Some(header)) => Some(*header),
            _ => None,
        });
        // Do not match unsolicited flag-only responses to different FETCH rows or UIDs.
        let Some(header) = header else { continue };
        let uid = attrs
            .iter()
            .find_map(|value| match value {
                AttributeValue::Uid(uid) if *uid > 0 => Some(*uid),
                _ => None,
            })
            .ok_or("mail_protocol")?;
        let size = attrs
            .iter()
            .find_map(|value| match value {
                AttributeValue::Rfc822Size(size) => Some(*size),
                _ => None,
            })
            .ok_or("mail_protocol")?;
        if !(start..=end).contains(&sequence)
            || before.is_some_and(|before| uid >= before)
            || !sequences.insert(sequence)
        {
            return Err("mail_inbox_changed");
        }
        let mut flags = attrs.iter().filter_map(|value| match value {
            AttributeValue::Flags(flags) => Some(flags),
            _ => None,
        });
        let mut row = summary(header, uid, size)?;
        if let Some(flags) = flags.next().filter(|_| flags.next().is_none()) {
            row.unread = Some(!flags.iter().any(|flag| flag.eq_ignore_ascii_case("\\Seen")));
            row.starred = Some(flags.iter().any(|flag| flag.eq_ignore_ascii_case("\\Flagged")));
        }
        rows.push(row);
    }
    rows.sort_unstable_by_key(|row| std::cmp::Reverse(row.uid));
    if rows.len() != (end - start + 1) as usize
        || rows.windows(2).any(|pair| pair[0].uid == pair[1].uid)
    {
        return Err("mail_inbox_changed");
    }
    Ok(rows)
}

#[path = "inbox_parts.rs"]
mod parts;
fn older_end(session: &mut imap::Session<Bounded>, exists: u32, before: u32) -> Result<u32> {
    if before <= 1 || exists == 0 {
        return Ok(0);
    }
    let exact = session
        .uid_fetch(before.to_string(), "(UID)")
        .map_err(|_| "mail_list_failed")?;
    if let Some(seq) = exact
        .iter()
        .find(|row| row.uid == Some(before))
        .map(|r| r.message)
    {
        return if seq > 0 && seq <= exists {
            Ok(seq - 1)
        } else {
            Err("mail_inbox_changed")
        };
    }
    let (mut lo, mut hi) = (1u64, u64::from(exists) + 1);
    while lo < hi {
        let mid = (lo + hi) / 2;
        let rows = session
            .fetch(mid.to_string(), "(UID)")
            .map_err(|_| "mail_list_failed")?;
        let uid = rows
            .iter()
            // An unsolicited FLAGS response can precede the requested sequence UID.
            .filter(|r| u64::from(r.message) == mid)
            .find_map(|r| r.uid)
            .filter(|u| *u > 0)
            .ok_or("mail_inbox_changed")?;
        if uid < before {
            lo = mid + 1
        } else {
            hi = mid
        }
    }
    Ok((lo - 1) as u32)
}
fn summary(bytes: &[u8], uid: u32, size: u32) -> Result<Summary> {
    let bounded = &bytes[..bytes.len().min(MAX_HEADER)];
    let clipped = bytes.len() >= MAX_HEADER
        && !bounded.ends_with(b"\r\n\r\n")
        && !bounded.ends_with(b"\n\n");
    let header = if clipped {
        complete_header_fields(bounded)
    } else {
        bounded
    };
    match MessageParser::new().parse_headers(header) {
        Some(message) => Ok(metadata(&message, uid, size, clipped)),
        // An empty header literal still identifies a message through its FETCH metadata.
        None if clipped || matches!(bounded, b"" | b"\r\n" | b"\n") => Ok(Summary {
            uid,
            size,
            subject: String::new(),
            sender: String::new(),
            sender_name: None,
            sent_at_ms: None,
            to: None,
            cc: None,
            unread: None,
            starred: None,
            snippet: None,
            has_attachments: None,
            reply_to: String::new(),
            message_id: None,
            header_limited: clipped,
        }),
        None => Err("mail_mime_invalid"),
    }
}

fn complete_header_fields(prefix: &[u8]) -> &[u8] {
    // A field is complete only if the prefix contains the start of the next
    // field. A folded line at the limit can still change an address.
    let mut last_field = 0;
    let mut offset = 0;
    for line in prefix.split_inclusive(|byte| *byte == b'\n') {
        if !matches!(line.first(), Some(b' ' | b'\t')) {
            last_field = offset;
        }
        offset += line.len();
    }
    &prefix[..last_field]
}

fn metadata(m: &mail_parser::Message<'_>, uid: u32, size: u32, header_limited: bool) -> Summary {
    let from = m.from().and_then(|addresses| addresses.first());
    let sender = from.and_then(|mailbox| mailbox.address()).unwrap_or_default();
    let sender_name = from
        .and_then(|mailbox| mailbox.name())
        .map(str::trim)
        .filter(|name| !name.is_empty())
        .map(str::to_owned);
    // Clipped headers are only useful for display. Reconstruct no recipient.
    let reply = if header_limited {
        ""
    } else {
        m.reply_to()
            .and_then(|a| a.first())
            .and_then(|m| m.address())
            .unwrap_or(sender)
    };
    Summary {
        uid,
        size,
        sender: sender.into(),
        sender_name,
        sent_at_ms: m
            .date()
            .filter(|date| date.is_valid())
            .map(|date| date.to_timestamp() * 1000),
        to: display_recipients(m.to()),
        cc: display_recipients(m.cc()),
        unread: None,
        starred: None,
        snippet: None,
        has_attachments: None,
        reply_to: reply.into(),
        subject: m.subject().unwrap_or_default().into(),
        message_id: m.message_id().filter(|id| valid_id(id)).map(str::to_owned),
        header_limited,
    }
}

#[path = "inbox_management.rs"]
pub(crate) mod management;

fn display_recipients(addresses: Option<mail_parser::AddressList<'_>>) -> Option<String> {
    let mut field = String::new();
    for mailbox in addresses?.mailboxes() {
        let address = mailbox.address()?.trim();
        if address.is_empty() {
            return None;
        }
        if !field.is_empty() {
            field.push_str(", ");
        }
        if let Some(name) = mailbox
            .name()
            .map(str::trim)
            .filter(|name| !name.is_empty())
        {
            use std::fmt::Write;
            let _ = write!(field, "{name} <{address}>");
        } else {
            field.push_str(address);
        }
        if field.len() > 4096 {
            return None;
        }
    }
    (!field.is_empty()).then_some(field)
}

pub(crate) fn valid_id(id: &str) -> bool {
    id.len() <= 512
        && id.contains('@')
        && id
            .bytes()
            .all(|b| b.is_ascii_graphic() && !matches!(b, b'<' | b'>'))
}

#[cfg(test)]
mod display_header_tests {
    use super::*;

    #[test]
    fn reads_complete_bounded_headers_without_inventing_missing_values() {
        let bytes = b"From: Shipping <from@example.test>\r\n\
                      Date: Thu, 10 Dec 2026 13:00:00 +0800\r\n\
                      To: Operations <ops@example.test>, ops2@example.test\r\n\
                      Cc: archive@example.test\r\n\r\n";
        let fields = summary(bytes, 30, 1024).unwrap();
        assert_eq!(fields.sender_name.as_deref(), Some("Shipping"));
        assert_eq!(fields.sent_at_ms, Some(1_796_878_800_000));
        assert_eq!(
            fields.to.as_deref(),
            Some("Operations <ops@example.test>, ops2@example.test")
        );
        assert_eq!(fields.cc.as_deref(), Some("archive@example.test"));

        let mut clipped = b"Date: Thu, 10 Dec 2026 13:00:00 +0800\r\nTo: ".to_vec();
        clipped.resize(MAX_HEADER, b'x');
        let fields = summary(&clipped, 30, 1024).unwrap();
        assert!(fields.header_limited);
        assert_eq!(fields.sent_at_ms, Some(1_796_878_800_000));
        assert!(fields.to.is_none() && fields.cc.is_none() && fields.reply_to.is_empty());
    }

    #[test]
    fn list_read_state_is_bound_to_the_same_bounded_fetch_row() {
        let header = "Subject: Test\r\n\r\n";
        let mut raw = "* 3 FETCH (UID 32 FLAGS (\\Seen))\r\n".to_owned();
        let make = |seq, uid, flags| format!(
            "* {seq} FETCH (UID {uid} RFC822.SIZE 24{flags} BODY[HEADER]<0> {{{}}}\r\n{header})\r\n",
            header.len(),
        );
        raw.push_str(&make(1, 30, " FLAGS (\\sEeN \\Flagged)"));
        raw.push_str(&make(2, 31, " FLAGS ()"));
        raw.push_str(&make(3, 32, ""));
        raw.push_str("A1 OK FETCH completed\r\n");
        let rows = page_summaries(raw.as_bytes(), 1, 3, Some(33)).unwrap();
        assert_eq!(rows.iter().map(|row| row.starred).collect::<Vec<_>>(), [None, Some(false), Some(true)]);
        assert_eq!(
            rows.iter().map(|row| (row.uid, row.unread)).collect::<Vec<_>>(),
            [(32, None), (31, Some(true)), (30, Some(false))],
        );
        assert!(matches!(
            page_summaries(raw.as_bytes(), 1, 3, Some(32)),
            Err("mail_inbox_changed")
        ));
        let duplicate = make(1, 30, " FLAGS ()") + &make(1, 31, " FLAGS (\\Seen)");
        assert!(matches!(
            page_summaries(duplicate.as_bytes(), 1, 2, None),
            Err("mail_inbox_changed")
        ));
    }

    #[test]
    fn older_saved_summaries_have_no_new_fields_until_provider_supplies_them() {
        let previous = serde_json::json!({
            "uid": 30, "subject": "Old message", "sender": "ops@example.test",
            "replyTo": "ops@example.test", "messageId": null, "size": 1024
        });
        let saved: Summary = serde_json::from_value(previous).unwrap();
        assert_eq!(saved.uid, 30);
        assert!(saved.unread.is_none());
        assert!(saved.sent_at_ms.is_none() && saved.to.is_none() && saved.cc.is_none());
    }
}
