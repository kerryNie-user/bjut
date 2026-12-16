import { useEffect, useRef, useState } from 'react';
import { learningCall } from '../learning-api';
import { LEARNING_REFRESH_EVENT, isLearningJobActive, type LearningStatus } from '../learning-status';

export function useLearningStatus() {
  const [status, setStatus] = useState<LearningStatus | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [pollError, setPollError] = useState('');
  const requestVersion = useRef(0);
  const mutating = useRef(false);

  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout>;
    let fetching = false;
    const update = async () => {
      if (fetching || mutating.current) return;
      fetching = true;
      clearTimeout(timer);
      const version = ++requestVersion.current;
      try {
        const next = await learningCall('');
        if (alive && version === requestVersion.current) { setStatus(next); setPollError(''); }
      } catch (e) {
        if (alive && version === requestVersion.current) setPollError(e instanceof Error ? e.message : '状态获取失败');
      } finally {
        fetching = false;
        if (alive) timer = setTimeout(update, 1500);
      }
    };
    const onRefresh = () => { ++requestVersion.current; void update(); };
    window.addEventListener(LEARNING_REFRESH_EVENT, onRefresh);
    void update();
    return () => { alive = false; ++requestVersion.current; clearTimeout(timer); window.removeEventListener(LEARNING_REFRESH_EVENT, onRefresh); };
  }, []);

  const disabled = pending || !!status?.busy || isLearningJobActive(status?.job) || !status?.loggedIn;
  async function submit(path: string, values: object) {
    if (!status || disabled || mutating.current) return false;
    mutating.current = true;
    ++requestVersion.current;
    setPending(true);
    setError('');
    try {
      await learningCall(path, { ...values, libraryId: status.libraryId });
      const version = ++requestVersion.current;
      const next = await learningCall('');
      if (version === requestVersion.current) { setStatus(next); setPollError(''); }
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : '操作失败，请重试');
      return false;
    } finally {
      mutating.current = false;
      setPending(false);
      window.dispatchEvent(new Event(LEARNING_REFRESH_EVENT));
    }
  }

  return { status, disabled, submit, error, pollError, clearError: () => setError('') };
}
