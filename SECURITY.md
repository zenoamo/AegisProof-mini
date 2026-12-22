# Security policy

AegisProof-mini は、Groth16 証明の生成と検証、SHA-256 による成果物完全性、任意の ML-DSA-87 真正性を同じツリーで試す experimental / reference implementation です。`package.json` の説明も experimental であり、AegisProof v2 ではないと書いています。本番システムではなく、production の保証はありません。

Ethereum Sepolia への接続（`experimental/sepolia/`）は、同じ Groth16 検証をテストネット上で実行する experimental integration layer です。Core protocol ではありません。

## 報告してほしいこと

次のような、実装が自分の検査を破っている問題を対象にします。

- 不正な証明や改ざんした public signal を、`verify` または Solidity verifier が受理する
- 成果物の SHA-256 が manifest と一致しないのに、`prove` / `verify` / `integrity` / `sign` が続行する
- 秘密の witness が、証明ファイル、標準出力、または Git に載る成果物へ書かれる
- ML-DSA-87 の検証が、対象ダイジェストやコンテキストを取り違える
- Sepolia 用スクリプトが、秘密鍵や RPC URL をログ、README、deployment ファイルへ書く

ドキュメントにすでに書いてある限界そのものは、未修正の脆弱性としては扱いません。たとえば開発用セレモニーが単一貢献者であること、SHA-256 だけでは manifest ごと差し替える攻撃者を止められないこと、開発モードの `verify` が ML-DSA を見ないことは、既知の制限です。本番モードは外部署名を必須にします。

## 報告方法

このリポジトリは、別のメールアドレスを公開していません。未修正の脆弱性は、公開の GitHub Issue に書かず、GitHub の private vulnerability reporting / Security Advisory を使ってください。

https://github.com/zenoamo/AegisProof-mini/security/advisories/new

プライベート報告のフォームがリポジトリ設定で無効な場合でも、詳細を公開 Issue や pull request に書かないでください。そのときは GitHub 上で Security Advisory を作れるメンテナ経路を使い、公開チャネルには「非公開で報告したい」とだけ書いてください。

## 報告に含めないもの

報告には次を入れないでください。

- private key、mnemonic、seed phrase
- RPC URL や API key などの credential
- `.env` の内容
- 回路の `secret`、witness、その他の private input
- 未修正の脆弱性を再現できる完全な詳細を、公開 Issue に書くこと

公開アドレス、chain ID、すでにリポジトリへ記録済みの contract address や transaction hash は公開情報です。秘密と一緒に送る必要はありません。

## 受け取ったあとの方針

このリポジトリは応答時間を保証しません。報告を受け取った場合の基本方針は次です。

1. 公開チャネルへ詳細を転記しない
2. 対象がこのリポジトリの記述と実装の範囲かを確認する
3. 再現できるものは、記載されたバージョンと成果物に対して確認する
4. 修正するときは、既存のテストに加え、その不具合を検出するテストを添える
5. 修正の公開時に、必要なら GitHub Security Advisory で概要を出す

開発用セレモニーの置き換えや、本番運用の設計変更は、脆弱性の修正とは別に検討します。

## Cryptographic assumptions

検証が成功したときの意味は、「同梱の verification key の下で、公開 `commitment` に対する Groth16 証明が受理された」です。

- 証明方式は Groth16、曲線は BN254 です。snarkjs のファイル上の曲線名は `bn128`、mini の manifest と証明封筒の曲線名は `bn254` です。この実装では同じ曲線を指します。
- リポジトリ直下の `circuit/main.circom` の制約は `commitment === Poseidon(secret)` です。公開信号は `commitment` 1 個です。5 信号の制約は `experimental/mini-0.2.0/circuit/main.circom` にあり、ルートの検証器はその鍵を使いません。`Poseidon` は circomlib の実装です。
- Groth16 の健全性は、証明鍵のトラップドアが偽造者に渡っていないことに依存します。このリポジトリのセレモニーはその前提を本番水準では満たしません。

## Dev ceremony

AegisProof-mini currently uses a single-contributor development ceremony.

`artifacts/manifest.json` の `ceremony` は、貢献者 1、`production: false`、`toxicWastePersisted: false` です。`checkIntegrity` は `production` が `false` でない manifest を拒否します。

これは開発用の単一貢献者セレモニーです。production-grade のマルチパーティセレモニーではなく、AegisProof v2 の `production.zkey` でもありません。toxic waste の破棄を独立に検証する記録はありません。ビルドはトラップドアを成果物ファイルへ保存しません。プロセスメモリ上の値が消えることは、このリポジトリは証明していません。SHA-256 の完全性検査と ML-DSA-87 の署名は、この setup assumption を消しません。trustless setup ではありません。

Groth16 検証の成功は、その verification key の下で証明が受理されたことです。セレモニーを信頼できるかは、それとは別の問題です。コミット済み成果物の対応確認は [docs/KEY_MANAGEMENT.md](docs/KEY_MANAGEMENT.md) にあります。

## SHA-256 artifact integrity

