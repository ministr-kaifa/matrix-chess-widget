import { Chess } from 'chess.js';
import { boardColors } from './game';

const pieces = { k: '♚', q: '♛', r: '♜', b: '♝', n: '♞', p: '♟︎' };

function drawBoard(context: CanvasRenderingContext2D, cell: number, board: Chess, orientation: 'w' | 'b') {
  context.font = `${cell * .7}px "Segoe UI Symbol", "DejaVu Sans", serif`;
  context.textAlign = 'center';
  context.textBaseline = 'middle';
  context.lineJoin = 'round';
  context.lineWidth = cell * .0375;
  const check = board.isCheck();

  board.board().forEach((row, rank) => row.forEach((piece, file) => {
    const x = (orientation === 'w' ? file : 7 - file) * cell;
    const y = (orientation === 'w' ? rank : 7 - rank) * cell;
    context.fillStyle = check && piece?.type === 'k' && piece.color === board.turn()
      ? '#c93f38' : (rank + file) % 2 ? boardColors.dark : boardColors.light;
    context.fillRect(x, y, cell, cell);
    if (!piece) return;
    const glyph = pieces[piece.type];
    context.strokeStyle = piece.color === 'w' ? '#242424' : '#d8d8d8';
    context.fillStyle = piece.color === 'w' ? '#f5f5f5' : '#252525';
    context.strokeText(glyph, x + cell / 2, y + cell * .5375);
    context.fillText(glyph, x + cell / 2, y + cell * .5375);
  }));
}

function makeCanvas(size: number, readPixels = false) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const context = canvas.getContext('2d', { willReadFrequently: readPixels });
  if (!context) throw new Error('Canvas недоступен');
  return { canvas, context };
}

export async function makeBoardImage(board: Chess, orientation: 'w' | 'b' = 'w') {
  const { canvas, context } = makeCanvas(640);
  drawBoard(context, 80, board, orientation);
  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(png => png ? resolve(png) : reject(new Error('Не удалось создать PNG')), 'image/png');
  });
  return { blob, width: canvas.width, height: canvas.height, filename: 'image.png' };
}

export async function makeGameReplay(board: Chess, orientation: 'w' | 'b' = 'w') {
  const moves = board.history({ verbose: true });
  if (!moves.length) return makeBoardImage(board, orientation);
  const library = await import('gifenc');
  const { GIFEncoder, quantize, applyPalette } = typeof library.GIFEncoder === 'function' ? library : library.default;
  const size = 320;
  const { context } = makeCanvas(size, true);
  const encoder = GIFEncoder();
  const position = new Chess(moves[0].before);
  await document.fonts?.ready;

  for (let frame = 0; frame <= moves.length; frame++) {
    if (frame > 0) position.move(moves[frame - 1].san);
    drawBoard(context, size / 8, position, orientation);
    const { data } = context.getImageData(0, 0, size, size);
    const palette = quantize(data, 32);
    const delay = frame === moves.length ? 2000 : 500;
    encoder.writeFrame(applyPalette(data, palette), size, size, { palette, delay });
    if (encoder.bytesView().byteLength > 8 * 1024 * 1024) return makeBoardImage(board, orientation);
    if (frame % 8 === 7) await new Promise(resolve => setTimeout(resolve, 0));
  }
  encoder.finish();
  const blob = new Blob([encoder.bytes()], { type: 'image/gif' });
  return { blob, width: size, height: size, filename: 'party.gif' };
}
