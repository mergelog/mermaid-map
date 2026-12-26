/**
 * 検証用のシーケンス図サンプルを生成する。
 *
 *   npm run samples            # 100 / 500 / 1000 メッセージ
 *   npx tsx scripts/generate-samples.ts 2000
 *
 * 【方針】
 * 以前は「ランダムな送信元 → ランダムな宛先 : ランダムな動詞」を並べていたが、
 * それでは図としての意味が無く、描画が正しいのか崩れているのかを目視で判断できなかった。
 * そこでここでは、EC プラットフォームで実際に起こりうる一連のやり取り
 * （検索・カート・注文確定・決済 Webhook・非同期ジョブなど）を
 * 「シナリオ」として定義し、それを連結して任意の規模の図を作る。
 *
 * - 要求と応答が対になり、活性化バー（activate）も釣り合う。
 * - alt / opt / loop / par / critical / break と Note を含み、
 *   Mermaid のシーケンス図機能をひと通り描画負荷として踏む。
 * - 乱数はシード固定。同じ件数なら常に同じ内容になり、計測を再現できる。
 * - メッセージ本数は指定値ちょうどに合わせる（計測の軸をぶらさないため）。
 *
 * 手書きの現実的なサンプルは samples/authentication.mmd を参照。
 * こちらは「規模」を作るためのもので、人間が読む用途では authentication.mmd を使う。
 */
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT_DIR = fileURLToPath(new URL('../samples/', import.meta.url));

/** 参加者の宣言。box ごとにまとめて描く。 */
const BOXES = [
  {
    label: 'クライアント',
    color: 'rgb(238, 242, 252)',
    members: [
      { id: 'user', label: '利用者', kind: 'actor' },
      { id: 'web', label: 'Web フロント', kind: 'participant' },
      { id: 'bff', label: 'BFF', kind: 'participant' },
    ],
  },
  {
    label: 'アプリケーション',
    color: 'rgb(240, 253, 250)',
    members: [
      { id: 'authz', label: '認証サービス', kind: 'participant' },
      { id: 'catalog', label: 'カタログ API', kind: 'participant' },
      { id: 'cart', label: 'カート API', kind: 'participant' },
      { id: 'order', label: '注文 API', kind: 'participant' },
      { id: 'inventory', label: '在庫サービス', kind: 'participant' },
    ],
  },
  {
    label: '基盤',
    color: 'rgb(254, 243, 242)',
    members: [
      { id: 'payment', label: '決済ゲートウェイ', kind: 'participant' },
      { id: 'queue', label: 'イベントキュー', kind: 'participant' },
      { id: 'worker', label: 'ワーカー', kind: 'participant' },
      { id: 'cache', label: 'キャッシュ', kind: 'participant' },
      { id: 'db', label: 'データベース', kind: 'participant' },
      { id: 'audit', label: '監査ログ', kind: 'participant' },
    ],
  },
] as const;

const FIRST_ACTOR = 'user';
const LAST_ACTOR = 'audit';

/** 1 シナリオ分の行とメッセージ本数。 */
interface Chunk {
  readonly title: string;
  readonly lines: readonly string[];
  readonly messages: number;
}

/** シナリオを組み立てるための小さなビルダー。メッセージ本数を数えながら行を積む。 */
class ChunkBuilder {
  private readonly lines: string[] = [];
  private messages = 0;
  private indent = 1;

  constructor(private readonly title: string) {}

  /** 通常のメッセージ（実線）。`activate` で活性化バーを開く。 */
  call(from: string, to: string, text: string, activate = false): this {
    return this.push(`${from}->>${activate ? '+' : ''}${to}: ${text}`, true);
  }

  /** 応答（破線）。`deactivate` で活性化バーを閉じる。 */
  reply(from: string, to: string, text: string, deactivate = false): this {
    return this.push(`${from}--${deactivate ? '>>-' : '>>'}${to}: ${text}`, true);
  }

  /**
   * 失敗・中断を表す ×印つきのメッセージ。
   *
   * 活性化バーの開閉は分岐の外（直線部分）だけで行う。
   * Mermaid は alt / critical の枝をまたいで activate を数えるため、
   * 枝の中で閉じると枝の数だけ deactivate が走って描画エラーになる。
   */
  fail(from: string, to: string, text: string): this {
    return this.push(`${from}--x${to}: ${text}`, true);
  }