`checkIntegrity` は、`artifacts/manifest.sha256` と `artifacts/manifest.json`、および manifest が指す wasm、r1cs、zkey、verification key の SHA-256 が、手元のファイルと一致するかを見ます。あわせて `circuit/main.circom` の SHA-256 を固定値と照合し、シンボリックリンクは拒否します。検査で読んだ verification key のバイト列を、その後の検証に使います。`prove`、`verify`、`integrity`、`sign` はこの検査を外すフラグを持ちません。

これは手元のファイルと手元の manifest の自己一致です。manifest と対象ファイルと `manifest.sha256` をまとめて差し替えられる状況では、SHA-256 だけでは外部の信頼の根になりません。証明が数学的に正しいこと自体を、SHA-256 が証明するわけでもありません。

## ML-DSA-87

ML-DSA-87 は artifact authenticity layer です。CLI の署名対象は `manifest.json` と `baseline.json` のバイト列を長さ付きで連結した SHA-256 です。コンテキストは `aegisproof-mini/manifest-authenticity/v1` です。実装は `@noble/post-quantum` の `ml_dsa87` です。鍵と署名の JSON 形式は従来どおりです。

開発モードの `verify` はこの署名を呼びません。本番モードと `verifyAuthenticated` は、信頼した公開鍵と署名が揃わない限り失敗します。リポジトリは信頼する公開鍵を同梱していません。どの公開鍵を信頼するかは、このツールの外で決める前提です。詳細は [docs/TRUST_ANCHOR.md](docs/TRUST_ANCHOR.md) です。ML-DSA-87 は Groth16 の置換ではありません。

## Dependency と supply chain

実行時の依存は `package.json` と `package-lock.json` で固定します。manifest の対象に `node_modules` は入りません。CI は `npm ci` を使います。ロックファイルに無いパッケージを検証の前提にしないでください。

`package.json` の `overrides` は、親パッケージの semver 範囲では修正版に届かない transitive dependency だけを、その親の呼び出し方を確認したうえで差し替えています。`@ethersproject/signing-key` だけは、`npm ci` が lockfile と一致するよう `file:` の直接依存にし、override はその直接依存を指します。それ以外は直接依存にしていません。

| override | 理由 |
| --- | --- |
| `@ethersproject/signing-key`（`file:overrides/ethers-signing-key`） | ethers 5 が `new SigningKey` と `signDigest` のために `elliptic@6.6.1` を固定している。このリポジトリはその呼び出しをしない。差し替え先は署名実装を持たず、`elliptic` を依存にしない |
| `underscore@1.13.8` | `snarkjs` → `bfj` → `jsonpath` が `1.13.6` を固定している。`1.13.8` は同じ 1.13 系の修正版 |
| `@ethersproject/providers` の `ws@8.21.0` | `circomlibjs` が依存する ethers 5 が `ws@8.18.0` を固定している。Hardhat 自身の `ws@7` は対象外なので、全体の `ws` は上げていない |
| `mocha` の `serialize-javascript@7.1.2` | Hardhat 2.29 の mocha 11 は `^6.0.2` のまま。mocha は関数として呼ぶだけで、7 系でもその形 |
| `mocha` の `diff@8.0.4` | Hardhat 2.29 の mocha 11 は `diff@^7.0.0`。GHSA-73rr-hh4g-fpgx の修正は `8.0.3` 以降。mocha が呼ぶのは `createPatch` と `diffWordsWithSpace` だけ |
| `hardhat` の `adm-zip@0.6.1` | Hardhat 2.29 は `^0.4.16`。使っているのは `new AdmZip(path)` と `extractAllTo` |
| `hardhat` の `undici@6.29.0` | Hardhat 2.29 は undici 5。6.29 は `request`、`Pool`、`ProxyAgent`、`Client`、`Agent` を持つ 6 系の修正版。undici 7 以降には上げていない |
| `hardhat` の `uuid@11.1.1` | 修正版は 11 系で、8 系には戻されていない。Hardhat は `v4` だけを動的 import する |
| `solc` の `tmp@0.2.7` | solc は `tmp@0.0.33` を固定し、`fileSync({ postfix })` だけを使う |
| `solc` の `follow-redirects@1.16.2` | ロックが `1.16.1` を指し、GHSA-mrwp-f3q8-3g9p の対象だった。solc は `https.get` だけを使い、`^1.12.1` の修正版 `1.16.2` に固定する |
| `@sentry/node` の `cookie@0.7.2` | Hardhat の `@sentry/node@5` は `cookie@^0.4.1`。0.7 は修正が入った 0.x の最終版で、cookie 1 以降には上げていない |

`ethers` 6 は `^6.17.0` です。この版が直接依存する `ws` は `8.21.0` で、8.20.1 未満の修正範囲に入ります。

`elliptic` は依存ツリーに入りません。公開版の最新は `6.6.1` で、ECDSA の `k` 生成（CVE-2025-14505、GHSA-848j-6mx2-7j84）に修正版はありません。入り道は ethers 5 の `@ethersproject/signing-key` だけで、回路外の Poseidon は `circomlibjs` の wasm を直接読みます。署名は直接依存の ethers 6 です。`npm audit fix --force` が示す `circomlibjs@0.0.8` への降格はしません。workflow は `npm audit fix` を実行しません。Critical または High が出たときは失敗します。

