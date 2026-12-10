import {
  DynamicModule,
  Module,
  NestModule,
  MiddlewareConsumer,
  Provider,
} from '@nestjs/common';
import * as path from 'path';
import * as fs from 'fs';
import { ModuleGraphCollector, MODULE_GRAPH_OPTIONS } from './collector.service';
import {
  ModuleGraphDynamicGuard,
  createModuleGraphController,
} from './module-graph.controller';
import type { ModuleGraphOptions } from './types';

@Module({})
export class ModuleGraphModule implements NestModule {
  private static registeredOptions: ModuleGraphOptions = {};

  static forRoot(options: ModuleGraphOptions = {}): DynamicModule {
    const opts: ModuleGraphOptions = {
      enabled: true,
      enableUi: true,
      path: 'system-tools/module-graph',
      uiPath: '/__module-graph',
      ...options,
    };

    ModuleGraphModule.registeredOptions = opts;

    if (opts.enabled === false) {
      return {
        module: ModuleGraphModule,
        providers: [],
        exports: [],
      };
    }

    const controllerClass = createModuleGraphController(
      opts.path || 'system-tools/module-graph',
      opts.permissions,
    );

    const providers: Provider[] = [
      {
        provide: MODULE_GRAPH_OPTIONS,
        useValue: opts,
      },
      ModuleGraphDynamicGuard,
      ModuleGraphCollector,
    ];

    return {
      module: ModuleGraphModule,
      controllers: [controllerClass],
      providers,
      exports: [ModuleGraphCollector, MODULE_GRAPH_OPTIONS],
    };
  }

  configure(consumer: MiddlewareConsumer) {
    const opts = ModuleGraphModule.registeredOptions;
    if (opts.enabled === false || opts.enableUi === false) return;

    const uiPath = (opts.uiPath || '/__module-graph').replace(/\/+$/, '');

    // Locate public directory for prebuilt UI dashboard
    const possibleDirs = [
      path.resolve(__dirname, '../public'),
      path.resolve(__dirname, 'public'),
      path.resolve(process.cwd(), 'packages/nestjs/public'),
    ];
    let publicDir: string | null = null;
    for (const dir of possibleDirs) {
      if (fs.existsSync(dir)) {
        publicDir = dir;
        break;
      }
    }

    consumer
      .apply((req: any, res: any, next: any) => {
        const url: string = req.baseUrl || req.originalUrl || req.url || '';
        const relPath = url.startsWith(uiPath) ? url.slice(uiPath.length) : url;

        // Data API endpoint fallback for standalone UI: <uiPath>/data
        if (relPath === '/data' || relPath === '/api' || relPath === '/data/' || relPath === '/api/') {
          const collector: ModuleGraphCollector = req.app.get(ModuleGraphCollector);
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          return res.status(200).send(JSON.stringify(collector.build()));
        }

        // Static asset / SPA serving
        if (publicDir) {
          const cleanRel = relPath.replace(/^\/+/, '').split('?')[0];

          // Direct asset file (js, css, svg, etc.)
          if (cleanRel && cleanRel !== 'index.html') {
            const filePath = path.resolve(publicDir, cleanRel);
            if (filePath.startsWith(publicDir) && fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
              return res.sendFile(filePath);
            }
          }

          // SPA HTML fallback
          const indexPath = path.resolve(publicDir, 'index.html');
          if (fs.existsSync(indexPath)) {
            return res.sendFile(indexPath);
          }
        }

        next();
      })
      .forRoutes(uiPath, `${uiPath}/{*path}`);
  }
}
