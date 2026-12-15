/**
 * Reads a downloaded picture (PNG or JPEG) with Electron's image library and scales it down to fit. Electron gives
 * BGRA pixels with premultiplied alpha; the game wants straight alpha, so semi-transparent pixels are undone.
 */
class PictureDecoder {
  /**
   * @param {Electron.NativeImage|object} nativeImage Electron's nativeImage module
   */
  constructor(nativeImage) {
    this.nativeImage = nativeImage;
  }

  /**
   * @param {Buffer} data the picture file
   * @param {number} maxWidth
   * @param {number} maxHeight
   * @returns {{width: number, height: number, bgra: Buffer}} rows top-down, straight alpha
   */
  decode(data, maxWidth, maxHeight) {
    const image = this.nativeImage.createFromBuffer(data);
    if (image.isEmpty()) throw new Error("It isn't a PNG or JPEG picture.");
    const { width, height } = image.getSize();
    const scale = Math.min(1, maxWidth / width, maxHeight / height);
    const fitted = scale < 1
      ? image.resize({ width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)),
        quality: "best" })
      : image;
    const size = fitted.getSize();
    return { width: size.width, height: size.height, bgra: PictureDecoder.straighten(fitted.toBitmap()) };
  }

  /**
   * @param {Buffer} bgra premultiplied pixels
   * @returns {Buffer} the same pixels with straight alpha
   */
  static straighten(bgra) {
    for (let at = 0; at < bgra.length; at += 4) {
      const alpha = bgra[at + 3];
      if (alpha === 0 || alpha === 255) continue;
      for (let channel = 0; channel < 3; channel++) {
        bgra[at + channel] = Math.min(255, Math.round(bgra[at + channel] * 255 / alpha));
      }
    }
    return bgra;
  }
}

module.exports = PictureDecoder;
