import { useCallback, useEffect, useRef, useState } from 'react';
import type { Chess } from 'chess.js';
import { makeBoardImage, makeGameReplay } from './boardImage';
import { encryptAttachment } from './attachment';
import { gameEventType, gamesFromEvents, openInvitations, invitationLifetime, type GameAction, type GameEvent } from './game';

const parameters = new URLSearchParams(location.hash.split('?')[1] ?? location.search);
const roomParameter = parameters.get('roomId') ?? parameters.get('matrix_room_id');
export const roomId = roomParameter?.startsWith('!') ? roomParameter : null;
const expectedUser = parameters.get('userId') ?? parameters.get('matrix_user_id');
const trustedHomeserver = 'https://zverevo.bazagon.link';
const homeserver = parameters.get('matrix_base_url')?.replace(/\/$/, '') || trustedHomeserver;
export const embedded = window.parent !== window;

type MatrixEvent = {
  event_id: string; sender: string; origin_server_ts: number;
  type: string; room_id?: string; content: Record<string, unknown>;
};

type Session = {
  userId: string;
  roomId: string;
  encrypted: boolean;
  send(type: string, content: Record<string, unknown>, txnId?: string): Promise<{ event_id: string }>;
  history(options: { limit: number; from?: string }): Promise<{
    chunk: MatrixEvent[]; end?: string; undecrypted?: boolean; oldestTs?: number;
  }>;
  request(path: string, init?: RequestInit): Promise<Response>;
  upload(data: Blob): Promise<{ content_uri: string }>;
  verify(): Promise<void>;
  logout(): Promise<void>;
  close(): void;
};

type MatrixModule = {
  openMatrixSession(options: {
    roomId: string; userId?: string; baseUrl: string; types: string[];
    onEvent: (event: MatrixEvent) => void; onLogout: (reason?: Error) => void;
  }): Promise<Session>;
};

export function resultMessage(before: string, users: string[], after = '') {
  const escape = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const names = users.map(user => user.split(':')[0].replace(/^@/, ''));
  const links = users.map((user, index) => {
    const target = encodeURIComponent(user).replace(/^%40/, '@').replace(/%3A/i, ':');
    return `<a href="https://matrix.to/#/${target}">${escape(names[index])}</a>`;
  });
  return {
    msgtype: 'm.text',
    body: before + names.join(' и ') + after,
    format: 'org.matrix.custom.html',
    formatted_body: escape(before) + links.join(' и ') + escape(after),
    'm.mentions': { user_ids: users },
  };
}

// Decryption, history pagination and live sync can complete out of order.
function sequence({ content }: GameEvent) {
  switch (content.action) {
    case 'create': return -3;
    case 'join': case 'cancel': return -2;
    case 'move': return typeof content.ply === 'number' ? content.ply : -1;
    default: return Infinity;
  }
}

