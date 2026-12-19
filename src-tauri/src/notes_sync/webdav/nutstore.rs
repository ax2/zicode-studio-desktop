use super::{response_error, Resource, SyncError, WebDav, MAX_OBJECT_BYTES};
use crate::notes_sync::{crypto::valid_digest, digest, MAX_INDEX_BYTES};
use reqwest::{header, Method, Response, StatusCode, Url};
use tokio::sync::OnceCell;

#[cfg(test)]
mod tests;
use uuid::Uuid;

const MAX_PROBE_BYTES: usize = 128;
const STAGING_PREFIX: &str = "zns-stage-";

pub(super) fn supports(url: &Url) -> bool {
    url.scheme() == "https"
        && url.host_str() == Some("dav.jianguoyun.com")
        && url.port_or_known_default() == Some(443)
}

fn bare_etag(etag: &str) -> Result<&str, SyncError> {
    if etag.len() != 22
        || !etag
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b))
    {
        return Err(SyncError::UnsupportedServer);
    }
    Ok(etag)
}

pub(super) fn response_etag(response: &Response) -> Result<String, SyncError> {
    let mut tags = response.headers().get_all(header::ETAG).iter();
    let etag = tags
        .next()
        .and_then(|tag| tag.to_str().ok())
        .ok_or(SyncError::UnsupportedServer)?;
    if tags.next().is_some() {
        return Err(SyncError::UnsupportedServer);
    }
    Ok(bare_etag(etag)?.to_owned())
}

#[derive(Clone, Copy)]
enum Folder {
    Index,
    Objects,
}

impl Folder {
    fn for_destination(path: &str) -> Result<Self, SyncError> {
        if path == "index.zns" {
            Ok(Self::Index)
        } else if path.strip_prefix("objects/").is_some_and(valid_digest) {
            Ok(Self::Objects)
        } else {
            Err(SyncError::InvalidData)
        }
    }

    fn staging_path(self) -> String {
        let prefix = match self {
            Self::Index => "",
            Self::Objects => "objects/",
        };
        format!("{prefix}{STAGING_PREFIX}{}.tmp", Uuid::new_v4())
    }

    fn limit(self) -> usize {
        match self {
            Self::Index => MAX_INDEX_BYTES + 44,
            Self::Objects => MAX_OBJECT_BYTES + 44,
        }
    }
}

#[derive(Default)]
pub(super) struct Nutstore {
    index: OnceCell<()>,
    objects: OnceCell<()>,
}

pub(super) enum Creation {
    Created,
    Occupied(Resource),
}

struct OwnedStage {
    path: String,
    etag: String,
    length: usize,
    digest: String,
}

impl OwnedStage {
    fn new(path: String, resource: Resource) -> Self {
        Self {
            path,
            etag: resource.etag,
            length: resource.bytes.len(),
            digest: digest(&resource.bytes),
        }
    }

    async fn still_owned(&self, dav: &WebDav) -> Result<bool, SyncError> {
        let resource = dav.get(&self.path, self.length).await?;
        Ok(resource.is_some_and(|resource| {
            resource.etag == self.etag && digest(&resource.bytes) == self.digest
        }))
    }

    async fn cleanup(&self, dav: &WebDav) {
        // Nutstore ignores DELETE preconditions. The UUID path and byte-exact version check
        // scope cleanup to our private stage. Leave it alone if any ownership check fails.
        if matches!(self.still_owned(dav).await, Ok(true)) {
            if let Ok(request) = dav.request(Method::DELETE, &self.path) {
                let _ = request.send().await;
            }
        }
    }
}

impl Nutstore {
    pub(super) async fn initialize(&self, dav: &WebDav) -> Result<(), SyncError> {
        self.index
            .get_or_try_init(|| probe(dav, Folder::Index))
            .await?;
        self.objects
            .get_or_try_init(|| probe(dav, Folder::Objects))
            .await?;
        Ok(())
    }

