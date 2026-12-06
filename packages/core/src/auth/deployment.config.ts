export type DeploymentMode = 'singleTenant' | 'multiTenant';

let cachedMode: DeploymentMode = 'multiTenant';

export function getDeploymentMode(): DeploymentMode {
  return cachedMode;
}

export function setDeploymentModeCache(mode: DeploymentMode): void {
  cachedMode = mode === 'singleTenant' ? 'singleTenant' : 'multiTenant';
}