  note(target: string, text: string, over = false): this {
    return this.push(`Note ${over ? 'over' : 'right of'} ${target}: ${text}`, false);
  }

  /** alt / opt / loop / par / critical などのブロックを開く。 */
  open(header: string): this {
    this.push(header, false);
    this.indent += 1;
    return this;
  }

  /** else / and / option など、同じ階層で続く区切り。 */
  divider(header: string): this {
    this.indent -= 1;
    this.push(header, false);
    this.indent += 1;
    return this;
  }

  close(): this {
    this.indent -= 1;
    return this.push('end', false);
  }

  build(): Chunk {
    if (this.indent !== 1) throw new Error(`${this.title}: ブロックが閉じられていません`);
    return { title: this.title, lines: this.lines, messages: this.messages };
  }

  private push(line: string, isMessage: boolean): this {
    this.lines.push(`${'    '.repeat(this.indent)}${line}`);
    if (isMessage) this.messages += 1;
    return this;
  }
}

/** 連番つきの識別子。図の中で同じ文字列が続くと読みにくいので変化をつける。 */
interface Ids {
  readonly order: string;
  readonly sku: string;
  readonly job: string;
}

type Scenario = (ids: Ids) => Chunk;

const SCENARIOS: readonly Scenario[] = [
  // 商品検索：キャッシュミス → DB → キャッシュ充填
  ({ sku }) =>
    new ChunkBuilder('商品検索')
      .call('user', 'web', `キーワード "${sku}" で検索`)
      .call('web', 'bff', 'GET /search?q=...', true)
      .call('bff', 'catalog', 'GET /products?q=...', true)
      .call('catalog', 'cache', 'search:' + sku + ' を参照')
      .open('alt キャッシュヒット')
      .reply('cache', 'catalog', 'ヒット済みの検索結果')
      .divider('else ミス')
      .reply('cache', 'catalog', 'miss')
      .call('catalog', 'db', 'SELECT products WHERE name LIKE ...')
      .reply('db', 'catalog', '該当 24 件')
      .call('catalog', 'cache', '検索結果を 60 秒保存')
      .close()
      .reply('catalog', 'bff', '200 検索結果', true)
      .reply('bff', 'web', '200 検索結果', true)
      .reply('web', 'user', '一覧を表示')
      .build(),

  // カート投入：在庫の仮確認つき
  ({ sku }) =>
    new ChunkBuilder('カート投入')
      .call('user', 'web', `${sku} をカートに入れる`)
      .call('web', 'bff', 'POST /cart/items', true)
      .call('bff', 'cart', 'POST /cart/items', true)
      .call('cart', 'inventory', `${sku} の在庫を確認`)
      .reply('inventory', 'cart', '在庫あり (残 12)')
      .call('cart', 'cache', 'カートを更新')
      .reply('cart', 'bff', '201 カート明細', true)
      .reply('bff', 'web', '201 カート明細', true)
      .reply('web', 'user', 'カート件数を更新')
      .build(),

  // 注文確定：在庫引当 → 決済 → 失敗時の補償
  ({ order, sku }) =>
    new ChunkBuilder('注文確定')
      .call('user', 'web', '注文を確定する')
      .call('web', 'bff', `POST /orders (${order})`, true)
      .call('bff', 'authz', 'セッションと権限を検証')
      .reply('authz', 'bff', 'user_id と scope')
      .call('bff', 'order', `POST /orders (${order})`, true)
      .call('order', 'db', 'BEGIN トランザクション')
      .call('order', 'inventory', `${sku} を引き当て`)
      .open('critical 在庫引き当て')
      .reply('inventory', 'order', '引き当て成功')
      .divider('option 在庫不足')
      .fail('inventory', 'order', '409 在庫が足りません')
      .call('order', 'db', 'ROLLBACK')
      .divider('option 在庫サービスが応答しない')
      .call('order', 'audit', '在庫タイムアウトを記録')
      .close()
      .call('order', 'payment', `与信を要求 (${order})`)
      .open('alt 与信 OK')
      .reply('payment', 'order', '承認番号')
      .call('order', 'db', 'COMMIT 注文を確定')
      .call('order', 'queue', `order.placed (${order}) を発行`)
      .divider('else 与信 NG')
      .fail('payment', 'order', 'カードが拒否されました')
      .call('order', 'inventory', '引き当てを解放 (補償処理)')
      .call('order', 'db', 'ROLLBACK')
      .close()
      .call('order', 'audit', `注文イベントを記録 (${order})`)
      .reply('order', 'bff', '201 注文結果', true)
      .reply('bff', 'web', '201 注文結果', true)
      .reply('web', 'user', '注文完了画面を表示')
      .build(),

  // 決済 Webhook：署名検証と冪等性
  ({ order }) =>
    new ChunkBuilder('決済 Webhook')
      .call('payment', 'bff', `POST /webhooks/payment (${order})`, true)
      .call('bff', 'bff', 'HMAC 署名を検証')
      .note('bff', '署名が不正なら即 401 を返し<br/>本文は一切処理しない')
      .open('opt 署名が正しい')
      .call('bff', 'cache', 'event_id の処理済みフラグを確認')
      .open('alt 未処理')
      .reply('cache', 'bff', 'not found')
      .call('bff', 'order', '入金確定を反映')
      .call('order', 'db', 'UPDATE orders SET status = paid')
      .call('bff', 'cache', 'event_id を 24 時間保存')
      .divider('else 処理済み')
      .reply('cache', 'bff', 'processed')
      .close()
      .close()
      .reply('bff', 'payment', '200 OK', true)
      .build(),

  // 非同期ジョブ：キューからの取り出しとリトライ
  ({ job, order }) =>
    new ChunkBuilder('非同期ジョブ')
      .call('worker', 'queue', `ジョブを取得 (${job})`, true)
      .reply('queue', 'worker', `order.placed (${order})`, true)
      .open('loop 最大 3 回までリトライ')
      .call('worker', 'db', '注文明細を読み出し')
      .reply('db', 'worker', '明細 8 行')
      .call('worker', 'inventory', '在庫を確定的に減算')
      .open('alt 成功')
      .reply('inventory', 'worker', 'ack')
      .divider('else 一時障害')
      .fail('inventory', 'worker', '503 Service Unavailable')
      .note('worker', '指数バックオフで待ってから再試行')
      .close()
      .close()
      .open('break 3 回とも失敗した')
      .call('worker', 'queue', 'デッドレターキューへ退避')
      .call('worker', 'audit', '要対応として記録')
      .close()
      .call('worker', 'audit', `ジョブ完了を記録 (${job})`)
      .build(),

  // セッション更新：トークンのローテーション
  () =>
    new ChunkBuilder('セッション更新')
      .call('web', 'bff', 'GET /api/me', true)
      .call('bff', 'cache', 'セッションを参照')
      .open('alt アクセストークンが有効')
      .reply('cache', 'bff', 'access_token')
      .divider('else 期限切れ')
      .reply('cache', 'bff', 'expired')
      .call('bff', 'authz', 'POST /token (refresh_token)')
      .reply('authz', 'bff', '新しい access_token / refresh_token')
      .call('bff', 'cache', 'セッションを書き換え')
      .close()
      .reply('bff', 'web', '200 プロフィール', true)
      .build(),

  // 在庫同期：複数系統へ並行に配る
  ({ sku }) =>
    new ChunkBuilder('在庫同期')
      .call('inventory', 'queue', `inventory.changed (${sku})`, true)
      .open('par カタログへ反映')
      .call('queue', 'catalog', '在庫表示を更新')
      .call('catalog', 'cache', `product:${sku} を失効`)
      .divider('and カートへ反映')
      .call('queue', 'cart', '保持中カートの在庫を再評価')
      .call('cart', 'cache', '影響するカートを洗い出し')
      .divider('and 監査へ記録')
      .call('queue', 'audit', '在庫変動を記録')
      .close()
      .reply('queue', 'inventory', '配信完了', true)
      .build(),

  // 配送追跡：ポーリング
  ({ order }) =>
    new ChunkBuilder('配送追跡')
      .call('user', 'web', `配送状況を開く (${order})`)
      .call('web', 'bff', 'GET /orders/.../shipment', true)
      .call('bff', 'order', '配送ステータスを取得')
      .call('order', 'db', 'SELECT shipment BY order_id')
      .reply('db', 'order', '集荷済み')
      .reply('order', 'bff', '200 ステータス')
      .reply('bff', 'web', '200 ステータス', true)
      .reply('web', 'user', '配送状況を表示')
      .build(),

  // 監査エクスポート：夜間バッチ
  () =>
    new ChunkBuilder('監査エクスポート')
      .call('worker', 'audit', '前日分の監査ログを要求', true)
      .reply('audit', 'worker', '18,432 行', true)
      .call('worker', 'db', 'アーカイブ表へ書き出し')
      .reply('db', 'worker', 'OK')
      .call('worker', 'audit', 'エクスポート完了を記録')
      .build(),
];

