/**
 * 部署模式 —— 单租户 / 多租户（动态配置，DB 为唯一真相源）。
 *
 * 存储在系统租户 settings.deploymentMode，
 * 由系统设置页「升级多租户」写入，即改即生效、无需重启。
 */
export type DeploymentMode = 'singleTenant' | 'multiTenant';

/** 进程内缓存（默认多租户，保持既有行为；启动后由 DB 覆盖） */
let cachedMode: DeploymentMode = 'multiTenant';

/** 同步读取当前部署模式（供 controller/guard/service 复用） */
export function getDeploymentMode(): DeploymentMode {
  return cachedMode;
}

/** 刷新内存缓存（启动载入 + 写库后调用，使即时生效） */
export function setDeploymentModeCache(mode: DeploymentMode): void {
  cachedMode = mode === 'singleTenant' ? 'singleTenant' : 'multiTenant';
}
