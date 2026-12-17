#!/usr/bin/env bash
# Builds mac-app (release) and assembles ~/Applications/Videowand.app (ad-hoc signed).
# Works without arguments (InstallerPipeline step 6 calls it as `/bin/bash build-control-app.sh`),
# needs only the Xcode Command Line Tools (no Homebrew / Node), on Intel and Apple Silicon alike.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(cd "$SCRIPT_DIR/../.." && pwd)"

APPS_DIR="$HOME/Applications"
FINAL_APP="$APPS_DIR/Videowand.app"
STAGE_APP="$APPS_DIR/Videowand.app.new"
OLD_APP="$APPS_DIR/Videowand.app.old"
WORK_DIR=""

cleanup() {
  rm -rf "$STAGE_APP"
  if [ -n "$WORK_DIR" ]; then rm -rf "$WORK_DIR"; fi
}
trap cleanup EXIT

if ! xcode-select -p >/dev/null 2>&1; then
  echo "FEHLER: Xcode Command Line Tools fehlen. Installieren mit: xcode-select --install" >&2
  exit 1
fi

echo "==> swift build -c release (mac-app)"
swift build -c release --package-path "$REPO_DIR/mac-app"
BIN_PATH="$(swift build -c release --show-bin-path --package-path "$REPO_DIR/mac-app")/VideowandApp"
if [ ! -x "$BIN_PATH" ]; then
  echo "FEHLER: Release-Binary nicht gefunden: $BIN_PATH" >&2
  exit 1
fi

COMMIT="$(git -C "$REPO_DIR" rev-parse HEAD 2>/dev/null || true)"
if [ -z "$COMMIT" ]; then
  echo "WARNUNG: git-Commit nicht ermittelbar (kein Git-Checkout?) – .built-commit = unknown" >&2
  COMMIT="unknown"
fi

WORK_DIR="$(mktemp -d)"

echo "==> Rendering app icon"
cat > "$WORK_DIR/icon.swift" <<'SWIFT'
import CoreGraphics
import Foundation
import ImageIO