    pub(super) async fn create(
        &self,
        dav: &WebDav,
        path: &str,
        bytes: &[u8],
    ) -> Result<Creation, SyncError> {
        let folder = Folder::for_destination(path)?;
        match folder {
            Folder::Index => self.index.get(),
            Folder::Objects => self.objects.get(),
        }
        .ok_or(SyncError::UnsupportedServer)?;

        let stage = stage(dav, folder, bytes).await?;
        let result = async {
            let moved = move_without_overwrite(dav, &stage.path, path).await?;
            match moved.status() {
                StatusCode::CREATED => {
                    // Uncertain or non-atomic responses must not be treated as a successful create.
                    if dav.get(&stage.path, stage.length).await?.is_some() {
                        return Err(SyncError::UnsupportedServer);
                    }
                    let saved = dav
                        .get(path, folder.limit())
                        .await?
                        .ok_or(SyncError::UnsupportedServer)?;
                    if saved.bytes == bytes {
                        Ok(Creation::Created)
                    } else {
                        Ok(Creation::Occupied(saved))
                    }
                }
                StatusCode::CONFLICT | StatusCode::PRECONDITION_FAILED => {
                    let existing = dav
                        .get(path, folder.limit())
                        .await?
                        .ok_or(SyncError::UnsupportedServer)?;
                    if !stage.still_owned(dav).await? {
                        return Err(SyncError::UnsupportedServer);
                    }
                    Ok(Creation::Occupied(existing))
                }
                status if status.is_success() => Err(SyncError::UnsupportedServer),
                _ => Err(response_error(&moved)),
            }
        }
        .await;
        if !matches!(&result, Ok(Creation::Created)) {
            stage.cleanup(dav).await;
        }
        result
    }

    pub(super) async fn commit(
        &self,
        dav: &WebDav,
        bytes: Vec<u8>,
        expected: Option<&str>,
    ) -> Result<(), SyncError> {
        if let Some(etag) = expected {
            self.index.get().ok_or(SyncError::UnsupportedServer)?;
            // Do not advance the local baseline until this conditional write is visible.
            // Another writer may already have published a later version.
            conditional_put(dav, "index.zns", bytes.clone(), etag).await?;
            let saved = dav
                .get("index.zns", Folder::Index.limit())
                .await?
                .ok_or(SyncError::UnsupportedServer)?;
            if saved.etag == etag {
                return Err(SyncError::UnsupportedServer);
            }
            return if saved.bytes == bytes {
                Ok(())
            } else {
                Err(SyncError::RemoteChanged)
            };
        }
        match self.create(dav, "index.zns", &bytes).await? {
            Creation::Created => Ok(()),
            Creation::Occupied(_) => Err(SyncError::RemoteChanged),
        }
    }
}

async fn stage(dav: &WebDav, folder: Folder, bytes: &[u8]) -> Result<OwnedStage, SyncError> {
    if bytes.len() > folder.limit() {
        return Err(SyncError::TooLarge);
    }
    let path = folder.staging_path();
    if dav.get(&path, 0).await?.is_some() {
        return Err(SyncError::UnsupportedServer);
    }
    // Nutstore ignores If-None-Match on PUT. Only this fresh, randomly named sibling may use it.
    let written = dav.put(&path, bytes.to_vec(), None).await?;
    if written.status() != StatusCode::CREATED {
        return Err(if written.status().is_success() {
            SyncError::UnsupportedServer
        } else {
            response_error(&written)
        });
    }
    let saved = dav
        .get(&path, bytes.len())
        .await?
        .ok_or(SyncError::UnsupportedServer)?;
    if saved.bytes != bytes {
        return Err(SyncError::UnsupportedServer);
    }
    Ok(OwnedStage::new(path, saved))
}

async fn conditional_put(
    dav: &WebDav,
    path: &str,
    bytes: Vec<u8>,
    etag: &str,
) -> Result<(), SyncError> {
    let written = dav.put(path, bytes, Some(bare_etag(etag)?)).await?;
    match written.status() {
        StatusCode::OK | StatusCode::NO_CONTENT => Ok(()),
        status if status.is_success() => Err(SyncError::UnsupportedServer),
        _ => Err(response_error(&written)),
    }
}

