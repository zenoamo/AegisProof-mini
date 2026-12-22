# Architecture

AegisProof-mini は、Groth16 の証明と、その証明に使う回路成果物の検査を別の層として持っています。本番システムではなく、AegisProof v2 の Frozen Core でもありません。このリポジトリ内で FrozenCore と呼ぶものは、mini 0.2.0 と実験用 30 信号をスキーマごとに分ける証明基盤です。入口は `src/foundation.js` です。

## 証明の経路

リポジトリ直下の回路は `circuit/main.circom` です。private input は `secret`、public input は `commitment` です。制約は `commitment === Poseidon(secret)` で、manifest の制約数は 415 です。5 信号の回路は `experimental/mini-0.2.0/circuit/main.circom` で、制約数は 1767 です。ルートの検証器はその鍵を使いません。

```text
Input
↓
Poseidon commitment
↓
Minimal Circom circuit
↓
Groth16 proof
↓
publicSignals[commitment]
↓
Verifier
```

`src/prover/prove.js` は、完全性検査のあと `snarkjs.groth16.fullProve` で証明を作ります。witness ファイルは書きません。`secret` は証明封筒のフィールドにしません。

`src/verifier/verify.js` は、スキーマと完全性検査のあと `snarkjs.groth16.verify` を呼びます。`publicSignals` は長さ 1 の canonical な体元素文字列です。スキーマ名は `aegisproof-mini-public-signals-v1` です。5 信号、空、30 個の公開信号は拒否します。

曲線は BN254 です。snarkjs が証明オブジェクトと verification key に書く名前は `bn128`、manifest と証明封筒が書く名前は `bn254` です。

## 四つの質問

次の四つは、別の質問に答えます。

| 名前 | 見ているもの | 成功が意味すること |
| --- | --- | --- |
| Cryptographic proof | Groth16 / BN254 | 同梱の verification key の下で、公開 `commitment` に対する証明が受理された |
| Artifact integrity | SHA-256 manifest | 手元の wasm、r1cs、zkey、verification key、manifest が、記録されたハッシュと一致する |
| Artifact authenticity | ML-DSA-87 | `manifest.json` と `baseline.json` の信頼アンカーダイジェストが、呼び出し側の渡した公開鍵の署名と一致する |
| On-chain verification | Ethereum Sepolia | 同じ Groth16 検証を、テストネット上の Solidity verifier が実行した |

`prove` は `verify` を呼ばず、`verify` は証明を作りません。開発モードの `verify` は ML-DSA を呼びません。本番モードの `verify` は、外部から渡した公開鍵で manifest と baseline の署名を fail-closed で見ます。Sepolia のコントラクトは SHA-256 も ML-DSA-87 も実行しません。

## Integrity

```text
circuit/main.wasm
circuit/main.r1cs
circuit/mini.zkey
keys/verification_key.json
        ↓
artifacts/manifest.json          四つの SHA-256
        ↓
artifacts/manifest.sha256        manifest.json 自身の SHA-256
```

`src/integrity/check.js` は、`manifest.sha256`、manifest の version / protocol / curve / `ceremony.production === false` / 成果物名、各ファイルのハッシュ、記録があるときは path とサイズの順に見ます。不一致では `prove`、`verify`、`integrity`、`sign` を止めます。検査を外すフラグはありません。

`src/integrity/keys.js` の `checkArtifactBinding` は、そのあと `snarkjs.r1cs.info` と `snarkjs.zKey.exportVerificationKey` で、その時点の r1cs、zkey、verification key、manifest の対応を見ます。`checkKeyBinding` はそれに加え、`artifacts/baseline.json` と比べます。baseline はコミットされたスナップショットのアンカーで、ビルドは更新しません。`ci.yml` の `test:positive` は build のあとなので、baseline との一致ではなく `checkArtifactBinding` を使います。`crypto-security.yml` は build せず、同じ `keys:check` をコミット済みツリーに対して実行します。powers-of-tau に対する `zkey verify` は、ビルド中にそのファイルがあるときだけです。詳細は [KEY_MANAGEMENT.md](KEY_MANAGEMENT.md) です。

CodeQL（`.github/workflows/codeql.yml`）は JavaScript / TypeScript と GitHub Actions の一般的な検査です。Groth16 の受理、成果物の SHA-256、ML-DSA-87 の成否は見ません。その三層は既存の CLI とテストが担当し、crypto-security workflow がコミット済みツリーで繰り返します。役割の対応は [SECURITY.md](../SECURITY.md) にあります。

Poseidon commitment は、回路の中の `secret` のコミットメントです。wasm や zkey のハッシュではありません。

SHA-256 manifest は、ファイルのバイト列が記録と一致するかを見ます。Groth16 証明が受理されること自体は証明しません。manifest と対象ファイルをまとめて差し替えられる状況では、外部の信頼の根にもなりません。

## Authenticity

`src/authenticity/mldsa.js` は artifact authenticity layer です。CLI と本番モードの署名対象は `trustAnchorDigest(manifestBytes, baselineBytes)` です。コンテキストは既存の `aegisproof-mini/manifest-authenticity/v1` のままです。実装は `@noble/post-quantum` `0.7.1` の `ml_dsa87` です。詳細は [TRUST_ANCHOR.md](TRUST_ANCHOR.md) です。

