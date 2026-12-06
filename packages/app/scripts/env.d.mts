export declare function loadAppEnv(appRoot: string, shellEnv?: NodeJS.ProcessEnv): void;
export declare function resolveDevEnvConfig(env?: NodeJS.ProcessEnv): {
  serverPort: string;
  clientPort: string;
  serverHost: string;
  clientHost: string;
  dbName: string;
  refreshCookieName: string;
};
