import {
  Controller,
  Get,
  Inject,
  Injectable,
  CanActivate,
  ExecutionContext,
  UseGuards,
  Type,
} from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { ModuleGraphCollector, MODULE_GRAPH_OPTIONS } from './collector.service';
import type { ModuleGraphOptions } from './types';
import type { ModuleGraph } from './contracts';

@Injectable()
export class ModuleGraphDynamicGuard implements CanActivate {
  constructor(
    private readonly moduleRef: ModuleRef,
    @Inject(MODULE_GRAPH_OPTIONS) private readonly options: ModuleGraphOptions,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const guards = this.options.guards;
    if (!guards || guards.length === 0) return true;

    for (const guard of guards) {
      let guardInstance: CanActivate | null = null;
      if (typeof guard === 'function') {
        try {
          guardInstance = this.moduleRef.get(guard, { strict: false });
        } catch {
          guardInstance = new (guard as any)();
        }
      } else {
        guardInstance = guard;
      }

      if (guardInstance && typeof guardInstance.canActivate === 'function') {
        const can = await guardInstance.canActivate(context);
        if (!can) return false;
      }
    }
    return true;
  }
}

/**
 * Creates a dynamic controller bound to the configured route path and guards.
 */
export function createModuleGraphController(
  routePath: string,
  permissions?: string[],
): Type<any> {
  const cleanPath = routePath.replace(/^\/+/, '').replace(/\/+$/, '');

  @Controller(cleanPath)
  @UseGuards(ModuleGraphDynamicGuard)
  class DynamicModuleGraphController {
    constructor(private readonly collector: ModuleGraphCollector) {}

    @Get()
    getGraph(): ModuleGraph {
      return this.collector.build();
    }

    @Get('data')
    getGraphData(): ModuleGraph {
      return this.collector.build();
    }
  }

  if (permissions && permissions.length > 0) {
    Reflect.defineMetadata('require_permission', permissions, DynamicModuleGraphController.prototype.getGraph);
    Reflect.defineMetadata('require_permission', permissions, DynamicModuleGraphController.prototype.getGraphData);
  }

  return DynamicModuleGraphController;
}
