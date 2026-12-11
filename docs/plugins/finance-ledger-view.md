# Read-only Finance simulation ledger

Use Finance → Paper Trading to manage the existing simulation ledger. On a
supporting Studio version, the same page can open the separately reviewed
read-only View from the approved directory in packages/finance-ledger-view.
Review and enable that package for Finance in the plugin manager. Then confirm
the saved ledger's workspace and choose **Open read-only ledger**. The workspace
is named before you approve reading from the current Finance session.

Use **Revoke access and return** to close the View and return to the original
workbench. Changing app, workspace, session, ownership or package access also
ends the scoped readback. If built-in Finance access is still available, the
original content remains accessible. The View reads accounts, orders and fills
through the existing local Finance runtime. Manage accounts and orders from
the built-in Finance workbench. The package does not store a copy of the ledger.

For Windows verification, use a fresh isolated Studio profile with a synthetic
simulation ledger. Create two Finance sessions in one workspace and another
workspace with a matching account name in a separate profile. Approve the View
in the first session, switch or revoke during a read, and check that only a new
explicit approval opens the View again. Disable and re-enable the package and
verify that the original workbench opens and old approval remains invalid.
Compare the saved ledger bytes before and after.
