#!/usr/bin/env bash
# Run Rust type-check, optional tests, and clippy lint on the Tauri crate.
# Use --static-only for the edit loop; the release gate keeps the full check.

set -euo pipefail

STATIC_ONLY=0
SKIP_CHECK=0
MANIFEST=""
if [[ "$#" -eq 0 ]]; then
  :
elif [[ "$#" -eq 1 && "$1" == "--static-only" ]]; then
  STATIC_ONLY=1
elif [[ "$#" -eq 2 && "$1" == "--without-check" && -n "$2" ]]; then
  SKIP_CHECK=1
  MANIFEST="$2"
else
  echo "usage: check-rust.sh [--static-only | --without-check MANIFEST]" >&2
  exit 2
fi

export PATH="$HOME/.cargo/bin:$PATH"
if ! command -v cargo >/dev/null 2>&1 && command -v powershell.exe >/dev/null 2>&1; then
  WINDOWS_PROFILE="$(
    powershell.exe -NoProfile -Command '[Environment]::GetFolderPath("UserProfile")' | tr -d '\r'
  )"
  if [[ -n "$WINDOWS_PROFILE" ]]; then
    WINDOWS_CARGO_BIN="$(wslpath -u "$WINDOWS_PROFILE")/.cargo/bin"
    export PATH="$WINDOWS_CARGO_BIN:$PATH"
    if command -v cargo.exe >/dev/null 2>&1; then
      cargo() {
        cargo.exe "$@"
      }
    fi
  fi
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
MANIFEST="${MANIFEST:-$SCRIPT_DIR/../src-tauri/Cargo.toml}"
if command -v cargo.exe >/dev/null 2>&1 && command -v wslpath >/dev/null 2>&1; then
  MANIFEST="$(wslpath -w "$MANIFEST")"
fi

if ! command -v cargo >/dev/null 2>&1; then
  echo "error: cargo not found in PATH (looked under \$HOME/.cargo/bin)" >&2
  exit 127
fi

if [[ "$STATIC_ONLY" -eq 0 && "$SKIP_CHECK" -eq 0 ]]; then
  echo "==> cargo check (all targets)"
  cargo check --manifest-path "$MANIFEST" --all-targets
fi

if [[ "$STATIC_ONLY" -eq 0 ]]; then
  echo "==> cargo test"
  cargo test --manifest-path "$MANIFEST"
fi

echo "==> cargo clippy (warnings as errors)"
cargo clippy --manifest-path "$MANIFEST" --all-targets -- -D warnings

if cargo fmt --version >/dev/null 2>&1; then
  echo "==> cargo fmt --check (advisory)"
  if ! cargo fmt --manifest-path "$MANIFEST" --check >/dev/null 2>&1; then
    echo "    formatting drift detected; run 'cargo fmt --manifest-path $MANIFEST' to fix"
  fi
fi

echo "==> all rust checks passed"