// Dark studio icon: three portrait monitors on a rounded-square tile (1024 x 1024).
let size = 1024
let space = CGColorSpace(name: CGColorSpace.sRGB)!
guard let ctx = CGContext(data: nil, width: size, height: size, bitsPerComponent: 8, bytesPerRow: 0, space: space,
                          bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { exit(1) }

func color(_ r: CGFloat, _ g: CGFloat, _ b: CGFloat, _ a: CGFloat = 1) -> CGColor {
    CGColor(colorSpace: space, components: [r, g, b, a])!
}
func roundedPath(_ rect: CGRect, _ radius: CGFloat) -> CGPath {
    CGPath(roundedRect: rect, cornerWidth: radius, cornerHeight: radius, transform: nil)
}
func fillGradient(_ path: CGPath, _ top: CGColor, _ bottom: CGColor, in rect: CGRect) {
    ctx.saveGState()
    ctx.addPath(path)
    ctx.clip()
    let gradient = CGGradient(colorsSpace: space, colors: [top, bottom] as CFArray, locations: [0, 1])!
    ctx.drawLinearGradient(gradient, start: CGPoint(x: rect.midX, y: rect.maxY), end: CGPoint(x: rect.midX, y: rect.minY), options: [])
    ctx.restoreGState()
}

// Tile (macOS icon grid: 824 pt body inside 1024 pt canvas).
let tile = CGRect(x: 100, y: 100, width: 824, height: 824)
let tilePath = roundedPath(tile, 185)
ctx.saveGState()
ctx.setShadow(offset: CGSize(width: 0, height: -14), blur: 28, color: color(0, 0, 0, 0.45))
ctx.addPath(tilePath)
ctx.setFillColor(color(0.07, 0.07, 0.09))
ctx.fillPath()
ctx.restoreGState()
fillGradient(tilePath, color(0.16, 0.17, 0.21), color(0.05, 0.05, 0.07), in: tile)
ctx.addPath(tilePath)
ctx.setStrokeColor(color(1, 1, 1, 0.08))
ctx.setLineWidth(3)
ctx.strokePath()

// Three portrait monitors.
let monitorWidth: CGFloat = 164, monitorHeight: CGFloat = 300, gap: CGFloat = 34
let totalWidth = monitorWidth * 3 + gap * 2
let startX = (CGFloat(size) - totalWidth) / 2
let baseY: CGFloat = 340
let accents: [(CGColor, CGColor)] = [
    (color(0.36, 0.62, 1.0), color(0.20, 0.28, 0.75)),
    (color(0.62, 0.45, 1.0), color(0.32, 0.20, 0.72)),
    (color(0.28, 0.82, 0.78), color(0.12, 0.36, 0.60)),
]
for index in 0..<3 {
    let x = startX + CGFloat(index) * (monitorWidth + gap)
    let frame = CGRect(x: x, y: baseY, width: monitorWidth, height: monitorHeight)
    let framePath = roundedPath(frame, 22)
    ctx.saveGState()
    ctx.setShadow(offset: CGSize(width: 0, height: -10), blur: 18, color: color(0, 0, 0, 0.55))
    ctx.addPath(framePath)
    ctx.setFillColor(color(0.02, 0.02, 0.03))
    ctx.fillPath()
    ctx.restoreGState()
    ctx.addPath(framePath)
    ctx.setStrokeColor(color(1, 1, 1, 0.22))
    ctx.setLineWidth(4)
    ctx.strokePath()

    let screen = frame.insetBy(dx: 12, dy: 12)
    fillGradient(roundedPath(screen, 12), accents[index].0, accents[index].1, in: screen)

    // Soft highlight across the upper screen half.
    ctx.saveGState()
    ctx.addPath(roundedPath(screen, 12))
    ctx.clip()
    ctx.setFillColor(color(1, 1, 1, 0.10))
    ctx.fill(CGRect(x: screen.minX, y: screen.midY + 30, width: screen.width, height: screen.height / 2))
    ctx.restoreGState()

    // Stand.
    let neck = CGRect(x: frame.midX - 9, y: baseY - 42, width: 18, height: 44)
    ctx.setFillColor(color(0.20, 0.21, 0.25))
    ctx.fill(neck)
    let foot = roundedPath(CGRect(x: frame.midX - 44, y: baseY - 56, width: 88, height: 16), 8)
    ctx.addPath(foot)
    ctx.setFillColor(color(0.26, 0.27, 0.32))
    ctx.fillPath()
}

guard let image = ctx.makeImage(),
      let destination = CGImageDestinationCreateWithURL(URL(fileURLWithPath: CommandLine.arguments[1]) as CFURL, "public.png" as CFString, 1, nil) else { exit(1) }
CGImageDestinationAddImage(destination, image, nil)
exit(CGImageDestinationFinalize(destination) ? 0 : 1)
SWIFT
# Icon failures are non-fatal: `set -e` is inactive inside a function used as an `if` condition,
# so every step checks its own status explicitly.
render_icon() {
  swiftc -O "$WORK_DIR/icon.swift" -o "$WORK_DIR/render-icon" || return 1
  "$WORK_DIR/render-icon" "$WORK_DIR/icon-1024.png" || return 1
  local iconset="$WORK_DIR/AppIcon.iconset" spec px name
  mkdir -p "$iconset" || return 1
  for spec in "16 icon_16x16" "32 icon_16x16@2x" "32 icon_32x32" "64 icon_32x32@2x" \
              "128 icon_128x128" "256 icon_128x128@2x" "256 icon_256x256" "512 icon_256x256@2x" \
              "512 icon_512x512" "1024 icon_512x512@2x"; do
    px="${spec%% *}"
    name="${spec#* }"
    sips -z "$px" "$px" "$WORK_DIR/icon-1024.png" --out "$iconset/$name.png" >/dev/null || return 1
  done
  iconutil -c icns "$iconset" -o "$WORK_DIR/AppIcon.icns" || return 1
  [ -s "$WORK_DIR/AppIcon.icns" ]
}
HAVE_ICON=1
if ! render_icon; then
  echo "WARNUNG: App-Icon konnte nicht erzeugt werden – fahre ohne Icon fort." >&2
  HAVE_ICON=0
fi

echo "==> Assembling $STAGE_APP"
mkdir -p "$APPS_DIR"
rm -rf "$STAGE_APP"
mkdir -p "$STAGE_APP/Contents/MacOS" "$STAGE_APP/Contents/Resources"
install -m 755 "$BIN_PATH" "$STAGE_APP/Contents/MacOS/VideowandApp"
ICON_PLIST_ENTRY=""
if [ "$HAVE_ICON" = 1 ]; then
  install -m 644 "$WORK_DIR/AppIcon.icns" "$STAGE_APP/Contents/Resources/AppIcon.icns"
  ICON_PLIST_ENTRY="    <key>CFBundleIconFile</key>
    <string>AppIcon</string>
"
fi
printf '%s\n' "$COMMIT" > "$STAGE_APP/Contents/Resources/.built-commit"

{
cat <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>CFBundleIdentifier</key>
    <string>de.hochschule.wall-control</string>
    <key>CFBundleExecutable</key>
    <string>VideowandApp</string>
    <key>CFBundleName</key>
    <string>Videowand</string>
    <key>CFBundleDisplayName</key>
    <string>Videowand</string>
    <key>CFBundlePackageType</key>
    <string>APPL</string>
    <key>CFBundleInfoDictionaryVersion</key>
    <string>6.0</string>
    <key>CFBundleShortVersionString</key>
    <string>1.0</string>
    <key>CFBundleVersion</key>
    <string>1</string>
PLIST
printf '%s' "$ICON_PLIST_ENTRY"
cat <<'PLIST'
    <key>LSMinimumSystemVersion</key>
    <string>14.0</string>
    <key>NSHighResolutionCapable</key>
    <true/>
</dict>
</plist>
PLIST
} > "$STAGE_APP/Contents/Info.plist"
plutil -lint "$STAGE_APP/Contents/Info.plist" >/dev/null

echo "==> codesign (ad-hoc)"
codesign --force --deep --sign - "$STAGE_APP"
codesign --verify --deep --strict "$STAGE_APP"

echo "==> Installing $FINAL_APP"
rm -rf "$OLD_APP"
if [ -e "$FINAL_APP" ]; then
  mv "$FINAL_APP" "$OLD_APP"
fi
if ! mv "$STAGE_APP" "$FINAL_APP"; then
  echo "FEHLER: Bundle konnte nicht aktiviert werden." >&2
  if [ -e "$OLD_APP" ]; then mv "$OLD_APP" "$FINAL_APP"; fi
  exit 1
fi
rm -rf "$OLD_APP"

echo "==> done: $FINAL_APP ($COMMIT)"
