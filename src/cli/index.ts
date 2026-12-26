#!/usr/bin/env node
/**
 * CLI: 起動引数の解釈、サーバー起動、ブラウザ起動。
 *
 *   mmd-view ./authentication.mmd
 */
import { access, stat } from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { Command, InvalidArgumentError } from 'commander';
import open from 'open';
import { LocalServer } from '../server/LocalServer.js';
import { pinsPathFor } from '../server/source-file.js';

const require = createRequire(import.meta.url);
const pkg = require('../../package.json') as { version: string; name: string };

interface CliOptions {
  port: number;
  host: string;
  open: boolean;
}

function parsePort(value: string): number {
  const port = Number.parseInt(value, 10);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new InvalidArgumentError('ポートは 0〜65535 の整数で指定してください。');
  }
  return port;
}

export function createProgram(): Command {
  const program = new Command();
  program
    .name('mmd-view')
    .description('巨大な Mermaid シーケンス図を Google Maps のような操作感で閲覧するビューアー')
    .version(pkg.version, '-v, --version')
    .argument('<file>', '表示する Mermaid ファイル (.mmd)')
    .option('-p, --port <number>', 'HTTP ポート（0 で自動割り当て）', parsePort, 0)
    .option('--host <host>', 'バインドするホスト（既定: 127.0.0.1）', '127.0.0.1')
    .option('--no-open', 'ブラウザを自動で開かない')
    .addHelpText(
      'after',
      [
        '',
        '例:',
        '  $ mmd-view ./authentication.mmd',
        '  $ mmd-view ./authentication.mmd --port 5173 --no-open',
        '',
        'ピン情報は <file>.pins.json に保存されます。Mermaid ファイル本体は変更しません。',
      ].join('\n'),
    );
  return program;
}

/** 対象ファイルを検証して絶対パスを返す。 */
export async function resolveTarget(file: string): Promise<string> {
  const targetPath = path.resolve(process.cwd(), file);

  let info;
  try {
    info = await stat(targetPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new Error(`ファイルが見つかりません: ${targetPath}`);
    }
    throw new Error(`ファイルを読み込めません: ${targetPath}\n  ${(error as Error).message}`);
  }

  if (info.isDirectory()) {
    throw new Error(`ディレクトリは指定できません: ${targetPath}`);
  }
  if (!info.isFile()) {
    throw new Error(`通常のファイルではありません: ${targetPath}`);
  }

  try {
    await access(targetPath, constants.R_OK);
  } catch {
    throw new Error(`ファイルを読み取る権限がありません: ${targetPath}`);
  }

  return targetPath;
}

async function run(file: string, options: CliOptions): Promise<void> {
  const targetPath = await resolveTarget(file);

  if (!/\.(mmd|mermaid)$/i.test(targetPath)) {
    console.warn(
      `[mmd-view] 警告: 拡張子が .mmd / .mermaid ではありません (${path.basename(targetPath)})`,
    );
  }

  const server = new LocalServer({
    targetPath,
    host: options.host,
    port: options.port,
  });

  const started = await server.start();

  console.log('');
  console.log(`  mmd-view v${pkg.version}`);
  console.log(`  ファイル : ${targetPath}`);
  console.log(`  ピン     : ${path.basename(pinsPathFor(targetPath))}`);
  console.log(`  URL      : ${started.url}`);
  console.log('');
  console.log('  Ctrl+C で終了します。');
  console.log('');

  if (options.open) {
    try {
      await open(started.url);
    } catch (error) {
      console.warn(
        `[mmd-view] ブラウザの自動起動に失敗しました。次の URL を開いてください: ${started.url}`,
      );
      console.warn(`  (${(error as Error).message})`);
    }
  }

  const shutdown = (signal: string): void => {
    console.log(`\n[mmd-view] ${signal} を受け取りました。終了します。`);
    void server.stop().then(
      () => process.exit(0),
      () => process.exit(1),
    );
  };
  process.once('SIGINT', () => shutdown('SIGINT'));
  process.once('SIGTERM', () => shutdown('SIGTERM'));
}

export async function main(argv: readonly string[] = process.argv): Promise<void> {
  const program = createProgram();
  program.action(async (file: string, options: CliOptions) => {
    await run(file, options);
  });
  await program.parseAsync(argv as string[]);
}

const isDirectRun = (() => {
  const entry = process.argv[1];
  if (!entry) return false;
  return import.meta.url === new URL(`file://${path.resolve(entry)}`).href;
})();

if (isDirectRun) {
  main().catch((error: unknown) => {
    console.error(`[mmd-view] エラー: ${(error as Error).message}`);
    process.exitCode = 1;
  });
}
