/**
 * EXIF Orientation (1-8) of a JPEG given its leading bytes (first ~128 KB suffice),
 * or 1 when absent/unreadable. Pure so server and worker share one reader.
 */
export function readJpegExifOrientation(buf: Uint8Array): number {
  try {
    const len = buf.length;
    if (len < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return 1;
    const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    const latin1 = (from: number, to: number): string => {
      let s = '';
      for (let i = from; i < to && i < len; i++) s += String.fromCharCode(buf[i]!);
      return s;
    };
    let pos = 2;
    while (pos + 4 <= len && buf[pos] === 0xff) {
      const marker = buf[pos + 1];
      if (marker === 0xda || marker === 0xd9) break;
      const size = view.getUint16(pos + 2, false);
      if (marker === 0xe1 && latin1(pos + 4, pos + 10) === 'Exif\0\0') {
        const tiff = pos + 10;
        const le = latin1(tiff, tiff + 2) === 'II';
        const u16 = (o: number): number => view.getUint16(o, le);
        const u32 = (o: number): number => view.getUint32(o, le);
        const ifd = tiff + u32(tiff + 4);
        const count = u16(ifd);
        for (let i = 0; i < count; i++) {
          const entry = ifd + 2 + i * 12;
          if (entry + 12 > len) break;
          if (u16(entry) === 0x0112) {
            const value = u16(entry + 8);
            return value >= 1 && value <= 8 ? value : 1;
          }
        }
        return 1;
      }
      pos += 2 + size;
    }
    return 1;
  } catch {
    return 1;
  }
}
