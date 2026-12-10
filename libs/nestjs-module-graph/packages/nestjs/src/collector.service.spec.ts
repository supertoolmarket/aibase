import 'reflect-metadata';
import { ModuleGraphCollector } from './collector.service';
import type { ModulesContainer } from '@nestjs/core';

function fakeClass(name: string, declared?: unknown[]): Function {
  const fn = function placeholder() {};
  Object.defineProperty(fn, 'name', { value: name });
  if (declared) Reflect.defineMetadata('imports', declared, fn);
  return fn;
}

interface FakeWrapper {
  name?: unknown;
  token?: unknown;
  metatype?: unknown;
}

interface FakeModule {
  id: string;
  name: string;
  metatype: unknown;
  imports: Set<FakeModule>;
  controllers: Map<string, FakeWrapper>;
  providers: Map<string, FakeWrapper>;
  exports: Set<unknown>;
  isGlobal: boolean;
  isInstantiated: boolean;
}

function fakeModule(
  name: string,
  opts: Partial<Omit<FakeModule, 'metatype'>> & { metatype?: unknown; declared?: unknown[]; id?: string } = {},
): FakeModule {
  return {
    id: opts.id ?? `id_${name}`,
    name,
    metatype: opts.metatype ?? fakeClass(name, opts.declared),
    imports: opts.imports ?? new Set<FakeModule>(),
    controllers: opts.controllers ?? new Map(),
    providers: opts.providers ?? new Map(),
    exports: opts.exports ?? new Set<unknown>(),
    isGlobal: opts.isGlobal ?? false,
    isInstantiated: opts.isInstantiated ?? true,
  };
}

function containerOf(modules: FakeModule[]): ModulesContainer {
  const map = new Map<string, FakeModule>();
  for (const m of modules) map.set(m.id, m);
  return map as unknown as ModulesContainer;
}

