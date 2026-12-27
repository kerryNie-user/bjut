import AppKit

let folder = URL(fileURLWithPath: CommandLine.arguments[1])
for size in [16, 32, 128, 256, 512] {
    for scale in [1, 2] {
        let pixels = size * scale
        let bitmap = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: pixels, pixelsHigh: pixels,
            bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
            colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: bitmap)
        let ctx = NSGraphicsContext.current!.cgContext
        ctx.scaleBy(x: CGFloat(pixels)/100, y: CGFloat(pixels)/100)
        let tile = NSBezierPath(roundedRect: NSRect(x: 9, y: 9, width: 82, height: 82), xRadius: 20, yRadius: 20)
        NSGradient(starting: NSColor(srgbRed: 0.40, green: 0.47, blue: 0.92, alpha: 1),
                   ending: NSColor(srgbRed: 0.22, green: 0.29, blue: 0.73, alpha: 1))!.draw(in: tile, angle: -60)
        ctx.setLineWidth(3.9)
        ctx.setLineJoin(.round)
        ctx.setStrokeColor(NSColor.white.cgColor)
        for sign: CGFloat in [-1, 1] {
            ctx.saveGState()
            ctx.translateBy(x: 50, y: 50)
            ctx.scaleBy(x: sign, y: 1)
            ctx.move(to: CGPoint(x: 0, y: -21))
            ctx.addQuadCurve(to: CGPoint(x: 9, y: -15), control: CGPoint(x: 2, y: -15))
            ctx.addLine(to: CGPoint(x: 21, y: -15))
            ctx.addLine(to: CGPoint(x: 21, y: 18))
            ctx.addLine(to: CGPoint(x: 9, y: 18))
            ctx.addQuadCurve(to: CGPoint(x: 0, y: 11), control: CGPoint(x: 2, y: 18))
            ctx.closePath()
            ctx.strokePath()
            ctx.restoreGState()
        }
        NSGraphicsContext.restoreGraphicsState()
        let suffix = scale == 2 ? "@2x" : ""
        let name = "icon_\(size)x\(size)\(suffix).png"
        try bitmap.representation(using: .png, properties: [:])!.write(to: folder.appendingPathComponent(name))
    }
}
