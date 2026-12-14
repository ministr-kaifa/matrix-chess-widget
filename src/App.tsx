import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { Chess, type Square } from 'chess.js';
import { Chessboard } from 'react-chessboard';
import { boardColors, gamesFromEvents, headToHead, openInvitations, play, type GameAction, type Move } from './game';
import { embedded, resultMessage, roomId, useRoomGames } from './matrix';
import { useChessSound } from './sound';

const promotions = [['q', 'Ферзь'], ['r', 'Ладья'], ['b', 'Слон'], ['n', 'Конь']];

function player(user: string) {
  return user.split(':')[0].replace(/^@/, '');
}

function PlayerBadge({ user, color, active, readProfile }: {
  user?: string;
  color?: 'w' | 'b';
  active?: boolean;
  readProfile: ReturnType<typeof useRoomGames>['readProfile'];
}) {
  const [profile, setProfile] = useState<{ user: string; name?: string; avatar?: string }>();
  const current = profile?.user === user ? profile : undefined;
  const name = current?.name || (user ? player(user) : 'Ожидание игрока');

  useEffect(() => {
    if (!user) return;
    const controller = new AbortController();
    let avatar: string | undefined;
    void readProfile(user, controller.signal).then(result => {
      if (!result || controller.signal.aborted) return;
      avatar = result.avatar && URL.createObjectURL(result.avatar);
      setProfile({ user, name: result.displayname, avatar });
    }).catch(() => undefined);
    return () => {
      controller.abort();
      if (avatar) URL.revokeObjectURL(avatar);
    };
  }, [readProfile, user]);

  return (
    <div className={`player-badge${active ? ' player-active' : ''}`} aria-label={color ? `${color === 'w' ? 'Белые' : 'Чёрные'}: ${name}` : undefined}>
      {current?.avatar ? <img src={current.avatar} alt="" /> : <span aria-hidden="true">{user ? (name[0]?.toUpperCase() ?? '·') : '·'}</span>}
      <strong title={name}>{name}</strong>
      {color && <span className="player-piece" aria-hidden="true">{color === 'w' ? '♔' : '♚'}</span>}
    </div>
  );
}

