//! Shared Windows login-start registry conventions.
use winreg::RegValue;

pub(crate) const RUN_KEY: &str = r"SOFTWARE\Microsoft\Windows\CurrentVersion\Run";
pub(crate) const APPROVED_KEY: &str =
    r"SOFTWARE\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run";

pub(crate) fn approval_allows_start(approved: Option<&RegValue>) -> bool {
    approved.is_none_or(|value| value.bytes.first() == Some(&2))
}