function mergeEvents(previous: GameEvent[], incoming: MatrixEvent[]) {
  const games = incoming.filter(event =>
    event.type === gameEventType && typeof event.event_id === 'string' && event.event_id &&
    (!event.room_id || event.room_id === roomId) && typeof event.sender === 'string' &&
    event.sender.startsWith('@') && Number.isFinite(event.origin_server_ts) &&
    event.content && typeof event.content === 'object' && event.content.action !== 'request_open',
  );
  if (!games.length) return previous;
  const events = new Map(previous.map(event => [event.id, event]));
  for (const event of games) {
    events.set(event.event_id, {
      id: event.event_id, sender: event.sender, timestamp: event.origin_server_ts, content: event.content,
    });
  }
  return [...events.values()].sort((a, b) => a.timestamp - b.timestamp ||
    sequence(a) - sequence(b) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

export function useRoomGames() {
  const [events, setEvents] = useState<GameEvent[]>([]);
  const [session, setSession] = useState<Session>();
  const current = useRef<Session | undefined>(undefined);
  const [attempt, setAttempt] = useState<number | null>(0);
  const [status, setStatus] = useState<'connecting' | 'ready' | 'disconnected'>('connecting');
  const [connectionError, setConnectionError] = useState('');
  const [discovery, setDiscovery] = useState<MatrixEvent>();
  const lastAnnouncement = useRef(0);
  const lastRequest = useRef<string | undefined>(undefined);

  function connect() {
    setConnectionError('');
    setStatus('connecting');
    setAttempt(value => (value ?? 0) + 1);
  }

  function disconnected(reason = '') {
    current.current = undefined;
    setSession(undefined);
    setEvents([]);
    setDiscovery(undefined);
    setConnectionError(reason);
    setStatus('disconnected');
    setAttempt(null);
  }

  useEffect(() => {
    if (!roomId || attempt === null) return;
    const room = roomId;
    let closed = false;
    let client: Session | undefined;
    async function start() {
      if (homeserver !== trustedHomeserver) throw new Error('В ссылке указан неподдерживаемый сервер Matrix.');
      if (expectedUser && !expectedUser.startsWith('@') && expectedUser !== '$matrix_user_id') {
        throw new Error('Некорректный ID пользователя Matrix.');
      }
      const source = new URL('./matrix/session.js', location.href).href;
      const { openMatrixSession }: MatrixModule = await import(/* @vite-ignore */ source);
      if (closed) return;
      const opened = await openMatrixSession({
        roomId: room, userId: expectedUser?.startsWith('@') ? expectedUser : undefined,
        baseUrl: homeserver, types: [gameEventType],
        onEvent: event => {
          if (closed) return;
          if (event.room_id === room && event.type === gameEventType && event.content?.action === 'request_open') {
            setDiscovery(event);
            return;
          }
          setEvents(previous => mergeEvents(previous, [event]));
        },
        onLogout: reason => {
          if (closed) return;
          closed = true;
          disconnected(reason?.message);
        },
      });
      if (closed) {
        opened.close();
        return;
      }
      client = opened;
      if (opened.roomId !== room || (expectedUser?.startsWith('@') && opened.userId !== expectedUser)) {
        throw new Error('Сеанс не соответствует комнате или аккаунту Matrix.');
      }
      current.current = opened;
      setSession(opened);
      // A pasted Element token has no matching local crypto keys; never import or revoke it.
      try {
        localStorage.removeItem('matrix-chess-session:' + opened.userId);
        localStorage.removeItem('matrix-chess-session:' + room);
      } catch { /* Embedded storage may be disabled. */ }

      const cursors = new Set<string>();
      let from: string | undefined;
      let allowDiscovery = opened.encrypted;
      do {
        const { chunk, end, undecrypted, oldestTs } = await opened.history({ limit: 100, from });
        if (closed) return;
        setEvents(previous => mergeEvents(previous, chunk));
        if (!from) setStatus('ready');
        // A newly created Matrix device cannot decrypt older room traffic. Ask
        // once, only when recent ciphertext was actually unavailable.
        if (allowDiscovery && undecrypted) {
          allowDiscovery = false;
          void opened.send(gameEventType, { action: 'request_open' }).catch(() => undefined);
        }
        if (oldestTs && Date.now() - oldestTs >= invitationLifetime) allowDiscovery = false;
        if (!end || cursors.has(end)) break;
        cursors.add(end);
        from = end;
      } while (!closed);
    }
    void start().catch(error => {
      if (!closed) {
        closed = true;
        disconnected(error instanceof Error ? error.message : 'Не удалось подключиться к Matrix.');
      }
    });
    return () => {
      closed = true;
      if (current.current === client) current.current = undefined;
      client?.close();
    };
  }, [attempt]);

  useEffect(() => {
    if (!session?.encrypted || status !== 'ready' || !discovery || discovery.sender === session.userId
      || lastRequest.current === discovery.event_id || !Number.isFinite(discovery.origin_server_ts)) return;
    const now = Date.now();
    if (Math.abs(now - discovery.origin_server_ts) > 30000) return;
    lastRequest.current = discovery.event_id;
    if (now - lastAnnouncement.current < 4000) return;
    const invitations = openInvitations(gamesFromEvents(events), now)
      .filter(game => game.host === session.userId).slice(0, 16)
      .map(({ id, color, createdAt }) => ({ id, color, createdAt }));
    if (!invitations.length) return;
    lastAnnouncement.current = now;
    void session.send(gameEventType, { action: 'open_invitations', invitations }).catch(() => undefined);
  }, [discovery, events, session, status]);

  const readProfile = useCallback(async (userId: string, signal: AbortSignal) => {
    if (!session) return null;
    const profile = await session.request('/_matrix/client/v3/profile/' + encodeURIComponent(userId), { signal });
    if (!profile.ok) return null;
    const { displayname, avatar_url } = await profile.json();
    const name = typeof displayname === 'string' ? displayname : undefined;
    const mxc = typeof avatar_url === 'string' && avatar_url.match(/^mxc:\/\/([^/]+)\/([^/?#]+)$/);
    if (!mxc) return { displayname: name };
    try {
      const path = `/_matrix/client/v1/media/thumbnail/${encodeURIComponent(mxc[1])}/${encodeURIComponent(mxc[2])}`;
      const response = await session.request(path + '?width=64&height=64&method=crop&allow_redirect=false', { signal });
      if (!response.ok || !response.headers.get('Content-Type')?.startsWith('image/')) return { displayname: name };
      return { displayname: name, avatar: await response.blob() };
    } catch {
      return { displayname: name };
    }
  }, [session]);

  function active() {
    if (!session || session !== current.current) throw new Error('Виджет не подключён');
    return session;
  }

  async function send(content: GameAction) {
    const client = active();
    const { event_id } = await client.send(gameEventType, content);
    if (client !== current.current || !event_id) throw new Error('Не удалось подтвердить действие.');
    // Keep an authoritative server timestamp if sync arrived before the request resolved.
    setEvents(previous => previous.some(event => event.id === event_id) ? previous : mergeEvents(previous, [{
      event_id, sender: client.userId, origin_server_ts: Math.max(Date.now(), previous.at(-1)?.timestamp ?? 0),
      type: gameEventType, content,
    }]));
  }

  async function publishBoard(gameId: string, board: Chess, color?: 'w' | 'b') {
    const image = await makeGameReplay(board, color).catch(() => makeBoardImage(board, color));
    const { blob, width, height, filename } = image;
    // Only rendering may fall back to PNG. An encryption or upload failure never sends clear media.
    const encrypted = await encryptAttachment(blob);
    const { content_uri } = await active().upload(encrypted.blob);
    const suffix = blob.type === 'image/gif' ? '-replay' : '-board';
    await active().send('m.room.message', {
      msgtype: 'm.image',
      body: filename,
      file: { ...encrypted.file, url: content_uri },
      info: { mimetype: blob.type, size: blob.size, w: width, h: height },
    }, 'chess-' + gameId + suffix);
  }

  async function publishResult(gameId: string, message: ReturnType<typeof resultMessage>, board: Chess, color?: 'w' | 'b') {
    await active().send('m.room.message', message, 'chess-' + gameId + '-result');
    try {
      await publishBoard(gameId, board, color);
    } catch {
      throw new Error('Результат отправлен. Снимок доски отправить не удалось.');
    }
  }

  async function disconnect() {
    const client = active();
    await client.logout();
    if (client === current.current) disconnected();
  }

  return {
    events, status, connectionError, send, publishResult, publishBoard, readProfile,
    connect, disconnect, verify: () => active().verify(), userId: session?.userId,
  };
}
