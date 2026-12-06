import { Injectable } from '@nestjs/common';

export interface SampleRecord {
  id: string;
  title: string;
  status: string;
}

@Injectable()
export class SampleService {
  private records: SampleRecord[] = [
    { id: 'sample-1', title: '示例数据 1', status: 'active' },
    { id: 'sample-2', title: '示例数据 2', status: 'active' },
  ];

  public getRecords(): SampleRecord[] {
    return [...this.records];
  }
}
