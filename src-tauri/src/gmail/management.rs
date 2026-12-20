use super::{api, oauth::Result, store, Request};
use reqwest::Client;
use std::path::Path;
use studio_alibaba_mail::ManagementReceipt;

pub(super) async fn apply(
    location: (&Path, &str, &str),
    (client, base, access): (&Client, &str, &str),
    request: Request,
    epoch: i64,
    current: impl Fn() -> Result<()>,
) -> Result<ManagementReceipt<String>> {
    let (path, scope, account) = location;
    let (ids, label_change) = match request {
        Request::ModifyMessages {
            ids,
            add_labels,
            remove_labels,
        } => (ids, Some((add_labels, remove_labels))),
        Request::TrashMessages { ids } => (ids, None),
        _ => return Err("gmail_invalid"),
    };
    let matches_change = |labels: &[String]| match &label_change {
        Some((add, remove)) => {
            add.iter().all(|label| labels.contains(label))
                && remove.iter().all(|label| !labels.contains(label))
        }
        None => labels.iter().any(|label| label == "TRASH"),
    };
    let mut receipt = ManagementReceipt::default();
    let single_star = ids.len() == 1
        && label_change.as_ref().is_some_and(|(add, remove)| {
            add.len() + remove.len() == 1 && add.iter().chain(remove).any(|l| l == "STARRED")
        });
    let mut remaining = ids.into_iter();
    for id in remaining.by_ref() {
        if let Err(error) = current() {
            receipt.error = Some(error);
            receipt.incomplete.push(id);
            break;
        }
        // Retrying a star after a lost response must not send a second write
        // when the provider already has the requested state.
        if single_star {
            let labels = api::current_labels(client, base, access, &id).await?;
            current()?;
            if matches_change(&labels) {
                store::apply_membership(path, scope, account, epoch, &id, Some(&labels))?;
                receipt.completed.push(id);
                continue;
            }
        }
        let response = match &label_change {
            Some((add, remove)) => {
                api::modify_message(client, base, access, &id, add, remove).await
            }
            None => api::trash_message(client, base, access, &id).await,
        };
        let (observed, error) = match response {
            Ok(labels) => (Ok(labels), None),
            Err(error) => {
                // Reconcile a possibly applied write without retrying it or
                // advancing to the rest of the batch.
                (
                    api::current_labels(client, base, access, &id).await,
                    Some(error),
                )
            }
        };
        let cache = match &observed {
            Ok(labels) => store::apply_membership(path, scope, account, epoch, &id, Some(labels)),
            Err("gmail_not_found") => {
                store::apply_membership(path, scope, account, epoch, &id, None)
            }
            Err(_) => Ok(()),
        };
        match observed {
            Ok(labels) if matches_change(&labels) => receipt.completed.push(id),
            Ok(_) | Err("gmail_not_found") => receipt.incomplete.push(id),
            Err(_)
                if matches!(
                    error,
                    Some(
                        "gmail_bad_request"
                            | "gmail_permission_denied"
                            | "gmail_reauthorize"
                            | "gmail_not_found"
                            | "gmail_rate_limited"
                    )
                ) =>
            {
                receipt.incomplete.push(id)
            }
            Err(_) => receipt.unknown.push(id),
        }
        receipt.error = error.or(cache.err()).or_else(|| {
            (!receipt.incomplete.is_empty() || !receipt.unknown.is_empty())
                .then_some("gmail_api_failed")
        });
        if receipt.error.is_some() {
            break;
        }
    }
    receipt.incomplete.extend(remaining);
    Ok(receipt)
}
