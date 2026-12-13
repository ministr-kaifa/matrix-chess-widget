import { useCallback, useEffect, useState } from 'react';
import type { Chess } from 'chess.js';
import { makeBoardImage, makeGameReplay } from './boardImage';
import { gameEventType, type GameAction, type GameEvent } from './game';

const parameters = new URLSearchParams(location.hash.split('?')[1] ?? location.search);
const roomParameter = parameters.get('roomId') ?? parameters.get('matrix_room_id');
export const roomId = roomParameter?.startsWith('!') ? roomParameter : null;
const expectedUser = parameters.get('userId') ?? parameters.get('matrix_user_id');
const trustedHomeserver = 'https://zverevo.bazagon.link';
const homeserver = parameters.get('matrix_base_url')?.replace(/\/$/, '') || trustedHomeserver;
const roomPath = `/rooms/${encodeURIComponent(roomId ?? '')}`;
export const embedded = window.parent !== window;

type MatrixEvent = { event_id: string; sender: string; origin_server_ts: number; type: string; content: Record<string, unknown> };
type Sync = {
  next_batch: string;
  rooms?: { join?: Record<string, { timeline?: { events: MatrixEvent[]; limited?: boolean } }> };
};
type Session = { token: string; userId: string };
type BoardImage = Awaited<ReturnType<typeof makeBoardImage>>;
const sessionKey = `matrix-chess-session:${expectedUser?.startsWith('@') ? expectedUser : roomId ?? ''}`;

function storedSession(): Session | null {
  if (!roomId) return null;
  try {
    const saved = localStorage.getItem(sessionKey);
    if (!saved) return null;
    const session = JSON.parse(saved) as Partial<Session>;
    if (typeof session.token !== 'string' || typeof session.userId !== 'string') return null;
    if (expectedUser?.startsWith('@') && expectedUser !== session.userId) return null;
    return { token: session.token, userId: session.userId };
  } catch {
    return null;
  }
}

function storeSession(session: Session | null) {
  try {
    if (session) localStorage.setItem(sessionKey, JSON.stringify(session));
    else localStorage.removeItem(sessionKey);
  } catch {
    // Some clients disallow storage in embedded widgets.
  }
}

class MatrixHttpError extends Error {
  readonly status: number;

  constructor(status: number) {
    super(`Synapse вернул HTTP ${status}`);
    this.status = status;
  }
}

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

async function matrixResponse(token: string, path: string, options: RequestInit = {}) {
  if (homeserver !== trustedHomeserver) throw new Error('В ссылке указан неподдерживаемый сервер Matrix.');
  const headers = new Headers(options.headers);
  headers.set('Authorization', `Bearer ${token}`);
  const response = await fetch(homeserver + path, {
    ...options,
    headers,
    redirect: 'error',
    cache: 'no-store',
  });
  if (!response.ok) throw new MatrixHttpError(response.status);
  return response;
}

async function matrixFetch<T>(token: string, path: string, options: RequestInit = {}): Promise<T> {
  return (await matrixResponse(token, path, options)).json() as Promise<T>;
}

function request<T>(token: string, path: string, signal?: AbortSignal, body?: Record<string, unknown>) {
  return matrixFetch<T>(token, '/_matrix/client/v3' + path, {
    signal,
    method: body ? 'PUT' : 'GET',
    headers: body && { 'Content-Type': 'application/json' },
    body: body && JSON.stringify(body),
  });
}

function unique(events: GameEvent[], incoming: MatrixEvent[]) {
  if (!incoming.length) return events;
  const result = new Map(events.map(event => [event.id, event]));
  for (const event of incoming) {
    if (event.type === gameEventType && event.event_id) {
      result.set(event.event_id, {
        id: event.event_id, sender: event.sender, timestamp: event.origin_server_ts, content: event.content,
      });
    }
  }
  return [...result.values()];
}

