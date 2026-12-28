#!/usr/bin/env bash
# Set the app version everywhere it is written. Usage: scripts/set-version.sh 1.4.0
set -euo pipefail
v="${1:?usage: scripts/set-version.sh X.Y.Z}"
[[ "$v" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "Version must look like 1.4.0"; exit 1; }
cd "$(dirname "$0")/.."
for f in src-tauri/tauri.conf.json setup/src-tauri/tauri.conf.json; do
  sed -i -E "0,/\"version\": \"[0-9.]+\"/s//\"version\": \"$v\"/" "$f"
done
for f in src-tauri/Cargo.toml setup/src-tauri/Cargo.toml; do
  sed -i -E "0,/^version = \"[0-9.]+\"/s//version = \"$v\"/" "$f"
done
sed -i -E "s/(id=\"kicker\">Version )[0-9.]+/\1$v/" setup/ui/index.html
sed -i -E "s/(iPhone Backup )[0-9.]+( ·)/\1$v\2/" ui/index.html
echo "Version set to $v"
grep -rn "\"version\": \|^version = \|Version $v\|Backup $v" src-tauri/tauri.conf.json setup/src-tauri/tauri.conf.json src-tauri/Cargo.toml setup/src-tauri/Cargo.toml setup/ui/index.html ui/index.html
