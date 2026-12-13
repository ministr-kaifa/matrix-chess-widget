import { useEffect, useRef, useState } from 'react';
import capture from './sounds/Capture.mp3';
import check from './sounds/Confirmation.mp3';
import finish from './sounds/GenericNotify.mp3';
import move from './sounds/Move.mp3';

const sources = { move, capture, check, finish };
const preference = 'matrix-chess-sound';

export function useChessSound() {
  const clips = useRef<Partial<Record<keyof typeof sources, HTMLAudioElement>>>({});
  const [enabled, setEnabled] = useState(() => {
    try { return localStorage.getItem(preference) !== 'off'; } catch { return true; }
  });

  function toggle() {
    const next = !enabled;
    setEnabled(next);
    if (!next) Object.values(clips.current).forEach(audio => audio.pause());
    try { localStorage.setItem(preference, next ? 'on' : 'off'); } catch { /* Embedded storage can be blocked. */ }
  }

  useEffect(() => {
    const players = clips.current;
    return () => Object.values(players).forEach(audio => audio.pause());
  }, []);

  function play(cue: keyof typeof sources) {
    if (!enabled) return;
    const audio = clips.current[cue] ??= new Audio(sources[cue]);
    audio.volume = .65;
    audio.currentTime = 0;
    void audio.play().catch(() => undefined);
  }

  return { enabled, toggle, play };
}
