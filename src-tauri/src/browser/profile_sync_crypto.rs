//! Browser-profile handoffs have their own peer identities and content keys.
use chacha20poly1305::{
    aead::{rand_core::RngCore, Aead, AeadCore, KeyInit, OsRng, Payload},
    XChaCha20Poly1305, XNonce,
};
use ed25519_dalek::{Signature, Signer, SigningKey, VerifyingKey};
use hkdf::Hkdf;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::ptr;
use uuid::Uuid;
use windows_sys::Win32::{
    Foundation::LocalFree,
    Security::Cryptography::{
        CryptProtectData, CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
    },
};
use x25519_dalek::{PublicKey, StaticSecret};
use zeroize::{Zeroize, Zeroizing};

const VERSION: u32 = 1;
const CARD_DOMAIN: &[u8] = b"zicode.browser.profile.sync.card.v1";
const TRANSFER_DOMAIN: &[u8] = b"zicode.browser.profile.sync.transfer.v1";
const MAX_CARD_BYTES: usize = 4096;
const SETTINGS_MAX_TRANSFER_BYTES: usize = 16 * 1024;
const SETTINGS_MAX_PAYLOAD_BYTES: usize = 4096;
const BOOKMARK_MAX_TRANSFER_BYTES: usize = 132 * 1024;
const BOOKMARK_MAX_PAYLOAD_BYTES: usize = 32 * 1024;

#[derive(Clone, Copy)]
pub(super) enum Content {
    Settings,
    Bookmarks,
}

impl Content {
    fn from_version(version: u32) -> Result<Self, String> {
        match version {
            VERSION => Ok(Self::Settings),
            2 => Ok(Self::Bookmarks),
            _ => Err("Unsupported browser sync transfer version".into()),
        }
    }

    fn version(self) -> u32 {
        match self {
            Self::Settings => VERSION,
            Self::Bookmarks => 2,
        }
    }

    fn max_transfer(self) -> usize {
        match self {
            Self::Settings => SETTINGS_MAX_TRANSFER_BYTES,
            Self::Bookmarks => BOOKMARK_MAX_TRANSFER_BYTES,
        }
    }

    pub(super) fn max_payload(self) -> usize {
        match self {
            Self::Settings => SETTINGS_MAX_PAYLOAD_BYTES,
            Self::Bookmarks => BOOKMARK_MAX_PAYLOAD_BYTES,
        }
    }
}

pub(super) struct OpenTransfer {
    pub(super) content: Content,
    pub(super) sequence: i64,
    pub(super) payload: Zeroizing<Vec<u8>>,
}
const INVALID: &str = "Invalid browser sync device or transfer";

pub(super) struct Keys {
    signing: SigningKey,
    exchange: StaticSecret,
}

impl Keys {
    pub(super) fn generate() -> Result<Self, String> {
        let mut signing = Zeroizing::new([0; 32]);
        let mut exchange = Zeroizing::new([0; 32]);
        for seed in [&mut signing, &mut exchange] {
            OsRng
                .try_fill_bytes(seed.as_mut())
                .map_err(|_| "Could not create a browser sync identity")?;
        }
        Ok(Self {
            signing: SigningKey::from_bytes(&signing),
            exchange: StaticSecret::from(*exchange),
        })
    }

    pub(super) fn protect(&self) -> Result<(Vec<u8>, Vec<u8>), String> {
        let exchange = Zeroizing::new(self.exchange.to_bytes());
        Ok((
            protect(
                self.signing.as_bytes(),
                b"zicode.browser.sync.signing.v1",
                true,
            )?,
            protect(exchange.as_ref(), b"zicode.browser.sync.exchange.v1", true)?,
        ))
    }

