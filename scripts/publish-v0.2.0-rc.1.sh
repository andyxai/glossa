#!/usr/bin/env bash
set -Eeuo pipefail
shopt -s inherit_errexit
export LC_ALL=C
phase='initialize release'
trap 'status=$?; printf "::error title=Pre-release failed::%s (line %s, exit %s)\n" "$phase" "$LINENO" "$status"' ERR

tag=v0.2.0-rc.1
source_sha=6c2b96df1c91d28e147ba49a71b99db09e174db1
build_run=48485763165
notes="$PWD/docs/releases/v0.2.0-rc.1-notes.md"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir -p "$work/assets" "$work/verify"

test "$GH_REPO" = andyxai/glossa
gh api "repos/$GH_REPO/actions/runs/$build_run" |
  jq -e --arg sha "$source_sha" '.head_sha == $sha and .conclusion == "success"' >/dev/null

download_installer() {
  local run_id=$1 artifact=$2 extension=$3
  local folder="$work/$artifact"
  phase="download and verify $artifact"
  gh run download "$run_id" --name "$artifact" --dir "$folder" >&2
  local -a installers
  mapfile -t installers < <(find "$folder" -type f -name "*.$extension")
  test "${#installers[@]}" -eq 1
  (cd "$(dirname "${installers[0]}")" && sha256sum -c SHA256SUMS >&2)
  printf '%s\n' "${installers[0]}"
}

phase='retrieve the four verified draft assets'
for name in Glossa_0.2.0_x64-setup.exe glossa-v0.2.0-chrome.zip glossa-v0.2.0-linux-arm64-dicts-all.deb glossa-v0.2.0-linux-x86_64-dicts-all.deb; do
  gh release download v0.2.0 --pattern "$name" --dir "$work"
done
cp "$work/Glossa_0.2.0_x64-setup.exe" "$work/assets/glossa-$tag-windows-x64-setup.exe"
cp "$work/glossa-v0.2.0-chrome.zip" "$work/assets/glossa-$tag-chrome.zip"
for arch in arm64 x86_64; do
  cp "$work/glossa-v0.2.0-linux-$arch-dicts-all.deb" "$work/assets/glossa-$tag-linux-$arch-dicts-all.deb"
done

arm_mac=$(download_installer "$build_run" glossa-macos-arm64 dmg)
cp "$arm_mac" "$work/assets/glossa-$tag-macos-arm64-dicts-all.dmg"
intel_mac=$(download_installer "$GITHUB_RUN_ID" glossa-v0.2.0-rc.1-macos-intel dmg)
cp "$intel_mac" "$work/assets/glossa-$tag-macos-x86_64-dicts-all.dmg"
android=$(download_installer "$build_run" glossa-android-arm64 apk)
code=$(jq -er '.versionCode | select(type == "number" and . > 0)' "$(dirname "$android")/manifest.json")
cp "$android" "$work/assets/glossa-$tag-android-arm64-vc$code-dicts-all.apk"

phase='check the seven-asset manifest'
assets=("$work/assets/"*)
test "${#assets[@]}" -eq 7
(cd "$work/assets" && sha256sum -- * > "$work/SHA256SUMS")
cp "$work/SHA256SUMS" "$work/assets/SHA256SUMS"
assets+=("$work/assets/SHA256SUMS")

phase='prepare the pre-release draft'
releases=$(gh api --paginate "repos/$GH_REPO/releases?per_page=100")
release=$(jq -rs --arg tag "$tag" '[.[][] | select(.tag_name == $tag)][0] // empty' <<< "$releases")
if [[ -z "$release" ]]; then
  gh release create "$tag" --draft --prerelease --target "$source_sha" --title "Glossa $tag" --notes-file "$notes"
  releases=$(gh api --paginate "repos/$GH_REPO/releases?per_page=100")
  release=$(jq -ers --arg tag "$tag" '[.[][] | select(.tag_name == $tag)][0] // error("Pre-release draft not found")' <<< "$releases")
fi
jq -e '.prerelease' <<< "$release" >/dev/null

for asset in "${assets[@]}"; do
  name=$(basename "$asset")
  phase="upload and verify $name"
  if ! jq -e --arg name "$name" 'any(.assets[]; .name == $name)' <<< "$release" >/dev/null; then
    jq -e '.draft' <<< "$release" >/dev/null
    gh release upload "$tag" "$asset"
  fi
  gh release download "$tag" --pattern "$name" --dir "$work/verify"
  cmp "$asset" "$work/verify/$name"
done
(cd "$work/verify" && sha256sum -c SHA256SUMS)

phase='tag the verified release record'
gh auth setup-git --hostname github.com
record="$work/record"
git clone --quiet --no-tags --branch main "https://github.com/$GH_REPO.git" "$record"
git -C "$record" fetch --quiet --no-tags origin refs/heads/source/0.2.0
test "$(git -C "$record" rev-parse FETCH_HEAD)" = "$source_sha"
if [[ -n "$(git -C "$record" ls-remote origin "refs/tags/$tag")" ]]; then
  git -C "$record" fetch --quiet origin "refs/tags/$tag:refs/tags/$tag"
  git -C "$record" show "$tag:releases/$tag/SHA256SUMS" | cmp - "$work/SHA256SUMS"
  git -C "$record" merge-base --is-ancestor "$source_sha" "$tag"
else
  push_main=true
  if [[ -n "$(git -C "$record" diff --name-only "$source_sha" HEAD -- . ':(exclude)README*.md' ':(exclude)releases/**')" ]] ||
    ! git -C "$record" merge-base --is-ancestor "$source_sha" HEAD; then
    git -C "$record" switch --quiet --detach "$source_sha"
    push_main=false
  fi
  record_dir="$record/releases/$tag"
  mkdir -p "$record_dir"
  { printf '# Glossa %s\n\n' "$tag"; cat "$notes"; } > "$record_dir/README.md"
  cp "$work/SHA256SUMS" "$record_dir/SHA256SUMS"
  git -C "$record" add -- "releases/$tag/README.md" "releases/$tag/SHA256SUMS"
  git -C "$record" config user.name 'github-actions[bot]'
  git -C "$record" config user.email '41898282+github-actions[bot]@users.noreply.github.com'
  git -C "$record" commit -m "Record Glossa $tag"
  git -C "$record" tag -a "$tag" -m "Glossa $tag"
  if [[ "$push_main" = true ]]; then
    git -C "$record" push --atomic origin HEAD:refs/heads/main "refs/tags/$tag" ||
      git -C "$record" push origin "refs/tags/$tag"
  else
    git -C "$record" push origin "refs/tags/$tag"
  fi
fi

phase='publish and verify the public pre-release'
if jq -e '.draft' <<< "$release" >/dev/null; then
  release_id=$(jq -er .id <<< "$release")
  uploaded=$(gh api "repos/$GH_REPO/releases/$release_id/assets")
  expected=$(printf '%s\n' "${assets[@]##*/}" | sort)
  test "$(jq -r '.[].name' <<< "$uploaded" | sort)" = "$expected"
  gh release edit "$tag" --verify-tag --draft=false --prerelease --latest=false
fi
published=$(gh api "repos/$GH_REPO/releases/tags/$tag")
jq -e --arg tag "$tag" '.tag_name == $tag and .prerelease and (.draft | not) and (.assets | length == 8)' <<< "$published" >/dev/null
printf '::notice title=Glossa pre-release published::%s\n' "$(jq -r .html_url <<< "$published")"
