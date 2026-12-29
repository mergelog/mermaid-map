/**
 * Markdown 中の Mermaid コードブロックの抽出。
 *
 * 設計メモや仕様書（`.md`）の中にシーケンス図が書かれている場合に、
 * その本文だけを取り出して Mermaid へ渡すための前処理。
 *
 * - ここで行うのは「フェンスの切り出し」だけで、Markdown の描画は一切しない。
 *   図そのもののパースと描画は従来どおり Mermaid 公式 API に委ねる。
 * - フェンスの判定は CommonMark の fenced code block に合わせている
 *   （インデント 3 文字まで / バッククォートまたはチルダ 3 個以上 /
 *   閉じフェンスは同じ文字で開始フェンス以上の長さ）。
 * - 閉じフェンスが無いままファイルが終わった場合は、CommonMark と同様に
 *   文末までをブロックの内容として扱う（編集途中のファイルでも描画を維持するため）。
 */

/** 開始フェンス: インデント(0-3) + ` or ~ が 3 個以上 + 情報文字列。 */
const OPENING_FENCE = /^( {0,3})(`{3,}|~{3,})[ \t]*(.*)$/;
/** 閉じフェンス: インデント(0-3) + フェンス文字の連続 + 空白のみ。 */
const CLOSING_FENCE = /^ {0,3}(`{3,}|~{3,})[ \t]*$/;

/** 抽出した Mermaid コードブロック 1 個。 */
export interface MermaidBlock {
  /** ブロックの中身（Mermaid ソース）。 */
  source: string;
  /** 情報文字列（フェンス直後の文字列。例: `mermaid`）。 */
  info: string;
  /** ブロック本文が始まる行番号（1 始まり）。 */
  startLine: number;
}

/** 対象パスを Markdown として扱うか。 */
export function isMarkdownPath(filePath: string): boolean {
  return /\.(md|markdown)$/i.test(filePath);
}

/** 情報文字列が mermaid ブロックを示すか（`mermaid`、`mermaid title="x"` など）。 */
function isMermaidInfo(info: string): boolean {
  const first = info.split(/[\s{]/, 1)[0] ?? '';
  return first.toLowerCase() === 'mermaid';
}

/** Markdown 中の mermaid コードブロックを出現順にすべて返す。 */
export function findMermaidBlocks(markdown: string): MermaidBlock[] {
  const lines = markdown.split(/\r\n|\n|\r/);
  const blocks: MermaidBlock[] = [];

  let index = 0;
  while (index < lines.length) {
    const opening = OPENING_FENCE.exec(lines[index] ?? '');
    if (!opening) {
      index += 1;
      continue;
    }

    const indent = (opening[1] ?? '').length;
    const fence = opening[2] ?? '';
    const info = (opening[3] ?? '').trim();
    const marker = fence[0] ?? '`';

    // バッククォートのフェンスでは情報文字列にバッククォートを含められない（CommonMark）
    if (marker === '`' && info.includes('`')) {
      index += 1;
      continue;
    }

    const body: string[] = [];
    let cursor = index + 1;
    for (; cursor < lines.length; cursor += 1) {
      const line = lines[cursor] ?? '';
      if (isClosingFence(line, marker, fence.length)) break;
      body.push(stripIndent(line, indent));
    }

    if (isMermaidInfo(info)) {
      blocks.push({ source: body.join('\n'), info, startLine: index + 2 });
    }
    index = cursor + 1;
  }

  return blocks;
}

/** Markdown 中の先頭の mermaid コードブロック。見つからない場合は undefined。 */
export function findFirstMermaidBlock(markdown: string): MermaidBlock | undefined {
  return findMermaidBlocks(markdown)[0];
}

function isClosingFence(line: string, marker: string, minLength: number): boolean {
  const match = CLOSING_FENCE.exec(line);
  if (!match) return false;
  const fence = match[1] ?? '';
  return fence[0] === marker && fence.length >= minLength;
}

/** 開始フェンスのインデント分だけ行頭の空白を取り除く。 */
function stripIndent(line: string, indent: number): string {
  let removed = 0;
  while (removed < indent && line[removed] === ' ') removed += 1;
  return line.slice(removed);
}