/** 端数合わせ用。メッセージ 2 本ちょうどの最小シナリオ。 */
function filler(index: number): Chunk {
  return new ChunkBuilder('ヘルスチェック')
    .call('worker', 'cache', `ヘルスチェック #${index}`)
    .reply('cache', 'worker', 'pong')
    .build();
}

/** メッセージ 1 本だけの端数合わせ。 */
function singleFiller(index: number): Chunk {
  return new ChunkBuilder('メトリクス送信')
    .call('worker', 'audit', `メトリクスを送信 #${index}`)
    .build();
}

/** 決定的な擬似乱数。同じ件数なら常に同じ図になる。 */
function createRandom(seed: number): () => number {
  let state = (seed * 2654435761) & 0x7fffffff;
  return () => {
    state = (state * 1103515245 + 12345) & 0x7fffffff;
    return state / 0x7fffffff;
  };
}

function createSource(messageCount: number): string {
  const next = createRandom(messageCount);
  const lines: string[] = [
    '---',
    `title: 検証用サンプル (${messageCount} メッセージ)`,
    '---',
    'sequenceDiagram',
    '    autonumber',
  ];
  for (const box of BOXES) {
    lines.push(`    box ${box.color} ${box.label}`);
    for (const member of box.members) {
      lines.push(`        ${member.kind} ${member.id} as ${member.label}`);
    }
    lines.push('    end');
  }

  let emitted = 0;
  let phase = 0;
  let phaseOpen = false;
  let sequence = 0;

  const closePhase = (): void => {
    if (!phaseOpen) return;
    lines.push('    end');
    phaseOpen = false;
  };

  const openPhase = (): void => {
    phase += 1;
    lines.push('    rect rgb(245, 247, 252)');
    lines.push(`    Note over ${FIRST_ACTOR},${LAST_ACTOR}: フェーズ ${phase}`);
    phaseOpen = true;
  };

  while (emitted < messageCount) {
    // 20 メッセージごとに区切りを入れ、目的の処理を探す手がかりにする
    if (emitted === 0 || Math.floor(emitted / 20) > phase - 1) {
      closePhase();
      openPhase();
    }

    const remaining = messageCount - emitted;
    sequence += 1;
    const ids: Ids = {
      order: `ORD-${String(10_000 + sequence).padStart(5, '0')}`,
      sku: `SKU-${String(Math.floor(next() * 900) + 100)}`,
      job: `JOB-${String(sequence).padStart(4, '0')}`,
    };

    // 残り本数に収まるシナリオだけを候補にし、端数は filler で埋める
    const candidates = SCENARIOS.map((scenario) => scenario(ids)).filter(
      (chunk) => chunk.messages <= remaining,
    );
    const chunk =
      candidates.length > 0
        ? candidates[Math.floor(next() * candidates.length)]!
        : remaining >= 2
          ? filler(sequence)
          : singleFiller(sequence);

    lines.push(...chunk.lines);
    emitted += chunk.messages;
  }
  closePhase();

  return `${lines.join('\n')}\n`;
}

export async function generateSamples(counts: readonly number[]): Promise<string[]> {
  await mkdir(OUT_DIR, { recursive: true });
  const written: string[] = [];
  for (const count of counts) {
    const filePath = path.join(OUT_DIR, `sample-${count}.mmd`);
    const source = createSource(count);
    await writeFile(filePath, source, 'utf8');
    written.push(filePath);
    console.log(`${path.basename(filePath)}  ${source.split('\n').length} 行 / ${source.length} 文字`);
  }
  return written;
}

export { createSource };

const isDirectRun = (() => {
  const entry = process.argv[1];
  return Boolean(entry && import.meta.url === new URL(`file://${path.resolve(entry)}`).href);
})();

if (isDirectRun) {
  const args = process.argv.slice(2).map(Number).filter(Number.isFinite);
  const counts = args.length > 0 ? args : [100, 500, 1000];
  await generateSamples(counts);
}