    pub(super) fn unprotect(signing: &[u8], exchange: &[u8]) -> Result<Self, String> {
        let private = |bytes, label| {
            let clear = Zeroizing::new(protect(bytes, label, false)?);
            let seed: [u8; 32] = clear.as_slice().try_into().map_err(|_| INVALID)?;
            Ok::<_, String>(Zeroizing::new(seed))
        };
        let seed = private(signing, b"zicode.browser.sync.signing.v1")?;
        Ok(Self {
            signing: SigningKey::from_bytes(&seed),
            exchange: StaticSecret::from(*private(exchange, b"zicode.browser.sync.exchange.v1")?),
        })
    }

    pub(super) fn endpoint(&self, profile: Uuid, generation: Uuid) -> Endpoint {
        Endpoint {
            profile,
            generation,
            signing: self.signing.verifying_key().to_bytes(),
            exchange: PublicKey::from(&self.exchange).to_bytes(),
        }
    }

    fn cipher(&self, peer: &Endpoint, header: &[u8]) -> Result<XChaCha20Poly1305, String> {
        let shared = self
            .exchange
            .diffie_hellman(&PublicKey::from(peer.exchange));
        if !shared.was_contributory() {
            return Err(INVALID.into());
        }
        let mut key = Zeroizing::new([0; 32]);
        Hkdf::<Sha256>::new(Some(TRANSFER_DOMAIN), shared.as_bytes())
            .expand(header, key.as_mut())
            .map_err(|_| INVALID)?;
        XChaCha20Poly1305::new_from_slice(key.as_ref()).map_err(|_| INVALID.into())
    }
}

#[derive(Clone, Debug, Deserialize, Serialize, Eq, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Endpoint {
    pub(super) profile: Uuid,
    pub(super) generation: Uuid,
    signing: [u8; 32],
    exchange: [u8; 32],
}

impl Endpoint {
    pub(super) fn fingerprint(&self) -> String {
        format!("{:x}", Sha256::digest(self.signing))
    }

