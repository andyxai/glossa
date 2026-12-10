#!/usr/bin/env bash
set -euo pipefail

fail() {
  printf 'Glossa install: %s\n' "$*" >&2
  exit 1
}

usage() {
  cat <<'HELP'
Usage: bash ./install.sh [--source]

Install the desktop app from the release pinned in this checkout.
Use --source to build and install this checkout with the Tauri toolchain.
On Windows, run the command in Git Bash.
HELP
}

source_build=0
case "${1:-}" in
  --help|-h) usage; exit 0 ;;
  --source) source_build=1; shift ;;
esac
[[ $# == 0 ]] || fail "Unknown argument: $1"

# Update the tag and the digest of its published SHA256SUMS together.
release=v0.2.0-rc.1
manifest_digest=cd2ae12390b97b5732b44e40081f1f1b1f54350462a6e99310b812341b9405a9
system=$(uname -s)
machine=$(uname -m)
case "$system:$machine" in
  Darwin:arm64|Darwin:x86_64)
    format=app
    arch=$machine
    asset="glossa-$release-macos-$arch-dicts-all.dmg"
    ;;
  MINGW*:x86_64|MSYS*:x86_64)
    format=nsis
    arch=x64
    asset="glossa-$release-windows-$arch-setup.exe"
    ;;
  Linux:x86_64|Linux:aarch64)
    format=deb
    arch=$machine
    if [[ $machine == aarch64 ]]; then arch=arm64; fi
    asset="glossa-$release-linux-$arch-dicts-all.deb"
    ;;
  *) fail "Unsupported platform: $system $machine" ;;
esac

work=
mount=
stage=
lock=
destination=
installed=0

cleanup() {
  local status=$?
  trap - EXIT
  if [[ $installed == 0 && -n $stage && -d $stage/previous.app ]]; then
    if [[ -e $destination || -L $destination ]] || ! mv "$stage/previous.app" "$destination"; then
      printf 'Previous app kept at %s/previous.app\n' "$stage" >&2
      stage=
      status=1
    fi
  fi
  if [[ -n $stage ]]; then rm -rf -- "$stage" || status=1; fi
  if [[ -n $lock ]]; then rmdir -- "$lock" || status=1; fi
  if [[ -n $mount ]] && ! hdiutil detach "$mount" >/dev/null; then
    printf 'Disk image is still mounted at %s\n' "$mount" >&2
    work=
    status=1
  fi
  if [[ -n $work ]]; then rm -rf -- "$work" || status=1; fi
  exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

download() {
  local progress=(--silent --show-error)
  if [[ -t 2 ]]; then progress=(--progress-bar --show-error); fi
  curl --fail --location --proto '=https' --proto-redir '=https' \
    --retry 3 --connect-timeout 15 "${progress[@]}" \
    --output "$work/$1" "https://github.com/andyxai/glossa/releases/download/$release/$1" ||
    fail "Could not download $1 from $release."
}

verify_sha256() {
  local expected=$1 file=$2 digest
  [[ $expected =~ ^[[:xdigit:]]{64}$ ]] || fail "Invalid checksum for ${file##*/}."
  if command -v sha256sum >/dev/null; then
    digest=$(sha256sum < "$file")
  else
    digest=$(shasum -a 256 < "$file")
  fi
  [[ ${digest%% *} == "$expected" ]] || fail "Checksum mismatch for ${file##*/}."
}

fetch_installer() {
  local checksum
  printf 'Downloading Glossa %s for %s %s\n' "$release" "$system" "$arch"
  download SHA256SUMS
  verify_sha256 "$manifest_digest" "$work/SHA256SUMS"
  checksum=$(awk -v asset="$asset" '
    $2 == asset { digest = $1; count++ }
    END { if (count != 1) exit 1; print digest }
  ' "$work/SHA256SUMS") || fail "Missing or duplicate checksum for $asset."
  download "$asset"
  artifact="$work/$asset"
  verify_sha256 "$checksum" "$artifact"
}

bundle_id() {
  /usr/libexec/PlistBuddy -c 'Print CFBundleIdentifier' "$1/Contents/Info.plist"
}

install_macos() {
  local apps app=$artifact
  apps=${GLOSSA_INSTALL_APP_DIR:-"$HOME/Applications"}
  if [[ $source_build == 0 ]]; then
    mkdir "$work/mount"
    hdiutil attach -readonly -nobrowse -mountpoint "$work/mount" "$artifact" >/dev/null ||
      fail "Could not mount $asset."
    mount="$work/mount"
    app="$mount/Glossa.app"
  fi

  [[ $(bundle_id "$app") == com.glossa.reader ]] || fail "Invalid Glossa app bundle."
  mkdir -p -- "$apps"
  destination="$apps/Glossa.app"
  mkdir -- "$apps/.glossa-install.lock" ||
    fail "Another Glossa installation may be in progress in $apps."
  lock="$apps/.glossa-install.lock"
  if [[ -e $destination || -L $destination ]]; then
    [[ -d $destination && ! -L $destination && $(bundle_id "$destination") == com.glossa.reader ]] ||
      fail "There is a different item at $destination."
  fi

  stage=$(mktemp -d "$apps/.glossa-install.XXXXXX")
  ditto "$app" "$stage/Glossa.app"
  codesign --verify --deep --strict "$stage/Glossa.app" || fail "Glossa’s app signature is invalid."
  if [[ -d $destination ]]; then mv "$destination" "$stage/previous.app"; fi
  mv "$stage/Glossa.app" "$destination"
  installed=1
  printf 'Installed %s\n' "$destination"
}

install_linux() {
  local args=(install --no-remove -y)
  # A source build may have the same app version as the installed release.
  if [[ $source_build == 1 ]]; then args+=(--reinstall); fi
  if [[ $EUID == 0 ]]; then
    apt-get "${args[@]}" "$artifact"
  else
    sudo apt-get "${args[@]}" "$artifact"
  fi
  printf 'Installed Glossa. Launch it from your app menu or run glossa.\n'
}

if [[ $format == deb ]] && ! command -v apt-get >/dev/null; then
  fail "Linux installation requires Debian, Ubuntu, or a compatible apt-based system."
fi

work=$(mktemp -d "${TMPDIR:-/tmp}/glossa-install.XXXXXX")
# Allow apt's sandboxed worker to read the verified package.
if [[ $format == deb ]]; then chmod 755 "$work"; fi
if [[ $source_build == 1 ]]; then
  [[ -n ${BASH_SOURCE[0]:-} ]] || fail "Run bash ./install.sh --source from a Git checkout."
  root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
  cd "$root"
  [[ -f scripts/install-desktop-source.sh ]] ||
    fail "Run bash ./install.sh --source from a Glossa Git checkout."
  # shellcheck source=scripts/install-desktop-source.sh
  source scripts/install-desktop-source.sh
  build_desktop_from_source
else
  fetch_installer
fi

case "$format" in
  app) install_macos ;;
  nsis)
    MSYS2_ARG_CONV_EXCL='/S' "$artifact" /S ||
      fail "The Windows installer failed. Check the installer or any Windows prompts."
    printf 'Installed Glossa. Open it from the Start menu.\n'
    ;;
  deb) install_linux ;;
esac
