import CoreGraphics
import CoreText
import CoreVideo
import Foundation
import ImageIO

/// Generates the wall alignment calibration test pattern and decodes static fallback images.
public enum CalibrationPattern {
    public static func makeBuffer(bezelPx: Int, rotations: [Rotation]) -> CVPixelBuffer {
        let width = Int(WallGeometry.sourceSize.width)
        let height = Int(WallGeometry.sourceSize.height)
        guard let buffer = makePixelBuffer(width: width, height: height) else {
            fatalError("could not allocate calibration pixel buffer")
        }

        CVPixelBufferLockBaseAddress(buffer, [])
        defer { CVPixelBufferUnlockBaseAddress(buffer, []) }

        guard let baseAddress = CVPixelBufferGetBaseAddress(buffer),
              let ctx = makeBitmapContext(
                  data: baseAddress,
                  width: width,
                  height: height,
                  bytesPerRow: CVPixelBufferGetBytesPerRow(buffer)
              ) else {
            fatalError("could not create calibration CGContext")
        }

        let bezel = max(0, bezelPx)
        let virtualWidth = WallGeometry.sourceSize.width + 2 * CGFloat(bezel)
        let virtualHeight = WallGeometry.sourceSize.height
        let colorSpace = CGColorSpaceCreateDeviceRGB()

        let background = CGColor(colorSpace: colorSpace, components: [0x14 / 255.0, 0x18 / 255.0, 0x20 / 255.0, 1.0])!
        let gridColor = CGColor(colorSpace: colorSpace, components: [1.0, 1.0, 1.0, 0.15])!
        let yellow = CGColor(colorSpace: colorSpace, components: [1.0, 1.0, 0.0, 1.0])!
        let cyan = CGColor(colorSpace: colorSpace, components: [0.0, 1.0, 1.0, 1.0])!
        let white = CGColor(colorSpace: colorSpace, components: [1.0, 1.0, 1.0, 1.0])!
        let infoColor = CGColor(colorSpace: colorSpace, components: [0.85, 0.9, 0.95, 1.0])!
        let borderColors = [
            CGColor(colorSpace: colorSpace, components: [1.0, 0.15, 0.15, 1.0])!,
            CGColor(colorSpace: colorSpace, components: [0.15, 1.0, 0.25, 1.0])!,
            CGColor(colorSpace: colorSpace, components: [0.2, 0.55, 1.0, 1.0])!
        ]

        // CoreGraphics origin is bottom-left (y=0 bottom, y=1920 top = memory row 0).
        for monitor in 0..<WallGeometry.monitorCount {
            let sliceRect = WallGeometry.cropRect(monitor: monitor)
            let rotation = rotations.indices.contains(monitor) ? rotations[monitor] : .cw

            ctx.saveGState()
            ctx.clip(to: sliceRect)
            ctx.translateBy(x: -CGFloat(monitor * bezel), y: 0)

            // Virtual canvas background and 120px grid
            ctx.setFillColor(background)
            ctx.fill(CGRect(x: 0, y: 0, width: virtualWidth, height: virtualHeight))

            ctx.setStrokeColor(gridColor)
            ctx.setLineWidth(2)
            var gx: CGFloat = 0
            while gx <= virtualWidth {
                ctx.move(to: CGPoint(x: gx, y: 0))
                ctx.addLine(to: CGPoint(x: gx, y: virtualHeight))
                gx += 120
            }
            var gy: CGFloat = 0
            while gy <= virtualHeight {
                ctx.move(to: CGPoint(x: 0, y: gy))
                ctx.addLine(to: CGPoint(x: virtualWidth, y: gy))
                gy += 120
            }
            ctx.strokePath()

            // Center horizontal line across full virtual canvas
            ctx.setStrokeColor(white)
            ctx.setLineWidth(6)
            ctx.move(to: CGPoint(x: 0, y: virtualHeight / 2))
            ctx.addLine(to: CGPoint(x: virtualWidth, y: virtualHeight / 2))
            ctx.strokePath()

            // Center circle sized to cross both monitor bezel seams
            let radius = min(virtualHeight / 2 - 40, WallGeometry.monitorWidth / 2 + CGFloat(bezel) + 200)
            let center = CGPoint(x: virtualWidth / 2, y: virtualHeight / 2)
            ctx.setStrokeColor(white)
            ctx.setLineWidth(8)
            ctx.addEllipse(in: CGRect(
                x: center.x - radius,
                y: center.y - radius,
                width: radius * 2,
                height: radius * 2
            ))
            ctx.strokePath()

            // Bright yellow and cyan diagonal X lines across full virtual canvas
            ctx.setStrokeColor(yellow)
            ctx.setLineWidth(8)
            ctx.move(to: CGPoint(x: 0, y: 0))
            ctx.addLine(to: CGPoint(x: virtualWidth, y: virtualHeight))
            ctx.strokePath()

            ctx.setStrokeColor(cyan)
            ctx.setLineWidth(8)
            ctx.move(to: CGPoint(x: 0, y: virtualHeight))
            ctx.addLine(to: CGPoint(x: virtualWidth, y: 0))
            ctx.strokePath()

            ctx.restoreGState()

            // Per-monitor overlay in output coordinates
            ctx.saveGState()
            ctx.clip(to: sliceRect)

            let borderWidth: CGFloat = 16
            ctx.setStrokeColor(borderColors[monitor])
            ctx.setLineWidth(borderWidth)
            ctx.stroke(sliceRect.insetBy(dx: borderWidth / 2, dy: borderWidth / 2))

            let centerX = sliceRect.midX

            // Upward arrow near physical top (y -> 1920)
            ctx.setStrokeColor(white)
            ctx.setFillColor(white)
            ctx.setLineWidth(12)
            ctx.setLineCap(.round)
            ctx.setLineJoin(.round)
            ctx.move(to: CGPoint(x: centerX, y: 1700))
            ctx.addLine(to: CGPoint(x: centerX, y: 1850))
            ctx.strokePath()

            ctx.move(to: CGPoint(x: centerX, y: 1865))
            ctx.addLine(to: CGPoint(x: centerX - 50, y: 1790))
            ctx.addLine(to: CGPoint(x: centerX + 50, y: 1790))
            ctx.closePath()
            ctx.fillPath()

            drawCenteredText(
                "OBEN",
                at: CGPoint(x: centerX, y: 1625),
                fontSize: 64,
                color: white,
                in: ctx,
                bold: true
            )

            drawCenteredText(
                "\(monitor + 1)",
                at: CGPoint(x: centerX, y: virtualHeight / 2),
                fontSize: 360,
                color: white,
                in: ctx,
                bold: true
            )

            drawCenteredText(
                "BEZEL \(bezel)px · \(rotation.rawValue.uppercased())",
                at: CGPoint(x: centerX, y: 220),
                fontSize: 44,
                color: infoColor,
                in: ctx,
                bold: true
            )

            ctx.restoreGState()
        }

        return buffer
    }

