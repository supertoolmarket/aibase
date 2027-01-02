/**
 * Frontend scoped property diff structure
 */
export interface PropsDiff {
  path: string;
  previousValue?: any;
  nextValue?: any;
  action: 'set' | 'delete';
}

