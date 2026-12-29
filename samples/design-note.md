# 注文確定フロー 設計メモ

`.md` の中に書かれたシーケンス図を `mmd-view` で開けることを確認するためのサンプルです。

```bash
node dist/cli/index.js samples/design-note.md
```

## 背景

在庫の引き当てと決済の確定は別サービスに分かれているため、
どちらか一方だけが成功した状態（宙に浮いた注文）を作らないことが設計上の要件になります。
ここでは「在庫を仮押さえ → 決済 → 確定」の二段構えにしています。

## シーケンス

```mermaid
---
title: 注文確定（在庫仮押さえ + 決済）
---
sequenceDiagram
    autonumber

    actor user as 購入者
    participant web as 注文画面
    participant order as 注文サービス
    participant stock as 在庫サービス
    participant pay as 決済サービス
    participant mq as イベントバス

    user->>web: 「注文を確定する」を押す
    web->>order: POST /orders
    activate order

    order->>stock: 在庫を仮押さえ (reserve)
    activate stock
    alt 在庫あり
        stock-->>order: 予約 ID
    else 在庫切れ
        stock-->>order: 409 Conflict
        order-->>web: 在庫切れを通知
        web-->>user: 在庫切れの表示
    end
    deactivate stock

    order->>pay: 与信確保 (authorize)
    activate pay
    pay-->>order: 与信 ID
    deactivate pay

    Note over order,pay: ここまでは「確定していない」状態

    order->>pay: 売上確定 (capture)
    activate pay
    alt 決済成功
        pay-->>order: 確定済み
        order->>stock: 仮押さえを確定 (commit)
        order->>mq: OrderConfirmed を publish
        order-->>web: 201 Created
        web-->>user: 注文完了の表示
    else 決済失敗
        pay-->>order: 失敗
        order->>stock: 仮押さえを解放 (release)
        order-->>web: 402 Payment Required
        web-->>user: 決済失敗の表示
    end
    deactivate pay
    deactivate order
```

## 補足

- `mmd-view` が読むのは**先頭の mermaid コードブロックだけ**です。
  この見出し以降に別の図を足しても表示は切り替わりません。
- 図以外の文章を書き足しても再描画は起きません（ハッシュは図の中身だけで計算しています）。
- ピンは `design-note.md.pins.json` に保存され、この Markdown 自体は変更されません。