    fn verify(&self, bytes: &[u8], proof: &[u8]) -> Result<(), String> {
        let key = VerifyingKey::from_bytes(&self.signing).map_err(|_| INVALID)?;
        let signature = Signature::from_slice(proof).map_err(|_| INVALID)?;
        key.verify_strict(bytes, &signature)
            .map_err(|_| INVALID.into())
    }
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Card {
    version: u32,
    endpoint: Endpoint,
    signature: Vec<u8>,
}

pub(super) fn card(keys: &Keys, endpoint: Endpoint) -> Result<String, String> {
    let bytes = signed_bytes(CARD_DOMAIN, &(VERSION, &endpoint))?;
    serde_json::to_string(&Card {
        version: VERSION,
        endpoint,
        signature: keys.signing.sign(&bytes).to_bytes().to_vec(),
    })
    .map_err(|_| INVALID.into())
}

pub(super) fn open_card(raw: &str) -> Result<Endpoint, String> {
    if raw.len() > MAX_CARD_BYTES {
        return Err(INVALID.into());
    }
    let card: Card = serde_json::from_str(raw).map_err(|_| INVALID)?;
    if card.version != VERSION {
        return Err(INVALID.into());
    }
    card.endpoint.verify(
        &signed_bytes(CARD_DOMAIN, &(card.version, &card.endpoint))?,
        &card.signature,
    )?;
    Ok(card.endpoint)
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Header {
    version: u32,
    pub(super) sender: Endpoint,
    pub(super) recipient: Endpoint,
    pub(super) sequence: i64,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Envelope {
    header: Header,
    nonce: [u8; 24],
    ciphertext: Vec<u8>,
    signature: Vec<u8>,
}

pub(super) fn seal(
    keys: &Keys,
    sender: Endpoint,
    recipient: Endpoint,
    sequence: i64,
    content: Content,
    payload: &[u8],
) -> Result<String, String> {
    if payload.len() > content.max_payload() || sequence <= 0 {
        return Err(INVALID.into());
    }
    let header = Header {
        version: content.version(),
        sender,
        recipient,
        sequence,
    };
    let aad = signed_bytes(TRANSFER_DOMAIN, &header)?;
    let cipher = keys.cipher(&header.recipient, &aad)?;
    let nonce = XChaCha20Poly1305::generate_nonce(&mut OsRng);
    let ciphertext = cipher
        .encrypt(
            &nonce,
            Payload {
                msg: payload,
                aad: &aad,
            },
        )
        .map_err(|_| INVALID)?;
    let nonce: [u8; 24] = nonce.into();
    let signature = keys.signing.sign(&signed_bytes(
        TRANSFER_DOMAIN,
        &(&header, &nonce, &ciphertext),
    )?);
    let result = serde_json::to_string(&Envelope {
        header,
        nonce,
        ciphertext,
        signature: signature.to_bytes().to_vec(),
    })
    .map_err(|_| INVALID)?;
    if result.len() > content.max_transfer() {
        return Err(INVALID.into());
    }
    Ok(result)
}

pub(super) fn open(
    keys: &Keys,
    local: &Endpoint,
    peer: &Endpoint,
    received: i64,
    raw: &str,
) -> Result<OpenTransfer, String> {
    if raw.len() > BOOKMARK_MAX_TRANSFER_BYTES {
        return Err(INVALID.into());
    }
    let envelope: Envelope = serde_json::from_str(raw).map_err(|_| INVALID)?;
    let header = &envelope.header;
    let content = Content::from_version(header.version)?;
    if raw.len() > content.max_transfer()
        || &header.sender != peer
        || &header.recipient != local
        || header.sequence <= received
        || envelope.ciphertext.len() > content.max_payload() + 16
    {
        return Err(INVALID.into());
    }
    peer.verify(
        &signed_bytes(
            TRANSFER_DOMAIN,
            &(header, &envelope.nonce, &envelope.ciphertext),
        )?,
        &envelope.signature,
    )?;
    let aad = signed_bytes(TRANSFER_DOMAIN, header)?;
    let cipher = keys.cipher(peer, &aad)?;
    let bytes = cipher
        .decrypt(
            &XNonce::from(envelope.nonce),
            Payload {
                msg: &envelope.ciphertext,
                aad: &aad,
            },
        )
        .map_err(|_| INVALID)?;
    Ok(OpenTransfer {
        content,
        sequence: header.sequence,
        payload: Zeroizing::new(bytes),
    })
}

fn signed_bytes(domain: &[u8], value: &impl Serialize) -> Result<Vec<u8>, String> {
    let mut bytes = domain.to_vec();
    bytes.push(0);
    serde_json::to_writer(&mut bytes, value).map_err(|_| INVALID)?;
    Ok(bytes)
}

pub(super) fn protect(bytes: &[u8], label: &[u8], encrypt: bool) -> Result<Vec<u8>, String> {
    let source = blob(bytes)?;
    let entropy = blob(label)?;
    let mut output = CRYPT_INTEGER_BLOB::default();
    let success = unsafe {
        if encrypt {
            CryptProtectData(
                &source,
                ptr::null(),
                &entropy,
                ptr::null(),
                ptr::null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output,
            )
        } else {
            CryptUnprotectData(
                &source,
                ptr::null_mut(),
                &entropy,
                ptr::null(),
                ptr::null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output,
            )
        }
    };
    if success == 0 || output.pbData.is_null() {
        return Err("Browser sync key storage is unavailable".into());
    }
    // DPAPI allocates these bytes. Clear the buffer before returning it to Windows.
    let result = unsafe {
        let data = std::slice::from_raw_parts_mut(output.pbData, output.cbData as usize);
        let result = data.to_vec();
        data.zeroize();
        LocalFree(output.pbData.cast());
        result
    };
    Ok(result)
}

fn blob(bytes: &[u8]) -> Result<CRYPT_INTEGER_BLOB, String> {
    Ok(CRYPT_INTEGER_BLOB {
        cbData: bytes.len().try_into().map_err(|_| INVALID)?,
        pbData: bytes.as_ptr().cast_mut(),
    })
}