describe('ModuleGraphCollector (@supertoolmarket/nest-module-graph)', () => {
  describe('基本依赖分析与边解析', () => {
    const shared = fakeModule('SharedModule', { isGlobal: true });
    const auth = fakeModule('AuthModule', { declared: [fakeClass('SharedModule')], imports: new Set([shared]) });
    const app = fakeModule('AppModule', {
      declared: [fakeClass('AuthModule'), fakeClass('SharedModule')],
      imports: new Set([auth, shared]),
    });
    const collector = new ModuleGraphCollector(containerOf([app, auth, shared]));
    const graph = collector.build();

    it('输出 schemaVersion 为 1.0', () => {
      expect(graph.schemaVersion).toBe('1.0');
    });

    it('输出全部模块节点（含 id/name）', () => {
      expect(graph.nodes.map((n) => n.name).sort()).toEqual(['AppModule', 'AuthModule', 'SharedModule']);
    });

    it('imports 为声明依赖（@Module imports 元数据）', () => {
      const appNode = graph.nodes.find((n) => n.name === 'AppModule')!;
      expect(appNode.imports.sort()).toEqual(['AuthModule', 'SharedModule']);
    });

    it('importedBy 为入边（谁依赖了本模块）', () => {
      const sharedNode = graph.nodes.find((n) => n.name === 'SharedModule')!;
      expect(sharedNode.importedBy.sort()).toEqual(['AppModule', 'AuthModule']);
    });

    it('edges 为有向边且无自环', () => {
      expect(graph.edges).toContainEqual({ from: 'AppModule', to: 'AuthModule' });
      expect(graph.edges).toContainEqual({ from: 'AuthModule', to: 'SharedModule' });
      expect(graph.edges.every((e) => e.from !== e.to)).toBe(true);
    });

    it('summary 统计模块数/边数/全局模块数', () => {
      expect(graph.summary.modules).toBe(3);
      expect(graph.summary.edges).toBe(3);
      expect(graph.summary.globals).toBe(1);
    });
  });

  describe('声明依赖 vs 运行时全局注入', () => {
    const globalMod = fakeModule('GlobalModule', { isGlobal: true });
    const declaredDep = fakeModule('DeclaredModule');
    const consumer = fakeModule('ConsumerModule', {
      declared: [fakeClass('DeclaredModule')],
      imports: new Set([declaredDep, globalMod]),
    });
    const graph = new ModuleGraphCollector(containerOf([consumer, declaredDep, globalMod])).build();
    const node = graph.nodes.find((n) => n.name === 'ConsumerModule')!;

    it('图上边只画声明依赖', () => {
      expect(node.imports).toEqual(['DeclaredModule']);
    });

    it('importsRuntime 保留容器实况（含全局模块）', () => {
      expect(node.importsRuntime.sort()).toEqual(['DeclaredModule', 'GlobalModule']);
    });

    it('globalsInjected = 实况有、声明无、且对方 @Global', () => {
      expect(node.globalsInjected).toEqual(['GlobalModule']);
    });
  });

  describe('动态模块与 forwardRef 识别', () => {
    it('元数据里的 { module: XxxModule } 对象与 forwardRef 均可识别', () => {
      const jwtClass = fakeClass('JwtModule');
      const identityClass = fakeClass('IdentityModule');
      const forwardClass = fakeClass('DeferredModule');

      const consumer = fakeModule('AuthModule', {
        declared: [
          { module: jwtClass },
          identityClass,
          { forwardRef: () => forwardClass },
        ],
      });
      const graph = new ModuleGraphCollector(
        containerOf([
          consumer,
          fakeModule('JwtModule', { metatype: jwtClass }),
          fakeModule('IdentityModule', { metatype: identityClass }),
          fakeModule('DeferredModule', { metatype: forwardClass }),
        ]),
      ).build();

      const authNode = graph.nodes.find((n) => n.name === 'AuthModule')!;
      expect(authNode.imports.sort()).toEqual(['DeferredModule', 'IdentityModule', 'JwtModule']);
    });
  });

  describe('同名不同类区分能力（无源码文件路径时通过类引用识别）', () => {
    const classA = fakeClass('BpmnModule');
    const classB = fakeClass('BpmnModule');

    const modA = fakeModule('BpmnModule', { metatype: classA, id: 'engine_bpmn' });
    const modB = fakeModule('BpmnModule', { metatype: classB, id: 'admin_bpmn' });

    const graph = new ModuleGraphCollector(containerOf([modA, modB])).build();

    it('同名但不同类的两个模块不会被误合并为同一条', () => {
      const bpmnNodes = graph.nodes.filter((n) => n.name === 'BpmnModule');
      expect(bpmnNodes.length).toBe(2);
      expect(bpmnNodes[0].id).not.toBe(bpmnNodes[1].id);
    });
  });

  describe('宿主可插拔作用域分类器 (scopeClassifier)', () => {
    const customCollector = new ModuleGraphCollector(
      containerOf([
        fakeModule('AppModule'),
        fakeModule('WorkflowModule'),
        fakeModule('ConfigModule'),
      ]),
      {
        scopeClassifier: (ctx) => {
          if (ctx.moduleName === 'WorkflowModule') return 'engine';
          return undefined;
        },
      },
    );

    const graph = customCollector.build();

    it('支持扩展自定义作用域（如 engine）', () => {
      expect(graph.nodes.find((n) => n.name === 'WorkflowModule')?.scope).toBe('engine');
      expect(graph.nodes.find((n) => n.name === 'AppModule')?.scope).toBe('app');
      expect(graph.nodes.find((n) => n.name === 'ConfigModule')?.scope).toBe('framework');
    });
  });

  describe('Token 归一化（防止 Symbol / Function 导致排序崩溃）', () => {
    it('providers 包含 Symbol 或 Function 时安全输出字符串', () => {
      const weird = fakeModule('SpecialModule', {
        providers: new Map([
          ['SYM', { name: Symbol('CUSTOM_SYM') }],
          ['FN', { name: function CustomProvider() {} }],
        ]),
      });
      const graph = new ModuleGraphCollector(containerOf([weird])).build();
      expect(graph.nodes[0].providers).toEqual(['CUSTOM_SYM', 'CustomProvider']);
    });
  });
});
