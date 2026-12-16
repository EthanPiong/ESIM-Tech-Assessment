import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

/** Every .ts source file (not tests, not generated) under a folder */
function sourceFiles(folder: string): string[] {
  return readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter(
      (entry) =>
        entry.isFile() &&
        entry.name.endsWith('.ts') &&
        !entry.name.endsWith('.spec.ts'),
    )
    .map((entry) => join(entry.parentPath, entry.name))
    .filter((file) => !file.includes(`${join('src', 'generated')}`));
}

/** Relative imports of a file, resolved to project paths with / separators */
function importsOf(file: string): string[] {
  const text = readFileSync(file, 'utf8');
  return [...text.matchAll(/from '(\.[^']+)'/g)].map((match) =>
    relative(
      process.cwd(),
      resolve(dirname(file), match[1].replace(/\.js$/, '.ts')),
    )
      .split('\\')
      .join('/'),
  );
}

const asPath = (file: string) =>
  relative(process.cwd(), file).split('\\').join('/');
const ALL = sourceFiles('src');
const MODULES = ALL.filter((file) => asPath(file).startsWith('src/modules/'));

describe('structure', () => {
  it('only repositories (and the Prisma folder) use PrismaService', () => {
    const offenders = ALL.filter(
      (file) =>
        importsOf(file).includes('src/prisma/prisma.service.ts') &&
        !asPath(file).endsWith('.repository.ts') &&
        !asPath(file).startsWith('src/prisma/') &&
        !asPath(file).endsWith('.module.ts'),
    ).map(asPath);
    expect(offenders).toEqual([]);
  });

  it('helpers are plain functions: no injection, no database', () => {
    // A type-only import of a query result type is fine: nothing runs
    const databaseImport =
      /^import (?!type )[^;]*from '[^']*(\/prisma\/|\.repository\.js)'/m;
    const offenders = ALL.filter((file) =>
      asPath(file).includes('/helpers/'),
    ).filter((file) => {
      const text = readFileSync(file, 'utf8');
      return text.includes('@Injectable') || databaseImport.test(text);
    });
    expect(offenders.map(asPath)).toEqual([]);
  });

  it('a module keeps only Nest classes at its top level; the rest goes in a folder', () => {
    // helpers/, constants/, exceptions/, interfaces/, dto/: the folder says what a file is
    const topLevel = MODULES.filter(
      (file) => asPath(file).split('/').length === 4,
    ).map(asPath);
    const allowed = /\.(module|controller|service|repository|job)\.ts$/;
    expect(topLevel.filter((file) => !allowed.test(file))).toEqual([]);
  });

  it('orders only handles orders: refunds and channel messages live elsewhere', () => {
    // channel-events reads what channels send and hands refunds to refunds/ directly
    const offenders = MODULES.filter((file) =>
      asPath(file).startsWith('src/modules/orders/'),
    ).flatMap((file) =>
      importsOf(file)
        .filter(
          (target) =>
            target.startsWith('src/modules/refunds/') ||
            target.startsWith('src/modules/channel-events/'),
        )
        .map((target) => `${asPath(file)} -> ${target}`),
    );
    expect(offenders).toEqual([]);
  });

  it('third-party entry points live in webhooks/ and nothing imports them', () => {
    const misplaced = ALL.filter(
      (file) =>
        file.endsWith('webhook.controller.ts') &&
        !asPath(file).startsWith('src/webhooks/'),
    ).map(asPath);
    const importers = ALL.filter(
      (file) => !asPath(file).startsWith('src/webhooks/'),
    ).flatMap((file) =>
      importsOf(file)
        .filter(
          (target) =>
            target.startsWith('src/webhooks/') &&
            asPath(file) !== 'src/app.module.ts',
        )
        .map((target) => `${asPath(file)} -> ${target}`),
    );
    expect([...misplaced, ...importers]).toEqual([]);
  });

  it('controllers never use repositories', () => {
    const offenders = ALL.filter(
      (file) =>
        asPath(file).endsWith('.controller.ts') &&
        importsOf(file).some((target) => target.endsWith('.repository.ts')),
    ).map(asPath);
    expect(offenders).toEqual([]);
  });

  it('integrations and channel adapters never import business modules', () => {
    const offenders = ALL.filter((file) => {
      const path = asPath(file);
      if (
        !path.startsWith('src/integrations/') &&
        !path.startsWith('src/modules/channels/')
      )
        return false;
      return importsOf(file).some(
        (target) =>
          target.startsWith('src/modules/') &&
          !target.startsWith('src/modules/channels/'),
      );
    }).map(asPath);
    expect(offenders).toEqual([]);
  });

  it('NestJS modules import each other without cycles', () => {
    const graph = new Map<string, string[]>();
    for (const file of ALL.filter((candidate) =>
      asPath(candidate).endsWith('.module.ts'),
    )) {
      graph.set(
        asPath(file),
        importsOf(file).filter((target) => target.endsWith('.module.ts')),
      );
    }
    const cycles: string[] = [];
    const visit = (node: string, path: string[]) => {
      if (path.includes(node)) {
        cycles.push([...path.slice(path.indexOf(node)), node].join(' -> '));
        return;
      }
      for (const next of graph.get(node) ?? []) visit(next, [...path, node]);
    };
    for (const node of graph.keys()) visit(node, []);
    expect(cycles).toEqual([]);
  });
});

describe('A7 modules_noChannelBranching', () => {
  it('no channel names outside modules/channels', () => {
    const offenders = MODULES.filter(
      (file) => !asPath(file).startsWith('src/modules/channels/'),
    ).flatMap((file) =>
      readFileSync(file, 'utf8')
        .split('\n')
        .map((line, index) => ({ line, number: index + 1 }))
        .filter(({ line }) =>
          /['"`](website|shopee|lazada)['"`]|Channel\.(WEBSITE|SHOPEE|LAZADA)\b/i.test(
            line,
          ),
        )
        .map(({ number }) => `${asPath(file)}:${number}`),
    );
    expect(offenders).toEqual([]);
  });
});

describe('settings come from the injected config', () => {
  it('no process.env in modules, common or integrations', () => {
    const offenders = ALL.filter((file) =>
      /^src\/(modules|common|integrations)\//.test(asPath(file)),
    )
      .filter((file) => readFileSync(file, 'utf8').includes('process.env'))
      .map(asPath);
    expect(offenders).toEqual([]);
  });
});
