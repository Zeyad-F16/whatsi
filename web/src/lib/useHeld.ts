import { useState } from 'react';

/** بيرجع آخر قيمة كاملة لحد ما الجديدة تجهز. */
export function useHeld<T extends object>(value: T, ready: boolean) {
  const [held, setHeld] = useState(value);
  const changed = (Object.keys(value) as (keyof T)[]).some((key) => value[key] !== held[key]);
  if (ready && changed) setHeld(value);
  return ready ? value : held;
}