circom は pragma `2.2.2`、このスナップショットのコンパイラ記録は `2.2.3` です。PATH にその版が無いとき、ビルドは公式リリースのバイナリをメモリへ取得します。取得 URL はスクリプト内の `v2.2.3` 固定文字列で、pin ファイルの `source` や `file` は URL に使いません。pin と一致しない配布元は拒否します。SHA-256 は `tools/circom-2.2.3-sha256.json` の既存の値と比べ、一致したバイト列だけを排他作成した一時ファイルへ書き、そのあと `--version` を実行します。不一致のバイト列は書き込まず、実行しません。キャッシュへ保存するのも、その検証後のバイト列です。

## Sepolia

`experimental/sepolia/` は Core の回路、prover、verifier、integrity、authenticity を置き換えません。オンチェーンの `verifyProof` が true であることは、この verification key の下で Groth16 証明が受理されたことであり、成果物の SHA-256 完全性や ML-DSA-87 真正性がチェーン上で確認されたことにはなりません。

Sepolia はテストネットです。秘密鍵は `SEPOLIA_PRIVATE_KEY` からのみ読み、ソースやドキュメントへ書きません。

## 継続検査

検査は層ごとに分かれます。CodeQL が成功したことは、Groth16 の健全性、成果物の完全性、ML-DSA-87 の真正性、セレモニーの信頼を意味しません。

```text
CodeQL
  ↓
general application / workflow security

Dependency audit
  ↓
known vulnerable dependencies

Crypto security checks
  ↓
cryptographic API misuse / secret handling

ZKP integrity checks
  ↓
R1CS / zkey / verification-key binding

ML-DSA
  ↓
artifact authenticity

Groth16 verification
  ↓
proof validity
```

`.github/workflows/codeql.yml` は JavaScript / TypeScript と GitHub Actions workflow を、CodeQL の `security-extended` で見ます。SARIF の `security-severity` が 7.0 以上（High または Critical）の結果で失敗します。回路のコンパイル、zkey、verification key の生成はしません。

`.github/workflows/crypto-security.yml` は、チェックアウトしたツリーに対して既存の `npm run keys:check`、`npm run integrity`、`test:positive`、`test:negative`、`test:tamper`、`test:authenticity`、世代分離、local-tee、frozencore、`npm run sepolia:test` を実行します。build はしません。`keys:check` が protocol、曲線、`nPublic`、制約数 415、r1cs から zkey、zkey から verification key、manifest、baseline の対応を見ます。5 信号・制約数 1767 は `experimental/mini-0.2.0` の成果物です。同じ判定を workflow 用に複製していません。この workflow は `npm run build` を実行せず、Sepolia へのデプロイや状態を変えるトランザクションも実行しません。`SEPOLIA_PRIVATE_KEY` は使いません。

秘密の実値、PEM 秘密鍵、弱い暗号 API（MD5、SHA-1、DES、3DES、RC4、ECB、暗号パス上の `Math.random()`）は `scripts/security-observability.js` が見ます。識別子、空の `.env.example`、公開アドレス、deployment の transaction hash、プレースホルダ、テスト用の明示的な非秘密値は失敗条件にしていません。GitHub の secret scanning の代わりにはしません。

`.github/workflows/code-scan.yml` の Gitleaks は、push と pull request ではその範囲の commit を、schedule と `workflow_dispatch` では履歴全体を見ます。版は `8.24.3` です。`.gitleaks.toml` は既定ルールを拡張し、`generic-api-key` に allowlist を追加します。対象パスは `artifacts/manifest.json`、`artifacts/baseline.json`、`frozencore/dev/guest/manifest.json`、`frozencore/dev/statement/manifest.json` です。通す値は、そのパスにある小文字 64 桁の 16 進数です。これは公開成果物の SHA-256 で、フィールド名の `zkey` と `verification_key` に含まれる `key` が規則に掛かります。同じパスにある別の形の値、他のファイルにある 64 桁の 16 進数、PEM 秘密鍵は、これまでの規則の対象です。

`.github/workflows/ci.yml` は、`keys:check` のあとに `npm run build` を実行し、そのジョブが作り直した開発用セレモニーの内部整合を見ます。コミット済み鍵との一致は、build 前の `keys:check` と crypto-security workflow が担当します。

## このプロジェクトが保証しないもの

- 本番環境での利用に足る安全性
- マルチパーティセレモニー、またはトラップドアが廃棄されたこと
- `verify` の成功が ML-DSA-87 の成功でもあること
- SHA-256 検査が、manifest 一式の差し替えに対する外部の真正性になること
- TEE、ClaimsGate、AegisProof v2 の 30 フィールド claims
- 耐量子の証明方式への移行。ML-DSA-87 は成果物ダイジェストへの任意の署名です
- mainnet での検証
- 秘密がプロセス一覧や開発マシンのメモリから見えないこと。`commit --secret` は拒否し、`--secret-file` だけを受け付けます
- CodeQL の成功が、Groth16、SHA-256 完全性、ML-DSA-87、または開発用セレモニーの信頼を意味すること
