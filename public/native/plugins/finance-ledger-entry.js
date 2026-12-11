export const FINANCE_LEDGER_PACKAGE_ID = "com.zicode.finance.ledger";
const VIEW_ID = "finance.ledger";
const READ = "finance.ledger.read";

export function createFinanceLedgerEntry({ getRegistry, getViewHost }) {
  function revision() {
    const registry = getRegistry();
    const original = registry.get("com.zicode.finance");
    if (!original?.enabled || original.permissions?.["pi.runtime.read"] !== true) return null;
    const plugin = registry.get(FINANCE_LEDGER_PACKAGE_ID);
    if (!plugin?.enabled || plugin.origin !== "developer" ||
      plugin.permissions?.["storage.plugin"] !== true ||
      !plugin.views?.some(view => view.id === VIEW_ID && view.location === "main" &&
        view.entry === "views/main.html")) return null;
    return plugin.activationReview?.packageRevision ?? null;
  }

  return {
    revision,
    subscribe: listener => getRegistry().subscribe(listener),
    mount(container, { revision: expected, verify, read, onFailure }) {
      if (!expected || revision() !== expected) throw new Error("finance_ledger_view_unavailable");
      const viewHost = getViewHost();
      if (!viewHost) throw new Error("finance_ledger_view_unavailable");
      viewHost.renderContent(container, getRegistry().get(FINANCE_LEDGER_PACKAGE_ID), VIEW_ID, {
        verify: () => revision() === expected && verify(),
        async readCapability(capability, input) {
          if (capability !== READ || !input || typeof input !== "object" || Array.isArray(input) ||
            Object.keys(input).some(key => key !== "accountId") ||
            ("accountId" in input && (typeof input.accountId !== "string" ||
              !input.accountId || input.accountId.length > 128))) {
            throw new Error("finance_ledger_read_invalid");
          }
          return read(input.accountId);
        },
        onFailure,
      });
      return () => viewHost.deactivate(FINANCE_LEDGER_PACKAGE_ID);
    },
  };
}
