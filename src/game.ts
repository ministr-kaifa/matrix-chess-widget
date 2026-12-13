import { Chess } from 'chess.js';

export const gameEventType = 'ru.bzgn.chess.v2';
export const boardColors = { light: '#9b9b9b', dark: '#565656' };
const invitationLifetime = 24 * 60 * 60 * 1000;

export type Move = { from: string; to: string; promotion: string };
export type GameAction = { gameId: string } & (
  | { action: 'create'; color: 'w' | 'b' }
  | { action: 'join' | 'resign' | 'cancel' }
  | { action: 'move'; move: Move; ply: number }
);
export type GameEvent = { id: string; sender: string; timestamp: number; content: Record<string, unknown> };
export type Game = {
  id: string;
  host: string;
  color: 'w' | 'b';
  createdAt: number;
  guest?: string;
  resigned?: string;
  cancelled?: boolean;
  board: Chess;
};

export function play(board: Chess, move: Move) {
  try {
    board.move(move);
    return true;
  } catch {
    return false;
  }
}

export function gamesFromEvents(events: GameEvent[]) {
  const games = new Map<string, Game>();
  for (const { sender, timestamp, content } of events) {
    const { gameId, action, color, move, ply } = content;
    if (typeof gameId !== 'string') continue;
    const game = games.get(gameId);
    if (action === 'create' && !game && (color === 'w' || color === 'b')) {
      games.set(gameId, { id: gameId, host: sender, color, createdAt: timestamp, board: new Chess() });
    }
    if (!game || game.cancelled || game.resigned || game.board.isGameOver()) continue;
    if (!game.guest) {
      if (action === 'join' && sender !== game.host) game.guest = sender;
      if (action === 'cancel' && sender === game.host) game.cancelled = true;
      continue;
    }
    if (sender !== game.host && sender !== game.guest) continue;
    if (action === 'resign') game.resigned = sender;
    const expected = game.board.turn() === game.color ? game.host : game.guest;
    if (action === 'move' && sender === expected && ply === game.board.history().length && move && typeof move === 'object') {
      const { from, to, promotion } = move as Partial<Move>;
      if (typeof from === 'string' && typeof to === 'string' && typeof promotion === 'string') {
        play(game.board, { from, to, promotion });
      }
    }
  }
  return [...games.values()].reverse();
}

export function openInvitations(games: Game[], now = Date.now()) {
  return games.filter(game => !game.cancelled && !game.guest && now - game.createdAt < invitationLifetime);
}

export function headToHead(games: Game[]) {
  const pairs = new Map<string, { first: string; second: string; firstWins: number; secondWins: number }>();
  for (const game of games) {
    if (!game.guest || game.cancelled) continue;
    const loser = game.resigned ?? (game.board.isCheckmate()
      ? game.board.turn() === game.color ? game.host : game.guest
      : undefined);
    if (!loser) continue;
    const [first, second] = [game.host, game.guest].sort();
    const key = JSON.stringify([first, second]);
    const record = pairs.get(key) ?? { first, second, firstWins: 0, secondWins: 0 };
    if (loser === first) record.secondWins++;
    else record.firstWins++;
    pairs.set(key, record);
  }
  return [...pairs.values()].sort((a, b) => (b.firstWins + b.secondWins) - (a.firstWins + a.secondWins));
}
