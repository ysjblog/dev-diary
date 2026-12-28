#!/usr/bin/env bash
set -euo pipefail

fail() {
  echo "macOS release packaging blocked: $*" >&2
  exit 1
}

root_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
node_version="22.23.1"
node_gyp_version="11.5.0"
node_archive="node-v${node_version}-darwin-arm64.tar.gz"
node_sha256="ef28d8fab2c0e4314522d4bb1b7173270aa3937e93b92cb7de79c112ac1fa953"
target_dir="${CARGO_TARGET_DIR:-$root_dir/src-tauri/target}"
marker="$(mktemp "${TMPDIR:-/tmp}/devdiary-macos-release.XXXXXX")"
stage_dir="$(mktemp -d "${TMPDIR:-/tmp}/devdiary-macos-release.XXXXXX")"
rw_dmg="$stage_dir/DevDiary-rw.dmg"
unsigned_dmg="$stage_dir/DevDiary-unsigned.dmg"
mount_dir="$stage_dir/mount"
python_deps="$stage_dir/python-deps"
node_archive_path="$stage_dir/$node_archive"
node_sdk_root="$stage_dir/node-sdk"
node_root="$node_sdk_root/node-v${node_version}-darwin-arm64"
node_gyp_path="$node_root/lib/node_modules/npm/node_modules/node-gyp/bin/node-gyp.js"
dmg_root="$stage_dir/dmg-root"
native_stage="$stage_dir/better-sqlite3-release"
cleanup() {
  hdiutil detach "$mount_dir" -quiet 2>/dev/null || true
  rm -f "$marker"
  rm -rf "$stage_dir"
}
trap cleanup EXIT

