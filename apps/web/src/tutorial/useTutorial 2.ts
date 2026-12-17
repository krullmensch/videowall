import { useCallback, useEffect, useRef, useState } from 'react';
import { hasSeenTutorial, markTutorialSeen } from './storage';

export function useTutorial(ready: boolean) {
  const [active, setActive] = useState(false);
  const [stepIndex, setStepIndex] = useState(0);
  const autoStarted = useRef(false);

  useEffect(() => {
    if (!ready || autoStarted.current) return;
    autoStarted.current = true;
    if (!hasSeenTutorial()) setActive(true);
  }, [ready]);

  const start = useCallback(() => {
    setStepIndex(0);
    setActive(true);
  }, []);

  const end = useCallback((outcome: 'done' | 'skipped') => {
    markTutorialSeen(outcome);
    setActive(false);
    setStepIndex(0);
  }, []);

  const finish = useCallback(() => end('done'), [end]);
  const skip = useCallback(() => end('skipped'), [end]);

  return { active, stepIndex, start, setStepIndex, finish, skip };
}
