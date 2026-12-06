import type { Broadcast } from './types';

/** What the city's channels air each hour (present day: TV exists from day one). */
export const TV_SCHEDULE: Readonly<Partial<Record<number, { show: string; kind: Broadcast['kind'] }>>> = {
  7: { show: 'Morning News', kind: 'news' },
  8: { show: 'Good Morning City', kind: 'talk' },
  12: { show: 'Noon Report', kind: 'news' },
  13: { show: 'Afternoon Matinee', kind: 'entertainment' },
  18: { show: 'Evening News', kind: 'news' },
  19: { show: 'The Business Hour', kind: 'talk' },
  20: { show: 'Talk of the City', kind: 'talk' },
  21: { show: 'Prime Time Drama', kind: 'entertainment' },
  22: { show: 'Late News', kind: 'news' },
};
