// Pure drawing scope selector types (zero upward dependencies).
export interface DrawingBodySelector {
  key: string;
  feature: string;
  kind: 'extrude' | 'revolve';
}

export type DrawingScope =
  | { kind: 'part'; part?: string; body?: DrawingBodySelector }
  | { kind: 'assembly' };
