/**
 * 前端局部属性变更差异结构
 */
export interface PropsDiff {
  path: string;
  previousValue?: any;
  nextValue?: any;
  action: 'set' | 'delete';
}

