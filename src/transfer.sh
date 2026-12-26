set -euo pipefail
check_path() {
  local part=$1
  while [[ $part != / ]]; do
    if [[ -L $part ]]; then echo "Link: $part" >&2; exit 1; fi
    part=$(dirname -- "$part")
  done
}
check_path "$p"
[[ $p != "$HOME" && ! "$p" -ef "$HOME" ]] || exit 1
if (( ! size )); then
  [[ -f $p || -d $p ]] || exit 1
  bad=$(find "$p" \( ! -type f ! -type d -o -type f -links +1 -o -iname .ssh \) -print -quit)
  [[ -z $bad ]] || exit 1
  exec tar -cf - -C "$(dirname -- "$p")" -- "./$(basename -- "$p")"
fi

tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
cat >"$tmp/in"
[[ $(wc -c <"$tmp/in") == "$size" ]] || exit 1
mkdir "$tmp/data"
tar -xf "$tmp/in" -C "$tmp/data"
shopt -s dotglob nullglob
roots=("$tmp"/data/*)
[[ ${#roots[@]} == 1 ]] || exit 1
root=${roots[0]}
find "$root" -print0 >"$tmp/list"
while IFS= read -r -d '' item; do
  dest="$p${item#"$root"}"
  check_path "$dest"
  if [[ -e $dest ]]; then
    [[ -d $item && -d $dest || -f $item && -f $dest ]] || exit 1
    if [[ -f $dest ]]; then [[ $(stat -c %h -- "$dest") == 1 ]] || exit 1; fi
  fi
done <"$tmp/list"
mkdir -p -- "$(dirname -- "$p")"
while IFS= read -r -d '' item; do
  dest="$p${item#"$root"}"
  if [[ -d $item ]]; then mkdir -p -- "$dest"; else mv -fT -- "$item" "$dest"; fi
done <"$tmp/list"
