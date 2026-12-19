(async () => {
  const { marker } = await chrome.storage.local.get("marker");
  if (!marker) await chrome.storage.local.set({ marker: "saved" });
  document.body.dataset.result = marker || "fresh";
})().catch(() => {
  document.body.dataset.result = "failed";
});
