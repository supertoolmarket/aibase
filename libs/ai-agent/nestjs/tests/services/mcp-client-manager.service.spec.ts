import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { McpClientManagerService, type McpTransportLike } from '../../src/services/mcp-client-manager.service';

describe('Spike V-05: McpClientManagerService 长连接断线重连与心跳守护测试套件 (TC-SRV-06, TC-V05-01 ~ TC-V05-04)', () => {
  let service: McpClientManagerService;

  beforeEach(() => {
    vi.useFakeTimers();
    service = new McpClientManagerService();
    service.isTestEnv = true;
  });

  afterEach(() => {
    service.cleanup();
    vi.useRealTimers();
  });

  it('TC-SRV-06 & TC-V05-01: MCP 客户端传输层断线即时感知断言', () => {
    const mockTransport: McpTransportLike = {
      connect: vi.fn().mockResolvedValue(undefined),
      close: vi.fn().mockResolvedValue(undefined),
    };

    service.bindTransport(mockTransport);
    expect(service.status).toBe('CONNECTED');

    // 模拟底层 Socket 意外断开 (触发 onclose)
    const startTime = 1700000000000;
    vi.spyOn(Date, 'now').mockReturnValue(startTime);

    mockTransport.onclose!();

    // 必须即时从 CONNECTED 迁移至 RECONNECTING
    expect(service.status).toBe('RECONNECTING');
    expect(service.disconnectTimestamp).toBe(startTime);
  });

  it('TC-V05-02: 三阶梯指数退避重连间隔精准性断言', async () => {
    const connectMock = vi.fn().mockRejectedValue(new Error('Connection refused'));
    const mockTransport: McpTransportLike = {
      connect: connectMock,
      close: vi.fn().mockResolvedValue(undefined),
    };

    service.bindTransport(mockTransport);
    // 触发断线
    mockTransport.onclose!();
    expect(service.status).toBe('RECONNECTING');

    // 第 1 次重试：等待 200ms
    await vi.advanceTimersByTimeAsync(190);
    expect(connectMock).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(10);
    expect(connectMock).toHaveBeenCalledTimes(1);

    // 第 2 次重试：等待 1000ms (在 200ms 基础上，在 1200ms 时触发)
    await vi.advanceTimersByTimeAsync(900);
    expect(connectMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(100);
    expect(connectMock).toHaveBeenCalledTimes(2);

    // 第 3 次重试：等待 2000ms (在 1200ms 基础上，在 3200ms 时触发)
    await vi.advanceTimersByTimeAsync(1900);
    expect(connectMock).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(100);
    expect(connectMock).toHaveBeenCalledTimes(3);

  });

  it('TC-V05-03: 连续失败转入离线态与后台保活探针断言', async () => {
    const connectMock = vi.fn().mockRejectedValue(new Error('Service down'));
    const mockTransport: McpTransportLike = {
      connect: connectMock,
      close: vi.fn().mockResolvedValue(undefined),
    };

    service.bindTransport(mockTransport);
    mockTransport.onclose!();

    // 经历 200ms + 1000ms + 2000ms = 3200ms 后 3 次重试均失败
    await vi.advanceTimersByTimeAsync(3500);

    // 状态安全迁移至 OFFLINE
    expect(service.status).toBe('OFFLINE');

    // 验证测试环境下后台探针周期为 2 秒
    expect(service.probeInterval).toBe(2000);

    // 验证生产环境为 10 秒
    service.isTestEnv = false;
    expect(service.probeInterval).toBe(10000);
  });

  it('TC-V05-04: 后台探测自愈与手动一键恢复断言', async () => {
    let shouldSucceed = false;
    const connectMock = vi.fn().mockImplementation(async () => {
      if (!shouldSucceed) throw new Error('Still down');
      return undefined;
    });

    const mockTransport: McpTransportLike = {
      connect: connectMock,
      close: vi.fn().mockResolvedValue(undefined),
    };

    service.bindTransport(mockTransport);
    mockTransport.onclose!();
    // 耗尽快速重试，进入 OFFLINE
    await vi.advanceTimersByTimeAsync(3500);
    expect(service.status).toBe('OFFLINE');

    // 场景 A: 外部服务恢复，后台保活探针自愈
    shouldSucceed = true;
    await vi.advanceTimersByTimeAsync(2000); // 1 个探针周期 (2s)
    expect(service.status).toBe('CONNECTED');

    // 场景 B: 再次断线并通过手动重试即刻恢复
    shouldSucceed = false;
    mockTransport.onclose!();
    await vi.advanceTimersByTimeAsync(3500);
    expect(service.status).toBe('OFFLINE');

    shouldSucceed = true;
    const manualSuccess = await service.manualReconnect();
    expect(manualSuccess).toBe(true);
    expect(service.status).toBe('CONNECTED');
  });

  it('退避重连成功与重复断开拦截断言', async () => {
    let connectCalled = false;
    const mockTransport: McpTransportLike = {
      connect: vi.fn().mockImplementation(async () => {
        connectCalled = true;
      }),
      close: vi.fn().mockResolvedValue(undefined),
    };

    service.bindTransport(mockTransport);
    mockTransport.onclose!();
    expect(service.status).toBe('RECONNECTING');

    // 重复触发断开事件被防抖拦截
    mockTransport.onclose!();
    expect(service.status).toBe('RECONNECTING');

    // 等待 200ms 第 1 次重试成功
    await vi.advanceTimersByTimeAsync(200);
    expect(connectCalled).toBe(true);
    expect(service.status).toBe('CONNECTED');

    // probe failure branch
    service.status = 'OFFLINE';
    const failingTransport: McpTransportLike = {
      connect: vi.fn().mockRejectedValue(new Error('fail probe')),
      close: vi.fn().mockResolvedValue(undefined),
    };
    service.bindTransport(failingTransport);
    service.status = 'OFFLINE';
    (service as any).startBackgroundProbe();
    await vi.advanceTimersByTimeAsync(2000);
    expect(service.status).toBe('OFFLINE');
  });

});