    public static func loadFallbackImage(at url: URL) -> CVPixelBuffer? {
        guard let source = CGImageSourceCreateWithURL(url as CFURL, nil),
              let cgImage = CGImageSourceCreateImageAtIndex(source, 0, nil) else {
            return nil
        }

        let srcW = CGFloat(cgImage.width)
        let srcH = CGFloat(cgImage.height)
        guard srcW > 0, srcH > 0 else { return nil }

        let width = Int(WallGeometry.sourceSize.width)
        let height = Int(WallGeometry.sourceSize.height)
        guard let buffer = makePixelBuffer(width: width, height: height) else {
            return nil
        }

        CVPixelBufferLockBaseAddress(buffer, [])
        defer { CVPixelBufferUnlockBaseAddress(buffer, []) }

        guard let baseAddress = CVPixelBufferGetBaseAddress(buffer),
              let ctx = makeBitmapContext(
                  data: baseAddress,
                  width: width,
                  height: height,
                  bytesPerRow: CVPixelBufferGetBytesPerRow(buffer)
              ) else {
            return nil
        }

        let targetW = CGFloat(width)
        let targetH = CGFloat(height)
        let scale = max(targetW / srcW, targetH / srcH)
        let drawW = srcW * scale
        let drawH = srcH * scale
        let drawRect = CGRect(
            x: (targetW - drawW) / 2,
            y: (targetH - drawH) / 2,
            width: drawW,
            height: drawH
        )

        ctx.setFillColor(CGColor(colorSpace: CGColorSpaceCreateDeviceRGB(), components: [0, 0, 0, 1])!)
        ctx.fill(CGRect(x: 0, y: 0, width: targetW, height: targetH))
        ctx.interpolationQuality = .high
        ctx.draw(cgImage, in: drawRect)
        return buffer
    }

    private static func makePixelBuffer(width: Int, height: Int) -> CVPixelBuffer? {
        let attributes: [String: Any] = [
            kCVPixelBufferIOSurfacePropertiesKey as String: [String: Any](),
            kCVPixelBufferMetalCompatibilityKey as String: true
        ]
        var buffer: CVPixelBuffer?
        let status = CVPixelBufferCreate(
            kCFAllocatorDefault,
            width,
            height,
            kCVPixelFormatType_32BGRA,
            attributes as CFDictionary,
            &buffer
        )
        guard status == kCVReturnSuccess else { return nil }
        return buffer
    }

    private static func makeBitmapContext(
        data: UnsafeMutableRawPointer,
        width: Int,
        height: Int,
        bytesPerRow: Int
    ) -> CGContext? {
        let bitmapInfo = CGBitmapInfo.byteOrder32Little.rawValue | CGImageAlphaInfo.premultipliedFirst.rawValue
        return CGContext(
            data: data,
            width: width,
            height: height,
            bitsPerComponent: 8,
            bytesPerRow: bytesPerRow,
            space: CGColorSpaceCreateDeviceRGB(),
            bitmapInfo: bitmapInfo
        )
    }

    private static func drawCenteredText(
        _ text: String,
        at center: CGPoint,
        fontSize: CGFloat,
        color: CGColor,
        in ctx: CGContext,
        bold: Bool
    ) {
        let fontName: CFString = (bold ? "Helvetica-Bold" : "Helvetica") as CFString
        let font = CTFontCreateWithName(fontName, fontSize, nil)
        let attributes: [CFString: Any] = [
            kCTFontAttributeName: font,
            kCTForegroundColorAttributeName: color
        ]
        guard let attrString = CFAttributedStringCreate(
            kCFAllocatorDefault,
            text as CFString,
            attributes as CFDictionary
        ) else { return }
        let line = CTLineCreateWithAttributedString(attrString)
        var ascent: CGFloat = 0
        var descent: CGFloat = 0
        var leading: CGFloat = 0
        let textWidth = CGFloat(CTLineGetTypographicBounds(line, &ascent, &descent, &leading))
        ctx.saveGState()
        ctx.textMatrix = .identity
        ctx.textPosition = CGPoint(
            x: center.x - textWidth / 2,
            y: center.y - (ascent - descent) / 2
        )
        CTLineDraw(line, ctx)
        ctx.restoreGState()
    }
}
