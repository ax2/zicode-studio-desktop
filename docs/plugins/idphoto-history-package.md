# ID Photo saved layouts

Build the read-only history package with the pinned Studio frontend dependencies.

    node scripts/build-idphoto-history-package.mjs <new-package-directory>

Preview that directory in the desktop plugin manager, review its local storage
permission and enable it. Open **ID Photo Layout** and select **Saved layouts**.
If the package is unavailable, Studio opens the built-in history on the same
entry. Both display the current workspace's saved sheets, newest first. The
built-in history can download the original output PNG. The optional View
receives a bounded preview and has no network access.

The native chooser, original-photo confirmation and PNG generation continue in
the layout workspace. The optional package does not receive originals or change
old output. Revoking the original app's storage permission hides history.