async fn move_without_overwrite(
    dav: &WebDav,
    source: &str,
    destination: &str,
) -> Result<Response, SyncError> {
    let parent = |path: &str| {
        path.rsplit_once('/')
            .map_or("", |(folder, _)| folder)
            .to_owned()
    };
    if parent(source) != parent(destination) || source == destination {
        return Err(SyncError::InvalidData);
    }
    let method = Method::from_bytes(b"MOVE").map_err(|_| SyncError::InvalidData)?;
    dav.request(method, source)?
        .header("Destination", dav.url(destination)?.as_str())
        .header("Overwrite", "F")
        .send()
        .await
        .map_err(|_| SyncError::Network)
}

async fn probe(dav: &WebDav, folder: Folder) -> Result<(), SyncError> {
    let token = Uuid::new_v4();
    let first = format!("source-{token}");
    let second = format!("changed-{token}");
    let destination = format!("destination-{token}");
    let mut source = stage(dav, folder, first.as_bytes()).await?;
    let occupied = match stage(dav, folder, destination.as_bytes()).await {
        Ok(occupied) => occupied,
        Err(error) => {
            source.cleanup(dav).await;
            return Err(error);
        }
    };
    let result = async {
        let old = source.etag.clone();
        conditional_put(dav, &source.path, second.as_bytes().to_vec(), &old).await?;
        let current = dav
            .get(&source.path, MAX_PROBE_BYTES)
            .await?
            .ok_or(SyncError::UnsupportedServer)?;
        if current.bytes != second.as_bytes() || current.etag == old {
            return Err(SyncError::UnsupportedServer);
        }
        source = OwnedStage::new(source.path.clone(), current);
        match conditional_put(dav, &source.path, first.as_bytes().to_vec(), &old).await {
            Err(SyncError::RemoteChanged) => {}
            Ok(()) => {
                // An unsafe server rewrote this disposable path. Recover cleanup ownership
                // only after verifying the bytes of the marker we just attempted to write.
                if let Some(saved) = dav.get(&source.path, MAX_PROBE_BYTES).await? {
                    if saved.bytes == first.as_bytes() {
                        source = OwnedStage::new(source.path.clone(), saved);
                    }
                }
                return Err(SyncError::UnsupportedServer);
            }
            Err(error) => return Err(error),
        }

        let refused = move_without_overwrite(dav, &source.path, &occupied.path).await?;
        match refused.status() {
            StatusCode::CONFLICT | StatusCode::PRECONDITION_FAILED => {}
            status if status.is_success() => return Err(SyncError::UnsupportedServer),
            _ => return Err(response_error(&refused)),
        }
        if !source.still_owned(dav).await? || !occupied.still_owned(dav).await? {
            return Err(SyncError::UnsupportedServer);
        }
        let fresh = folder.staging_path();
        if dav.get(&fresh, 0).await?.is_some() {
            return Err(SyncError::UnsupportedServer);
        }
        let moved = move_without_overwrite(dav, &source.path, &fresh).await?;
        if moved.status() != StatusCode::CREATED {
            return Err(if moved.status().is_success() {
                SyncError::UnsupportedServer
            } else {
                response_error(&moved)
            });
        }
        if dav.get(&source.path, MAX_PROBE_BYTES).await?.is_some() {
            return Err(SyncError::UnsupportedServer);
        }
        let saved = dav
            .get(&fresh, MAX_PROBE_BYTES)
            .await?
            .ok_or(SyncError::UnsupportedServer)?;
        if saved.bytes != second.as_bytes() || !occupied.still_owned(dav).await? {
            return Err(SyncError::UnsupportedServer);
        }
        source = OwnedStage::new(fresh, saved);
        Ok(())
    }
    .await;
    source.cleanup(dav).await;
    occupied.cleanup(dav).await;
    result
}
