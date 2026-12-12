# Web Watch independent package

Use the existing Web Watch entry to open the approved 1.0.0 package. Studio uses
the built-in controls if the package is unavailable. The previous 0.1.0 history
package can still be installed with its original files and approval procedure.

Build the package from the Studio checkout with the pinned frontend dependencies
installed.

    node scripts/build-watch-view-package.mjs <new-package-directory>

The 1.0.0 build uses the original Chinese dictionary from
`7370aad7:public/locales/zh-CN/shared.js`, preserved as
`packages/watch-view/zh-CN.v1.js`. The complete dictionary was part of the
approved JavaScript bundle. Keep new Studio translations in the live locale
file. The builder checks both output files before creating the directory.
If verification fails, check the source revision and locked dependencies.
Changing the approved bytes requires a separate package review.

In desktop Studio, preview that directory in the plugin manager and review the
storage and network permissions. Allow network access for both the existing
Web Watch module and the package to add or edit subscriptions and run checks.
With network access off, saved entries and their latest check summaries remain
available. Deletion asks for confirmation.

The package reads and writes the same workspace Web Watch data as the built-in
entry. A manual check accepts an existing subscription ID and uses Studio's
public-page fetch and permission checks. The View itself runs without network
access. Disabling, uninstalling or replacing the package preserves workspace
data. A change to the approved package contents requires a new Host digest and
a new permission review.

For isolated Host verification, set ZICODE_MANAGED_WATCH_PACKAGE to the exact
built directory and run the ignored
approved_managed_watch_package_upgrades_checks_and_rolls_back_in_place test
alone. It exercises synthetic workspaces and an injected page response without
contacting a website.
