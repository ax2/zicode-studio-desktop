(async () => {
  const { marker } = await chrome.storage.local.get("marker");
  const title = await chrome.action.getTitle({});
  const popup = await chrome.action.getPopup({});
  document.body.dataset.result = [
    marker,
    title,
    popup === chrome.runtime.getURL("popup.html"),
    chrome.runtime.getManifest().permissions.join(","),
  ].join("|");
})().catch(() => {
  document.body.dataset.result = "failed";
});
