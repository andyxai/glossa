#!/usr/bin/env bash
set -Eeuo pipefail
phase='initialize upload'
trap 'status=$?; printf "::error title=Draft attachment failed::%s (line %s, exit %s)\n" "$phase" "$LINENO" "$status"' ERR

tag=v0.2.0
version=${tag#v}
run_id=48485763165
source_sha=6c2b96df1c91d28e147ba49a71b99db09e174db1
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir -p "$work/upload" "$work/verify"

test "$GH_REPO" = andyxai/glossa
phase="verify successful workflow $run_id"
gh api "repos/$GH_REPO/actions/runs/$run_id" |
  jq -e --arg sha "$source_sha" '.head_sha == $sha and .conclusion == "success"' >/dev/null

phase="find the unpublished $tag release"
releases=$(gh api --paginate "repos/$GH_REPO/releases?per_page=100")
release=$(jq -ers --arg tag "$tag" '[.[][] | select(.tag_name == $tag and .draft)][0] // error("Draft release not found")' <<< "$releases")

fetch_installer() {
  local artifact=$1 extension=$2 destination=$3
  local folder="$work/$artifact"
  phase="download $artifact"
  gh run download "$run_id" --name "$artifact" --dir "$folder"
  local -a installers
  mapfile -t installers < <(find "$folder" -type f -name "*.$extension")
  test "${#installers[@]}" -eq 1
  local installer=${installers[0]}
  phase="verify checksum for $artifact"
  (cd "$(dirname "$installer")" && sha256sum -c SHA256SUMS)
  cp "$installer" "$destination"
}

case "$1" in
  linux-x64|linux-arm64)
    platform=$1
    case "$platform" in
      linux-x64) architecture=amd64; filename="glossa-$tag-linux-x86_64-dicts-all.deb" ;;
      linux-arm64) architecture=arm64; filename="glossa-$tag-linux-arm64-dicts-all.deb" ;;
    esac
    package="$work/upload/$filename"
    fetch_installer "glossa-$platform" deb "$package"
    phase="verify $platform package version and architecture"
    test "$(dpkg-deb -f "$package" Version)" = "$version"
    test "$(dpkg-deb -f "$package" Architecture)" = "$architecture"
    dpkg-deb --fsys-tarfile "$package" | tar -tf - > "$work/contents"
    for required in /usr/bin/glossa cedict.sqlite3 wordnet.sqlite3; do
      phase="verify $required in $platform"
      if ! grep -qiF "$required" "$work/contents"; then
        paths=$(awk '/bin\/|dict|sqlite/ { print }' "$work/contents" | sed -n '1,20p' | paste -sd ' ' -)
        echo "::error title=Relevant package entries::$paths"
        exit 1
      fi
    done
    ;;
  windows-x64)
    windows="$work/upload/Glossa_${version}_x64-setup.exe"
    fetch_installer glossa-windows-x64 exe "$windows"
    phase="verify Windows installer and bundled dictionaries"
    7z t "$windows" > "$work/windows-test"
    7z l "$windows" > "$work/windows-contents"
    for required in glossa.exe cedict.sqlite3 wordnet.sqlite3; do
      phase="verify $required in Windows package"
      grep -qiF "$required" "$work/windows-contents"
    done
    ;;
  chrome)
    phase="verify the Chrome extension"
    gh run download "$run_id" --name glossa-chrome --dir "$work/chrome"
    chrome="glossa-$tag-chrome.zip"
    unzip -tq "$work/chrome/$chrome"
    unzip -p "$work/chrome/$chrome" manifest.json |
      jq -e --arg version "$version" '.version == $version and .manifest_version == 3 and .name == "Glossa"' >/dev/null
    cp "$work/chrome/$chrome" "$work/upload/$chrome"
    ;;
  *) exit 2 ;;
esac

for asset in "$work/upload/"*; do
  filename=$(basename "$asset")
  phase="upload and download $filename"
  if ! jq -e --arg filename "$filename" 'any(.assets[]; .name == $filename)' <<< "$release" >/dev/null; then
    gh release upload "$tag" "$asset"
  fi
  gh release download "$tag" --pattern "$filename" --dir "$work/verify"
  cmp "$asset" "$work/verify/$filename"
  echo "::notice title=Verified draft attachment::$filename"
done