このリポジトリは信頼する ML-DSA 公開鍵を同梱していません。どの鍵を信頼するかはツールの外です。ML-DSA-87 は証明方式の置換ではありません。

## Experimental Sepolia

```text
AegisProof-mini
↓
Solidity Groth16 verifier
↓
Ethereum Sepolia
```

`experimental/sepolia/scripts/export-verifier.js` は、直下の `circuit/mini.zkey` から書き出した検証鍵が `keys/verification_key.json` と一致し、`nPublic` が 1 であることを確認したあと、`Groth16Verifier.sol` を書き出します。実行するとデプロイ済みファイルを置き換えます。5 信号の書き出しは `experimental/mini-0.2.0/sepolia/scripts/export-verifier.js` で、`Groth16VerifierV2.sol` を書き、`Groth16Verifier.sol` のバイト列が変わっていれば停止します。

デプロイ記録の `AegisProofMiniSepolia` は、変更していない `Groth16Verifier.sol` を継承します。`publicSignalCount()` は 1 です。`experimental/sepolia/deployments/sepolia.json` の `publicSignalCount` も 1 です。この記録はチェーンを再照会した結果ではありません。

`AegisProofMiniStatement` は `Groth16VerifierV2` を継承し、公開順 commitment、nullifier、contextHash、policyId、epoch を受けます。`verifyAndConsume` は所有者の epoch と許可された policyId を要求し、`nullifierUsedBy[msg.sender][nullifier]` で使用済み nullifier を記録します。別アドレスは同じ nullifier を先取りできません。`msg.sender`、`chainId`、`address(this)` は証明の公開信号に入りません。無効な証明では nullifier を記録しません。この契約の公開ネットワークへのデプロイはしていません。

`AegisProofMiniSepolia.verifyProof` は view です。`verifyAndRecord` は `staticcall` 経由で `verifyProof` を呼び、証明が true のときだけ `lastCommitment`、`lastValid`、`lastSender` を更新します。不正な証明は false を返し、直前の記録を残します。replay nonce はありません。生成 verifier は assembly の `return` で呼び出し全体を終えるため、直接呼ぶと後続の記録が走りません。デプロイ済み bytecode は、ソースを直しても再デプロイするまで変わりません。

チェーンへ送るのは証明と公開信号です。`secret` はオンチェーンに送りません。1 信号のデプロイ済み契約が受け取る公開信号は `commitment` だけです。

この層は extension / experimental layer です。Core の回路、prover、verifier、integrity、authenticity、既存の zkey と verification key を置き換えません。埋め込まれた検証鍵は、開発用の単一貢献者セレモニーの鍵です。

## AegisProof v2 との境界

直下の mini の公開信号は 1 個です。5 信号は `experimental/mini-0.2.0` にあり、ルートの検証器は拒否します。AegisProof v2 の 30 フィールド claims structure は移植していません。その形の入力は mini の検証器が拒否します。v2 の `production.zkey`、WASM、R1CS はこのツリーに無く、使いません。実験用の 30 信号は別スキーマ `frozencore-public-signals-v1` で、mini の証明を含みません。仕様は [frozencore/SPEC.md](../frozencore/SPEC.md) です。

## モジュール

| 経路 | モジュール |
| --- | --- |
| 証明基盤 | `src/foundation.js` |
| 証明生成 | `src/prover/prove.js` |
| 検証 | `src/verifier/verify.js` |
| 完全性 | `src/integrity/check.js` |
| 真正性 | `src/authenticity/mldsa.js` |
| CLI | `src/cli/index.js` |
| 世代記述 | `src/generations/descriptors.js` |
| 実行キュー | `src/snark-runtime.js` |
| Sepolia | `experimental/sepolia/` |

## 実行モデル

`src/snark-runtime.js` は prove と verify のキューを分けます。同時実行数、キュー上限、タイムアウトは `configureSnarkRuntime` で変えられます。`shutdownSnarkRuntime` は新規投入を止め、待機中の仕事を拒否し、動作中の仕事の終了を待ちます。タイムアウトは呼び出し側へエラーを返しますが、すでに始まった snarkjs の計算そのものは止めません。Worker によるプロセス隔離は、成果物の読み込みと snarkjs の worker 寿命を別設計にする必要があるため、今回は入れていません。

世代固有の schema、公開信号、鍵パス、主体束縛の有無は `src/generations/descriptors.js` に集めます。`src/`、`experimental/mini-0.2.0/`、`frozencore/` を npm workspaces に分割する案は、検証鍵と回路成果物の取り違えリスクが大きく、既存の fail-closed 世代分離を先に保つ方が費用対効果が高いと判断しました。大容量の wasm、r1cs、zkey、verification key は、このスナップショットの再現のためにコミットしたままにします。powers-of-tau はビルド作業ディレクトリにだけ置き、リポジトリへは残しません。新しいバイナリは追加しません。

circom `2.2.3` の公式配布は linux/macos/windows の amd64 だけです。ARM64 では PATH 上の circom `2.2.3` を使います。公式 ARM64 バイナリは存在しないため、ダウンロード経路は追加していません。