export function useRoomGames() {
  const [events, setEvents] = useState<GameEvent[]>([]);
  const [session, setSession] = useState(storedSession);
  const [status, setStatus] = useState<'connecting' | 'ready' | 'unavailable'>('connecting');

  async function connect(token: string) {
    const cleanToken = token.trim();
    const { user_id } = await request<{ user_id: string }>(cleanToken, '/account/whoami', AbortSignal.timeout(15000));
    if (expectedUser?.startsWith('@') && expectedUser !== user_id) {
      throw new Error('Вставьте токен от аккаунта, под которым открыта комната.');
    }
    setEvents([]);
    setStatus('connecting');
    const authenticated = { token: cleanToken, userId: user_id };
    storeSession(authenticated);
    setSession(authenticated);
  }

  function disconnect() {
    storeSession(null);
    setSession(null);
    setStatus('connecting');
    setEvents([]);
  }

  useEffect(() => {
    if (!roomId || !session) return;
    const room = roomId;
    const { token } = session;
    const controller = new AbortController();
    const { signal } = controller;
    const timeline = { types: [gameEventType], limit: 100 };
    const empty = { types: [] };
    const filter = JSON.stringify({
      presence: empty,
      account_data: empty,
      room: { rooms: [room], timeline, state: empty, ephemeral: empty, account_data: empty },
    });
    const historyQuery = new URLSearchParams({
      dir: 'b', limit: '100', filter: JSON.stringify({ types: [gameEventType] }),
    });

    async function readHistory(known: Set<string>) {
      const history: MatrixEvent[] = [];
      const seenTokens = new Set<string>();
      const query = new URLSearchParams(historyQuery);
      while (!signal.aborted) {
        const { chunk, end } = await request<{ chunk: MatrixEvent[]; end?: string }>(
          token, `${roomPath}/messages?${query}`, signal,
        );
        history.push(...chunk);
        if (!end || seenTokens.has(end) || chunk.some(event => known.has(event.event_id))) break;
        seenTokens.add(end);
        query.set('from', end);
      }
      return history.reverse();
    }

    async function sync() {
      let since = '';
      const known = new Set<string>();
      while (!signal.aborted) {
        try {
          const query = new URLSearchParams({ timeout: since ? '25000' : '0', filter, set_presence: 'offline' });
          if (since) query.set('since', since);
          const update = await request<Sync>(token, `/sync?${query}`, signal);
          const recent = update.rooms?.join?.[room]?.timeline;
          if (!since || recent?.limited) {
            const history = await readHistory(known);
            if (signal.aborted) return;
            history.forEach(event => known.add(event.event_id));
            setEvents(previous => unique(previous, history));
          }
          if (signal.aborted) return;
          const events = recent?.events ?? [];
          events.forEach(event => known.add(event.event_id));
          setEvents(previous => unique(previous, events));
          since = update.next_batch;
          setStatus('ready');
        } catch (error) {
          if (signal.aborted) return;
          if (error instanceof MatrixHttpError && error.status === 401) {
            disconnect();
            return;
          }
          setStatus('unavailable');
          await new Promise(resolve => setTimeout(resolve, 3000));
        }
      }
    }
    void sync();
    return () => controller.abort();
  }, [session]);

  const readProfile = useCallback(async (userId: string, signal: AbortSignal) => {
    if (!session) return null;
    const { displayname, avatar_url } = await request<{ displayname?: string; avatar_url?: string }>(
      session.token, `/profile/${encodeURIComponent(userId)}`, signal,
    );
    const mxc = avatar_url?.match(/^mxc:\/\/([^/]+)\/([^/?#]+)$/);
    if (!mxc) return { displayname };
    try {
      const path = `/_matrix/client/v1/media/thumbnail/${encodeURIComponent(mxc[1])}/${encodeURIComponent(mxc[2])}`;
      const response = await matrixResponse(session.token, path + '?width=64&height=64&method=crop&allow_redirect=false', { signal });
      if (!response.headers.get('Content-Type')?.startsWith('image/')) return { displayname };
      return { displayname, avatar: await response.blob() };
    } catch {
      return { displayname };
    }
  }, [session]);

  async function send(content: GameAction) {
    if (!session || !roomId) throw new Error('Виджет не подключён');
    const path = `${roomPath}/send/${gameEventType}/${crypto.randomUUID()}`;
    const { event_id } = await request<{ event_id: string }>(session.token, path, AbortSignal.timeout(15000), content);
    setEvents(previous => unique(previous, [{
      event_id, sender: session.userId, origin_server_ts: Date.now(), type: gameEventType, content,
    }]));
  }

  async function publishBoard(gameId: string, board: Chess, color?: 'w' | 'b') {
    if (!session || !roomId) throw new Error('Виджет не подключён');
    const { token } = session;
    const prefix = `${roomPath}/send/m.room.message/chess-${encodeURIComponent(gameId)}`;
    function upload(image: BoardImage) {
      return matrixFetch<{ content_uri: string }>(
        token, '/_matrix/media/v3/upload?' + new URLSearchParams({ filename: image.filename }), {
          method: 'POST',
          headers: { 'Content-Type': image.blob.type },
          body: image.blob,
          signal: AbortSignal.timeout(30000),
        },
      );
    }
    let image: BoardImage;
    let uploaded: { content_uri: string };
    try {
      image = await makeGameReplay(board, color);
      uploaded = await upload(image);
    } catch {
      image = await makeBoardImage(board, color);
      uploaded = await upload(image);
    }
    const { blob, width, height, filename } = image;
    const suffix = blob.type === 'image/gif' ? '-replay' : '-board';
    await request(token, prefix + suffix, AbortSignal.timeout(15000), {
      msgtype: 'm.image',
      body: filename,
      url: uploaded.content_uri,
      info: { mimetype: blob.type, size: blob.size, w: width, h: height },
    });
  }

  async function publishResult(gameId: string, message: ReturnType<typeof resultMessage>, board: Chess, color?: 'w' | 'b') {
    if (!session || !roomId) throw new Error('Виджет не подключён');
    const path = `${roomPath}/send/m.room.message/chess-${encodeURIComponent(gameId)}-result`;
    await request(session.token, path, AbortSignal.timeout(15000), message);
    try {
      await publishBoard(gameId, board, color);
    } catch {
      throw new Error('Результат отправлен. Снимок доски отправить не удалось.');
    }
  }

  return { events, status, send, publishResult, publishBoard, readProfile, connect, disconnect, userId: session?.userId };
}