cd "$root_dir"
app_version="$(node -p "require('./package.json').version")"
[[ "$app_version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || fail "package.json has an invalid release version: $app_version"
expected_dmg="$target_dir/release/bundle/dmg/DevDiary_${app_version}_aarch64.dmg"
app_path="$target_dir/release/bundle/macos/DevDiary.app"
# The DMG is public: keep the maintainer's home, volume and checkout paths out
# of compiled panic/debug strings.
# The checkout path contains a space, so pass the flags unit-separated
# (CARGO_ENCODED_RUSTFLAGS) rather than through whitespace-split RUSTFLAGS.
remap_flags=(
  "--remap-path-prefix=${CARGO_HOME:-$HOME/.cargo}=/cargo"
  "--remap-path-prefix=${RUSTUP_HOME:-$HOME/.rustup}=/rustup"
  "--remap-path-prefix=$root_dir=/devdiary"
)
[[ -z "${RUSTFLAGS:-}" ]] || fail "Unset RUSTFLAGS; CARGO_ENCODED_RUSTFLAGS carries the release flags."
unit_separator=$'\x1f'
export CARGO_ENCODED_RUSTFLAGS="$(IFS="$unit_separator"; printf '%s' "${CARGO_ENCODED_RUSTFLAGS:+$CARGO_ENCODED_RUSTFLAGS$unit_separator}${remap_flags[*]}")"
npx tauri build --bundles app --no-sign
core_bundle_dir="$app_path/Contents/Resources/core"
(
  cd "$core_bundle_dir"
  npm ci --omit=dev --ignore-scripts
  npm ls --omit=dev --depth=0 >/dev/null
)
for module in vitest vite typescript; do
  [[ ! -e "$core_bundle_dir/node_modules/$module" ]] || fail "Development-only dependency remained in the bundled Core: $module"
done
[[ -f "$core_bundle_dir/node_modules/tsx/dist/cli.mjs" ]] || fail "Bundled Core is missing its production tsx runtime."

dmg_path="$expected_dmg"
main_binary="$app_path/Contents/MacOS/app"
[[ -f "$main_binary" && "$main_binary" -nt "$marker" ]] || fail "Tauri did not create a fresh DevDiary.app: $app_path"
[[ "$(uname -m)" == "arm64" ]] || fail "The public DevDiary DMG currently targets Apple Silicon only."
if [[ -n "${DEVDIARY_NODE_ARCHIVE:-}" ]]; then
  [[ -f "$DEVDIARY_NODE_ARCHIVE" ]] || fail "DEVDIARY_NODE_ARCHIVE does not exist."
  cp "$DEVDIARY_NODE_ARCHIVE" "$node_archive_path"
else
  curl --fail --location --retry 3 --output "$node_archive_path" "https://nodejs.org/dist/v${node_version}/${node_archive}"
fi
printf '%s  %s\n' "$node_sha256" "$node_archive_path" | shasum -a 256 -c - >/dev/null
mkdir -p "$node_sdk_root"
tar -xzf "$node_archive_path" -C "$node_sdk_root" \
  "node-v${node_version}-darwin-arm64/include/node" \
  "node-v${node_version}-darwin-arm64/lib/node_modules/npm"
[[ -f "$node_root/include/node/common.gypi" ]] || fail "Verified Node SDK headers are missing."
[[ -f "$node_gyp_path" ]] || fail "Verified Node archive is missing its bundled node-gyp."
mkdir -p "$app_path/Contents/Resources/core/node/bin"
tar -xzf "$node_archive_path" -C "$app_path/Contents/Resources/core/node/bin" --strip-components=2 "node-v${node_version}-darwin-arm64/bin/node"
runtime_node="$app_path/Contents/Resources/core/node/bin/node"
"$runtime_node" --version | grep -qx "v${node_version}" || fail "Bundled Node runtime version check failed."
[[ "$("$runtime_node" "$node_gyp_path" --version)" == "v${node_gyp_version}" ]] || fail "Bundled node-gyp version check failed."
# better-sqlite3 is a native Node addon. Rebuild it against the bundled Node
# ABI instead of assuming that the developer's Node version matches Node 22.
native_module_dir="$app_path/Contents/Resources/core/node_modules/better-sqlite3"
[[ -d "$native_module_dir" ]] || fail "Bundled Core is missing better-sqlite3 sources."
(
  cd "$native_module_dir"
  "$runtime_node" "$node_gyp_path" rebuild --release --target="$node_version" --nodedir="$node_root"
)
mkdir -p "$native_stage"
cp "$native_module_dir/build/Release/better_sqlite3.node" "$native_stage/better_sqlite3.node"
cp "$native_module_dir/build/Release/test_extension.node" "$native_stage/test_extension.node"
rm -rf "$native_module_dir/build"
mkdir -p "$native_module_dir/build/Release"
cp "$native_stage"/*.node "$native_module_dir/build/Release/"
# npm keeps replaced native build trees here, and the .bin command shims embed
# absolute build paths; the runtime starts tsx/dist/cli.mjs directly and never
# loads either.
rm -rf "$app_path/Contents/Resources/core/node_modules/.ignored"
find "$app_path/Contents/Resources/core/node_modules" -type d -name .bin -prune -exec rm -rf {} +
private_hits="$(grep -rlF -e "$HOME" -e "$root_dir" "$app_path" || true)"
[[ -z "$private_hits" ]] || fail "Bundle contains private build paths: $private_hits"
while IFS= read -r -d '' executable; do
  if /usr/bin/file -b "$executable" | grep -q 'Mach-O'; then
    codesign --force --sign - "$executable"
  fi
done < <(find "$app_path" -type f -print0)
codesign --force --sign - "$app_path"
codesign --verify --deep --strict --verbose=2 "$app_path"
signature_output="$(codesign --display --verbose=4 "$app_path" 2>&1)"
grep -q '^Signature=adhoc$' <<<"$signature_output" || fail "Unable to confirm the final ad-hoc bundle seal: $signature_output"
grep -q '^Sealed Resources version=2' <<<"$signature_output" || fail "Final ad-hoc bundle seal has no sealed resources: $signature_output"
mkdir -p "$dmg_root/.background" "$mount_dir"
ditto "$app_path" "$dmg_root/DevDiary.app"
cp "$root_dir/src-tauri/icons/dmg-background.png" "$dmg_root/.background/dmg-background.png"
ln -s /Applications "$dmg_root/Applications"
hdiutil create -srcfolder "$dmg_root" -volname DevDiary -fs HFS+ -format UDRW -ov "$rw_dmg" >/dev/null
hdiutil attach "$rw_dmg" -nobrowse -mountpoint "$mount_dir" -quiet
python3 -m pip install --disable-pip-version-check --quiet --target "$python_deps" 'ds-store==1.3.3' 'mac-alias==2.2.3'
PYTHONPATH="$python_deps" python3 "$root_dir/scripts/configure-dmg-finder-layout.py" "$mount_dir"
hdiutil detach "$mount_dir" -quiet
hdiutil convert "$rw_dmg" -format UDZO -o "$unsigned_dmg" -ov >/dev/null
mkdir -p "$(dirname "$dmg_path")"
mv "$unsigned_dmg" "$dmg_path"
"$root_dir/scripts/verify-macos-release.sh" "$dmg_path"
