/**
 * A picture as a texture the game can draw: a 32-bit uncompressed TGA (BGRA, rows bottom-up, 8 alpha bits), the same
 * kind the addon makes for its own art. The picture sits in the top-left corner of a power-of-two canvas, and the
 * rest of the canvas is transparent.
 */
class TgaPicture {
  /**
   * @param {{width: number, height: number, bgra: Buffer}} picture straight (not premultiplied) alpha, rows top-down
   * @returns {{data: Buffer, canvasWidth: number, canvasHeight: number}}
   */
  static encode({ width, height, bgra }) {
    const canvasWidth = TgaPicture.canvas(width);
    const canvasHeight = TgaPicture.canvas(height);
    const head = Buffer.alloc(18);
    head[2] = 2;
    head.writeUInt16LE(canvasWidth, 12);
    head.writeUInt16LE(canvasHeight, 14);
    head[16] = 32;
    head[17] = 8;
    const body = Buffer.alloc(canvasWidth * canvasHeight * 4);
    for (let y = 0; y < height; y++) {
      const fileRow = canvasHeight - 1 - y;
      bgra.copy(body, fileRow * canvasWidth * 4, y * width * 4, (y + 1) * width * 4);
    }
    return { data: Buffer.concat([head, body]), canvasWidth, canvasHeight };
  }

  /**
   * @param {number} size
   * @returns {number} the smallest power of two that holds it
   */
  static canvas(size) {
    let canvas = 1;
    while (canvas < size) canvas *= 2;
    return canvas;
  }
}

module.exports = TgaPicture;
