// Customer engine, loyalty points: the settings shape (edited on Setup → Rules, in Rules.tsx).

export type PointSettings = { on: boolean; spend: number; value: number; min: number; months: number; held: number;
  departments: { id: number; name: string; points_rate: 0 | 0.5 | 1 }[] };

