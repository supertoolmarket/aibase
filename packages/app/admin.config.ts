import type { AdminHostConfigFile } from '@stm/admin-vite-plugin';

const config: AdminHostConfigFile = {
  plugins: [
    // M3-01 合规审计日志插件
    '@stm/admin-plugin-audit',
    // M3-02 系统数据字典插件
    '@stm/admin-plugin-dict',
    // M3-03 组织架构与部门人员插件
    '@stm/admin-plugin-org',
    // M3-04 存储管理插件
    '@stm/admin-plugin-storage',
    // M3-04 开放应用与 API 密钥插件
    '@stm/admin-plugin-api-key',
    // M3-05 消息通知中心插件
    '@stm/admin-plugin-message',
    // M3-06 BPM 流程审批工作台插件
    '@stm/admin-plugin-bpmn',
    // AI 智能助手全栈插件 (可选联动 bpmn)
    '@stm/admin-plugin-ai-agent',
    // M4-07 系统诊断工具箱与平台任务中心插件
    '@stm/admin-plugin-system-tools',
  ],
};

export default config;
