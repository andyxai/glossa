#!/usr/bin/env bash

# Called from the repository root by install.sh with format, arch, work, and fail available.
# Build output goes to stderr. The verified bundle is copied into work and returned in artifact.
build_desktop_from_source() {
  artifact=$(build_desktop_source_bundle)
}

source_artifact_is_fresh() {
  # Use find because the Bash version shipped with macOS compares whole seconds.
  [[ -f "$1" && -n "$(find "$1" -newer "$2" -print)" ]]
}

build_desktop_source_bundle() {
  local platform node_arch rust_arch mac_arch deb_arch rust_host rust_cargo
  local target_dir cargo_target lock_dir lock_cleanup version bundle_dir built package staged
  case "$arch" in
    arm64) node_arch=arm64; rust_arch=aarch64; mac_arch=arm64; deb_arch=arm64 ;;
    x64|x86_64) node_arch=x64; rust_arch=x86_64; mac_arch=x86_64; deb_arch=amd64 ;;
    *) fail "Unsupported source build architecture: $arch" ;;
  esac
  case "$format" in
    app) platform=darwin ;;
    nsis) platform=win32 ;;
    deb) platform=linux ;;
    *) fail "Unsupported source build format: $format" ;;
  esac
  [[ -d "${work:-}" ]] || fail "The installer staging directory is missing."

  command -v node >/dev/null && command -v npm >/dev/null ||
    fail "Building Glossa requires Node.js 24 or newer and npm. Install them and run this command again."
  node -e 'process.exit(Number(process.versions.node.split(".")[0]) < 24 ? 1 : 0)' ||
    fail "Building Glossa requires Node.js 24 or newer. Check node --version."
  [[ "$(node -p 'process.platform + ":" + process.arch')" == "$platform:$node_arch" ]] ||
    fail "Install native Node.js for $platform/$node_arch before building Glossa."

  case "$format" in
    app)
      xcode-select -p >/dev/null 2>&1 && xcrun --sdk macosx --find clang >/dev/null 2>&1 ||
        fail "Install the macOS Command Line Tools with xcode-select --install, then try again."
      ;;
    nsis)
      command -v cygpath >/dev/null ||
        fail "Run this command from Git Bash on Windows."
      [[ "$node_arch" == x64 ]] ||
        fail "The Windows source installer currently supports x64."
      ;;
    deb)
      if ! command -v cc >/dev/null || ! command -v dpkg-deb >/dev/null ||
        ! command -v pkg-config >/dev/null ||
        ! pkg-config --exists webkit2gtk-4.1 gtk+-3.0 librsvg-2.0 openssl; then
        fail "Install the Debian/Ubuntu build dependencies first: sudo apt-get install build-essential pkg-config libwebkit2gtk-4.1-dev libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev"
      fi
      ;;
  esac

  # Some rustup distributions expose rustup on PATH without the cargo/rustc proxies.
  if ! command -v cargo >/dev/null || ! command -v rustc >/dev/null; then
    if command -v rustup >/dev/null && rust_cargo=$(rustup which cargo 2>/dev/null); then
      if [[ "$format" == nsis ]]; then
        rust_cargo=$(cygpath -au "$rust_cargo") || fail "Unable to locate the Rust toolchain in Git Bash."
      fi
      export PATH="${rust_cargo%/*}:$PATH"
    fi
  fi
  cargo --version >/dev/null 2>&1 && rustc --version >/dev/null 2>&1 ||
    fail "Install or update the stable Rust toolchain with rustup, then try again."
  rust_host=$(rustc -vV | tr -d '\r' | sed -n 's/^host: //p')
  case "$format" in
    app)
      [[ "$rust_host" == "$rust_arch-apple-darwin" ]] ||
        fail "Use the native stable Rust toolchain for $node_arch on macOS."
      ;;
    nsis)
      [[ "$rust_host" == x86_64-pc-windows-msvc ]] ||
        fail "Use stable-x86_64-pc-windows-msvc in rustup. Install Visual Studio Build Tools with Desktop development with C++ and a Windows SDK."
      ;;
    deb)
      [[ "$rust_host" == "$rust_arch-"*"-linux-gnu" ]] ||
        fail "Use the native stable GNU Rust toolchain for $node_arch on Debian or Ubuntu."
      ;;
  esac

  target_dir="$(pwd -P)/apps/desktop/src-tauri/target"
  mkdir -p "$target_dir" || fail "Unable to prepare the build directory: $target_dir"
  lock_dir="$target_dir/.glossa-source-install.lock"
  mkdir "$lock_dir" ||
    fail "Unable to lock $target_dir. If no other installer is building, remove the empty directory $lock_dir and try again."
  printf -v lock_cleanup '%q' "$lock_dir"
  trap "rmdir $lock_cleanup" EXIT
  trap 'exit 130' INT
  trap 'exit 143' TERM

  cargo_target="$target_dir"
  if [[ "$format" == nsis ]]; then
    cargo_target=$(cygpath -am "$target_dir") ||
      fail "Unable to convert the build directory to a native Windows path."
  fi
  export CARGO_TARGET_DIR="$cargo_target"
  unset CARGO_BUILD_TARGET
  version=$(node -p 'require("./apps/desktop/src-tauri/tauri.conf.json").version') ||
    fail "Unable to read the Glossa source version."

  printf 'Installing source-build dependencies and preparing offline dictionaries…\n' >&2
  npm ci --include=dev --no-audit --no-fund >&2 ||
    fail "npm could not install the locked dependencies. Check the output above."
  node scripts/dicts/fetch.mjs >&2 && node scripts/dicts/build.mjs >&2 ||
    fail "Could not prepare the built-in dictionaries. Check the output above."
  printf 'Building Glossa %s from source. The first build can take several minutes.\n' "$version" >&2
  if ! node scripts/tauri-profile.mjs desktop build --bundles "$format" -- --locked >&2; then
    if [[ "$format" == nsis ]]; then
      fail "The build failed. On Windows, install Visual Studio Build Tools with Desktop development with C++ and a Windows SDK. Check the build output above."
    fi
    fail "The Glossa build failed. Check the build output above."
  fi

  bundle_dir="$target_dir/release/bundle"
  case "$format" in
    app)
      built="$bundle_dir/macos/Glossa.app"
      local plist="$built/Contents/Info.plist"
      source_artifact_is_fresh "$plist" "$lock_dir" &&
        [[
        "$(/usr/libexec/PlistBuddy -c 'Print CFBundleIdentifier' "$plist")" == com.glossa.reader &&
        "$(/usr/libexec/PlistBuddy -c 'Print CFBundleShortVersionString' "$plist")" == "$version" &&
        "$(lipo -archs "$built/Contents/MacOS/glossa")" == "$mac_arch" ]] ||
        fail "The build did not produce the expected Glossa app bundle for $arch."
      codesign --verify --deep --strict "$built" >&2 ||
        fail "The generated macOS bundle failed code-signature verification."
      ;;
    nsis)
      built="$bundle_dir/nsis/Glossa_${version}_x64-setup.exe"
      source_artifact_is_fresh "$built" "$lock_dir" ||
        fail "The build did not produce the expected Glossa installer."
      local windows_file
      windows_file=$(cygpath -am "$built") || fail "Unable to read the installer in Git Bash."
      node -e '
        const bytes = require("node:fs").readFileSync(process.argv[1])
        if (bytes.length < 64 || bytes.readUInt16LE(0) !== 0x5a4d ||
            bytes.subarray(bytes.readUInt32LE(60), bytes.readUInt32LE(60) + 4).toString("hex") !== "50450000") {
          process.exitCode = 1
        }
      ' "$windows_file" || fail "The generated installer is not a Windows executable."
      ;;
    deb)
      for package in "$bundle_dir"/deb/*.deb; do
        if source_artifact_is_fresh "$package" "$lock_dir" &&
          [[ "$(dpkg-deb -f "$package" Package)" == glossa &&
            "$(dpkg-deb -f "$package" Version)" == "$version" &&
            "$(dpkg-deb -f "$package" Architecture)" == "$deb_arch" ]]; then
          [[ -z "${built:-}" ]] || fail "The build produced more than one matching Debian package."
          built="$package"
        fi
      done
      [[ -n "${built:-}" ]] || fail "The build did not produce the expected Glossa package for $deb_arch."
      ;;
  esac
  staged="$work/${built##*/}"
  if [[ "$format" == app ]]; then
    ditto "$built" "$staged" >&2 || fail "Unable to stage the macOS app bundle."
    codesign --verify --deep --strict "$staged" >&2 ||
      fail "The staged macOS bundle failed code-signature verification."
  else
    cp "$built" "$staged" || fail "Unable to stage the generated installer."
  fi
  printf '%s\n' "$staged"
}
