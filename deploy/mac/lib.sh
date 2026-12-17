# Shared helpers for deploy/mac/install-player.sh and deploy/mac/install-worker.sh.
# Sourced by those scripts; not intended for direct execution.

# Parses [--bin-dir <PFAD> | --bin-dir=<PFAD>] and [-h|--help] into BIN_DIR.
parse_bin_dir_args() {
  local script_name="${1:-$(basename "$0")}"
  shift || true
  while [ $# -gt 0 ]; do
    case "$1" in
      --bin-dir)
        if [ $# -lt 2 ] || [ -z "$2" ]; then
          echo "FEHLER: --bin-dir benötigt ein Argument." >&2
          exit 1
        fi
        BIN_DIR="$2"
        shift 2
        ;;
      --bin-dir=*)
        BIN_DIR="${1#--bin-dir=}"
        if [ -z "$BIN_DIR" ]; then
          echo "FEHLER: --bin-dir benötigt ein Argument." >&2
          exit 1
        fi
        shift
        ;;
      -h|--help)
        echo "Verwendung: $script_name [--bin-dir <PFAD>]"
        echo "  --bin-dir <PFAD>  Zielordner für den Launcher (Standard: ~/Library/Application Support/videowand/bin, ohne sudo)"
        exit 0
        ;;
      *)
        echo "FEHLER: Unbekannte Option: $1" >&2
        exit 1
        ;;
    esac
  done
}

# render_plist <template> [home_dir] [bin_dir]
# Substitutes __HOME__ and __BIN_DIR__ literally (XML-escaped); safe for spaces, '&', '|' and '\' in paths.
render_plist() {
  local template="$1"
  local home_val="${2:-$HOME}"
  local bin_val="${3:-$BIN_DIR}"
  HOME_VALUE="$home_val" BIN_VALUE="$bin_val" awk '
    function replace_all(text, pattern, value,    out, pos) {
      out = ""
      while ((pos = index(text, pattern)) > 0) {
        out = out substr(text, 1, pos - 1) value
        text = substr(text, pos + length(pattern))
      }
      return out text
    }
    function xml_escape(text) {
      text = replace_all(text, "&", "&amp;")
      text = replace_all(text, "<", "&lt;")
      return replace_all(text, ">", "&gt;")
    }
    BEGIN { home = xml_escape(ENVIRON["HOME_VALUE"]); bin = xml_escape(ENVIRON["BIN_VALUE"]) }
    { line = replace_all($0, "__HOME__", home); print replace_all(line, "__BIN_DIR__", bin) }
  ' "$template"
}

# install_bin <src> <dest-name> [bin_dir]: sudo-free when dir is creatable/writable; sudo fallback otherwise.
install_bin() {
  local src="$1"
  local dest_name="$2"
  local dest_dir="${3:-$BIN_DIR}"
  if mkdir -p "$dest_dir" 2>/dev/null && [ -w "$dest_dir" ]; then
    install -m 755 "$src" "$dest_dir/$dest_name"
  else
    echo "==> $dest_dir nicht beschreibbar, verwende sudo"
    sudo mkdir -p "$dest_dir"
    sudo install -m 755 "$src" "$dest_dir/$dest_name"
  fi
}
