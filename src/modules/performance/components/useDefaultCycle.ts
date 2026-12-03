import { useEffect, useState } from 'react';
import { useCycles } from '../api';

/** Cycle selector state defaulting to the open annual cycle. */
export function useDefaultCycle() {
  const cycles = useCycles();
  const [cycleId, setCycleId] = useState('');
  useEffect(() => {
    if (!cycleId && cycles.data?.length) {
      setCycleId((cycles.data.find((c) => c.status === 'open' && c.type === 'annual') ?? cycles.data[0]!).id);
    }
  }, [cycles.data, cycleId]);
  const cycle = cycles.data?.find((c) => c.id === cycleId);
  return { cycles, cycleId, setCycleId, cycle };
}