export default function App() {
  const matrix = useRoomGames();
  const sound = useChessSound();
  const connected = Boolean(roomId);
  const { userId } = matrix;
  const [local, setLocal] = useState(new Chess());
  const [gameId, setGameId] = useState<string>();
  const [selected, setSelected] = useState<string>();
  const [promotion, setPromotion] = useState('q');
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const [sentBoards, setSentBoards] = useState<string[]>([]);
  const [now, setNow] = useState(Date.now);
  const sending = useRef(false);
  const activeGame = useRef<string>(undefined);
  const previousPosition = useRef<{ id: string | undefined; moves: number; finished: boolean }>(undefined);
  const games = useMemo(() => gamesFromEvents(matrix.events).filter(game => !game.cancelled), [matrix.events]);
  const invitations = openInvitations(games, now);
  const active = games.filter(item => item.guest && !item.resigned && !item.board.isGameOver()
    && (item.host === userId || item.guest === userId));
  const standings = useMemo(() => headToHead(games), [games]);
  const game = games.find(item => item.id === gameId);
  const board = useMemo(() => connected ? game?.board ?? new Chess() : local, [connected, game?.board, local]);
  const color = game?.host === userId ? game?.color : game?.color === 'w' ? 'b' : 'w';
  const canPlay = !board.isGameOver() && (!connected || Boolean(matrix.status === 'ready' && game?.guest && !game.resigned && board.turn() === color && (userId === game.host || userId === game.guest)));
  const squareStyles: Record<string, CSSProperties> = {};
  if (selected && canPlay) {
    squareStyles[selected] = { backgroundImage: 'linear-gradient(#e9e9e959, #e9e9e959)' };
    for (const move of board.moves({ square: selected as Square, verbose: true })) {
      squareStyles[move.to] = {
        backgroundImage: move.captured
          ? 'radial-gradient(circle at 18% 82%, #f5f5f5bd 0 8%, transparent 9%)'
          : 'radial-gradient(circle, #f5f5f5a6 0 17%, transparent 18%)',
      };
    }
  }
  if (board.isCheck()) {
    const king = board.board().flat().find(piece => piece?.type === 'k' && piece.color === board.turn());
    if (king) squareStyles[king.square] = {
      backgroundImage: 'radial-gradient(circle, #ee6855 0%, #c93f38 55%, #c93f3870 80%)',
    };
  }
  const status = game?.resigned ? `${player(game.resigned)} сдался`
    : board.isCheckmate() ? `Мат. ${board.turn() === 'w' ? 'Чёрные' : 'Белые'} выиграли`
      : board.isDraw() ? 'Ничья'
        : connected && !game?.guest ? 'Партия ещё не началась'
          : `${board.turn() === 'w' ? 'Ход белых' : 'Ход чёрных'}${board.isCheck() ? ' · шах' : ''}`;

  const { publishResult } = matrix;

  const currentId = game?.id;
  const playing = Boolean(game?.guest && !game.resigned && !board.isGameOver());
  const isMated = Boolean(game?.guest && userId && (game.host === userId || game.guest === userId)
    && board.turn() === color && board.isCheckmate());
  const opponent = game?.host === userId ? game?.guest : game?.host;
  const moves = board.history();
  const finished = Boolean(game?.resigned || board.isGameOver());
  useEffect(() => {
    const id = connected ? currentId : 'local';
    const previous = previousPosition.current;
    previousPosition.current = { id, moves: moves.length, finished };
    if (!id || previous?.id !== id) return;
    if (finished && !previous.finished) sound.play('finish');
    else if (moves.length > previous.moves) {
      sound.play(board.isCheck() ? 'check' : moves.at(-1)?.includes('x') ? 'capture' : 'move');
    }
  }, [board, connected, currentId, finished, moves, sound]);

  useEffect(() => {
    if (!roomId) return;
    const timer = window.setInterval(() => setNow(Date.now()), 30000);
    return () => window.clearInterval(timer);
  }, []);
  useEffect(() => {
    if (currentId && activeGame.current === currentId && isMated && opponent) {
      void publishResult(currentId, resultMessage('Я затерпел в шахматах от ', [opponent]), board, color)
        .then(() => setSentBoards(previous => [...previous, currentId]))
        .catch(error => setProblem(error instanceof Error ? error.message : 'Не удалось отправить результат партии.'));
    }
    activeGame.current = playing ? currentId : undefined;
  }, [board, color, currentId, isMated, opponent, playing, publishResult]);

  async function send(action: GameAction, result?: ReturnType<typeof resultMessage>, finalBoard = board) {
    if (sending.current) return false;
    sending.current = true;
    setBusy(true);
    setProblem('');
    try {
      await matrix.send(action);
    } catch {
      setProblem('Matrix не подтвердил действие. Попробуйте ещё раз.');
      sending.current = false;
      setBusy(false);
      return false;
    }
    if (result) {
      try {
        await matrix.publishResult(action.gameId, result, finalBoard, color);
        setSentBoards(previous => [...previous, action.gameId]);
      } catch (error) {
        setProblem(error instanceof Error ? error.message : 'Не удалось отправить результат партии.');
      }
    }
    sending.current = false;
    setBusy(false);
    return true;
  }

  function movePiece(from: string, to: string | null) {
    if (!to || !canPlay || sending.current) return false;
    const move: Move = { from, to, promotion };
    const copy = new Chess();
    copy.loadPgn(board.pgn());
    if (!play(copy, move)) return false;
    setSelected(undefined);
    if (connected && game) {
      const result = copy.isDraw() && game.guest
        ? resultMessage('Шахматная партия между ', [game.host, game.guest], ' закончилась вничью.')
        : undefined;
      void send({ action: 'move', gameId: game.id, move, ply: board.history().length }, result, copy);
      return false;
    }
    setLocal(copy);
    return true;
  }

  async function create() {
    const id = crypto.randomUUID();
    if (await send({ action: 'create', gameId: id, color: Math.random() < 0.5 ? 'w' : 'b' })) {
      setGameId(id);
    }
  }

  async function sessionAction(action: 'verify' | 'disconnect') {
    setProblem('');
    setBusy(true);
    try {
      await matrix[action]();
      if (action === 'disconnect') {
        setGameId(undefined);
        setSelected(undefined);
        setSentBoards([]);
      }
    } catch (error) {
      setProblem(error instanceof Error ? error.message : 'Не удалось изменить сеанс Matrix.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="shell">
      <header className="header">
        <div className="title"><span aria-hidden="true">♞</span><h1>Шахматы</h1></div>
        <div className="header-actions">
          {userId && <button type="button" className="verify-session" disabled={busy}
            title="Подтвердить сеанс по эмодзи" aria-label="Подтвердить сеанс по эмодзи"
            onClick={() => void sessionAction('verify')}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor"
              strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M12 2.5 20 6v5c0 5-3 8-8 10.5C7 19 4 16 4 11V6Z" />
              <path d="m8.5 11.5 2.5 2.6 4.7-5" />
            </svg>
          </button>}
          <button type="button" className="sound-toggle" aria-pressed={sound.enabled} onClick={sound.toggle}>Звук</button>
        </div>
      </header>
      <div className="layout">
        <section className="board-panel" aria-label="Шахматная доска">
          {game && <div className="players">
            <PlayerBadge user={game.color === 'w' ? game.host : game.guest} color="w" active={playing && board.turn() === 'w'} readProfile={matrix.readProfile} />
            <PlayerBadge user={game.color === 'b' ? game.host : game.guest} color="b" active={playing && board.turn() === 'b'} readProfile={matrix.readProfile} />
          </div>}
          <div className="board">
            <Chessboard options={{
              position: board.fen(),
              boardOrientation: color === 'b' ? 'black' : 'white',
              allowDragging: canPlay && !busy,
              animationDurationInMs: 0,
              darkSquareStyle: { backgroundColor: boardColors.dark },
              lightSquareStyle: { backgroundColor: boardColors.light },
              squareStyles,
              onPieceDrop: ({ sourceSquare, targetSquare }) => movePiece(sourceSquare, targetSquare),
              onSquareClick: ({ square }) => {
                if (!canPlay || busy) return;
                if (selected && selected !== square && movePiece(selected, square)) return;
                setSelected(board.get(square as Square)?.color === board.turn() ? square : undefined);
              },
            }} />
          </div>
          <div className="board-status" role="status">{status}</div>
        </section>
        <aside className="sidebar">
          {embedded && !connected && <p className="notice" role="alert">В ссылке виджета отсутствует ID комнаты.</p>}
          {connected ? (
            <section className="panel">
              <h2>Приглашения</h2>
              {matrix.status === 'disconnected' ? <>
                {matrix.connectionError && <p className="notice" role="alert">{matrix.connectionError}</p>}
                <button className="primary" disabled={busy} onClick={() => { setProblem(''); matrix.connect(); }}>Войти в Matrix</button>
              </> : matrix.status === 'ready' && userId ? <>
                <button className="primary" disabled={busy} onClick={() => void create()}>Создать партию</button>
                <div className="games">
                  {invitations.map(item => (
                    <button className="game" key={item.id} aria-pressed={gameId === item.id} disabled={busy} onClick={() => { setSelected(undefined); setGameId(item.id); }}>
                      <PlayerBadge user={item.host} color={item.color} readProfile={matrix.readProfile} />
                    </button>
                  ))}
                </div>
                {active.some(item => item.id !== gameId) && <div className="games">
                  <h2>Мои партии</h2>
                  {active.filter(item => item.id !== gameId).map(item => (
                    <button className="game" key={item.id} disabled={busy} onClick={() => { setSelected(undefined); setGameId(item.id); }}>
                      Продолжить с {player((item.host === userId ? item.guest : item.host) ?? '')}
                    </button>
                  ))}
                </div>}
                {game && invitations.includes(game) && (game.host === userId
                  ? <button disabled={busy} onClick={() => void send({ gameId: game.id, action: 'cancel' })}>Отменить приглашение</button>
                  : <button disabled={busy} onClick={() => void send({ gameId: game.id, action: 'join' })}>Присоединиться</button>)}
                {game?.guest && opponent && !game.resigned && !board.isGameOver() && (game.host === userId || game.guest === userId) &&
                  <button disabled={busy} onClick={() => {
                    setSelected(undefined);
                    void send(
                      { gameId: game.id, action: 'resign' },
                      resultMessage('Я затерпел в шахматах от ', [opponent]),
                    );
                  }}>Сдаться</button>}
                {game?.guest && (game.resigned === userId || isMated || (board.isDraw() && color !== board.turn() && (game.host === userId || game.guest === userId))) && !sentBoards.includes(game.id) &&
                  <button disabled={busy} onClick={async () => {
                    setBusy(true);
                    setProblem('');
                    try {
                      await matrix.publishBoard(game.id, board, color);
                      setSentBoards(previous => [...previous, game.id]);
                    } catch (error) {
                      setProblem(error instanceof Error ? error.message : 'Не удалось отправить снимок.');
                    } finally {
                      setBusy(false);
                    }
                  }}>Отправить запись</button>}
              </> : <p className="notice" role="status">Подключение к Matrix…</p>}
              {userId && <button disabled={busy} onClick={() => void sessionAction('disconnect')}>Выйти из виджетов</button>}
              {problem && <p className="notice" role="alert">{problem}</p>}
            </section>
          ) : <section className="panel"><h2>Локальная партия</h2><button className="primary" onClick={() => { setSelected(undefined); setLocal(new Chess()); }}>Новая партия</button></section>}
          <section className="panel">
            {moves.length > 0 && <><h2>Ходы</h2><ol className="moves">{moves.filter((_, index) => index % 2 === 0).map((white, index) => <li key={index}><span>{white}</span><span>{moves[index * 2 + 1] ?? '—'}</span></li>)}</ol></>}
            <label className="promotion">Превращение пешки
              <select value={promotion} onChange={event => setPromotion(event.target.value)}>{promotions.map(([value, name]) => <option key={value} value={value}>{name}</option>)}</select>
            </label>
          </section>
          {connected && userId && standings.length > 0 && <section className="panel stats-panel">
            <h2 id="stats-heading">Победы в комнате</h2>
            <table className="stats" aria-labelledby="stats-heading">
              <thead><tr><th scope="col">Игрок</th><th scope="col">Победы</th><th scope="col">Игрок</th></tr></thead>
              <tbody>{standings.map(pair => <tr key={JSON.stringify([pair.first, pair.second])}>
                <td><PlayerBadge user={pair.first} readProfile={matrix.readProfile} /></td>
                <td className="score">{pair.firstWins} : {pair.secondWins}</td>
                <td><PlayerBadge user={pair.second} readProfile={matrix.readProfile} /></td>
              </tr>)}</tbody>
            </table>
          </section>}
        </aside>
      </div>
    </main>
  );
}
