// Pure tabular content types shared across drawing/ and frames/.
export interface TableColumn {
  key: string;
  label: string;
  unit?: string;
  align?: 'start' | 'middle' | 'end';
  digits?: number;
}

export type TableCell = string | number | null;

export interface TableContent {
  title?: string;
  columns: TableColumn[];
  rows: TableCell[][];
  notes?: string[];
}
