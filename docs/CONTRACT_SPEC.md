# ThesisVault（暫定名）鏈上結構與合約介面規格 — Booth MVP

| 項目 | 內容 |
|---|---|
| 版本 | v0.1（2026-11-27） |
| 讀者 | 合約工程師、後端、前端、UI/UX 設計師（§9 狀態對照表） |
| 配套文件 | [`PRD.md`](./PRD.md) |
| 網絡 | Arbitrum Sepolia（chainId 421614） |
| 語言 | Solidity ^0.8.24，OpenZeppelin v5 |
| 鏈下法律架構 | 傘型 SPV + 隔離單元；1 vault = 1 個隔離單元，1 unit（合約內稱 share）= 該單元的 1 份權益 |

---

## 1. 鏈的選擇：Arbitrum Sepolia

| 考量 | Arbitrum（EVM） | Sui（Move） |
|---|---|---|
| Vault 標準 | ERC-4626 / ERC-7540（異步申購贖回）/ ERC-3643（合規代幣）現成可用 | 無對應標準，需自行設計 |
| RWA 生態與敘事 | 已有代幣化貨幣基金和股票代幣部署在 Arbitrum 生態，對基金經理有說服力 | RWA 生態較少 |
| Email 登入 + 代付 gas | 需第三方（Privy / Dynamic + ERC-4337 paymaster），成熟 | 原生 zkLogin + Sponsored Transactions，體驗最好 |
| 工具 / 審計 / 人才 | 最多 | 較少 |
| 未來主網遷移 | 可直接移植到任何 EVM 鏈（含 Arbitrum Orbit 專屬鏈） | 只限 Sui |

**結論**：選 Arbitrum Sepolia。Sui 唯一明顯優勢是原生 email 登入與代付 gas，但 EVM 用 embedded wallet + paymaster 已能做到相同的展場體驗。若合約工程師主力是 Move，再重新評估。

---

## 2. 架構總覽

```mermaid
flowchart TB
  subgraph Chain["Arbitrum Sepolia"]
    USD["PlatformUSD (pUSD)"]
    FAU["Faucet"]
    FAC["VaultFactory"]
    V["ThemeVault（每個 vault 一個 clone）"]
    NAV["NavOracle"]
    CR["ComplianceRegistry"]
    FAU -->|mint| USD
    FAC -->|"EIP-1167 clone"| V
    V -->|"讀 NAV"| NAV
    V -->|"轉賬檢查"| CR
  end
  subgraph Backend["鏈下服務"]
    API["App API"]
    ENG["Portfolio Engine"]
    SIG["Compliance Signer（EIP-712）"]
    BOT["Settlement Bot（OPERATOR）"]
    REP["NAV Reporter"]
    IDX["Indexer"]
    MOCK["Mock Broker + 託管帳本"]
    MD["行情數據"]
  end
  ENG --> SIG
  SIG -->|"ApprovalVoucher"| FAC
  IDX -->|"監聽事件"| V
  BOT -->|"closeEpoch / settle"| V
  BOT --> MOCK
  MD --> REP
  MOCK --> REP
  REP -->|pushNav| NAV
```

### 2.1 角色

| 角色 | 持有者 | 對應 SPV 角色 | 權限 |
|---|---|---|---|
| `DEFAULT_ADMIN` | 平台多簽（測試網可用單一 EOA） | SPV 董事 | 設定其他角色、全局參數、升級 Factory 實作地址 |
| `COMPLIANCE_SIGNER` | 後端簽名服務 | 平台合規審批 | 簽發 `ApprovalVoucher`（部署許可）與 `FaucetVoucher` |
| `OPERATOR` | Settlement Bot | SPV 管理人（處理申購贖回） | 關閉 epoch、結算申購贖回、管理現金緩衝 |
| `NAV_REPORTER` | NAV Reporter 服務 | SPV 管理人（計算 NAV） | 推送 NAV |
| `GUARDIAN` | 平台 + 展位 Admin | — | 暫停 / 恢復 vault |
| `manager` | 每個 vault 的經理人地址 | Investment Manager / Advisor | Seed、提出成份 / 費率變更、claim 費用、開始清盤 |

---

## 3. 合約清單

| 合約 | 數量 | 標準 | 說明 |
|---|---|---|---|
| `PlatformUSD` | 1 | ERC-20 + ERC-2612 permit，6 位小數 | 測試網穩定幣 pUSD |
| `Faucet` | 1 | — | 每個用戶一次性領 1000 pUSD，需後端簽名防女巫 |
| `VaultFactory` | 1 | — | 驗證合規簽核後部署 vault、登記 ticker |
| `ThemeVault` | N | ERC-20 shares + ERC-7540 風格異步申購贖回 | 核心 vault（內含費用邏輯與 timelock） |
| `NavOracle` | 1 | — | 每個 vault 的鏈下資產估值 |
| `ComplianceRegistry` | 1 | — | 投資人分級與轉賬檢查（MVP 全部放行） |

> 費用與 timelock 邏輯內嵌在 `ThemeVault`，避免跨合約調用增加複雜度。如工程師偏好模組化，可拆出 `FeeModule`，介面不變。

---

## 4. 合約介面

### 4.1 PlatformUSD

```solidity
interface IPlatformUSD is IERC20, IERC20Permit {
    function decimals() external pure returns (uint8); // 6
    function mint(address to, uint256 amount) external; // only MINTER (Faucet, Admin)
}
```

### 4.2 Faucet

```solidity
interface IFaucet {
    struct FaucetVoucher {
        address recipient;
        uint256 amount;      // 1000e6
        bytes32 userIdHash;  // keccak256(後端用戶 ID)，同一用戶只能領一次
        uint256 deadline;
    }

    event Claimed(address indexed recipient, bytes32 indexed userIdHash, uint256 amount);

    error AlreadyClaimed();
    error VoucherExpired();
    error InvalidSignature();

    function claim(FaucetVoucher calldata v, bytes calldata sig) external;
    function hasClaimed(bytes32 userIdHash) external view returns (bool);
}
```

### 4.3 VaultFactory

```solidity
interface IVaultFactory {
    struct VaultParams {
        string  name;              // "AI Security Leaders"
        string  symbol;            // "qSEC"，3–6 大寫字母，全局唯一
        address manager;
        uint8   productType;       // 0 = ETF-style（perfFeeBps 必須為 0），1 = HF/PE（之後開放）
        uint16  mgmtFeeBps;        // 0–250
        uint16  perfFeeBps;        // 0–2500；ETF-style 必須為 0
        uint8   minInvestorTier;   // ComplianceRegistry.Tier
        uint32  timelockSeconds;   // 測試網 60，正式 ≥ 172800
        uint256 minSeedAssets;     // ≥ 100e6
        bytes32 cellId;            // 傘型 SPV 下的隔離單元編號；測試網為 "TESTNET-CELL-xxx"
        string  termsUri;          // 認購條款 URI；測試網為 indicative 版本
    }

    struct Composition {
        bytes32 hash;              // keccak256(成份 JSON 的規範化字串)
        string  uri;               // ipfs://... 或 https://api.../compositions/{id}
    }

    struct ApprovalVoucher {
        bytes32 paramsHash;        // keccak256(abi.encode(VaultParams))
        bytes32 compositionHash;
        bytes32 complianceReportHash; // 規則引擎報告的 hash，可追溯
        uint256 deadline;
    }

    event VaultCreated(
        address indexed vault,
        address indexed manager,
        bytes32 indexed cellId,
        string  symbol,
        bytes32 compositionHash,
        string  compositionUri,
        bytes32 complianceReportHash
    );

    error SymbolTaken();
    error CellIdTaken();
    error InvalidParams();
    error VoucherExpired();
    error InvalidSignature();

    function createVault(
        VaultParams calldata p,
        Composition calldata c,
        ApprovalVoucher calldata v,
        bytes calldata sig
    ) external returns (address vault);

    function isSymbolAvailable(string calldata symbol) external view returns (bool);
    function vaultBySymbol(string calldata symbol) external view returns (address);
    function allVaults(uint256 offset, uint256 limit) external view returns (address[] memory);
}
```

**合規關卡上鏈**：`createVault` 必須帶 `COMPLIANCE_SIGNER` 簽發的 `ApprovalVoucher`。後端只會為通過規則引擎檢查（無紅色項）的組合簽發，等同於把 PRD 中「Analyst → Compliance → Manager」三關中的 Compliance 關卡寫進鏈上。

### 4.4 ThemeVault

#### 4.4.1 狀態

```solidity
enum VaultState { Seeding, Live, Paused, WindingDown, Closed }
```

```mermaid
stateDiagram-v2
  [*] --> Seeding: createVault
  Seeding --> Live: seed() 達到 minSeedAssets
  Live --> Paused: GUARDIAN pause
  Paused --> Live: GUARDIAN unpause
  Live --> WindingDown: manager / ADMIN 開始清盤
  WindingDown --> Closed: 所有 shares 已贖回
  Closed --> [*]
```

| 狀態 | 允許的操作 |
|---|---|
| Seeding | 只有 manager 可 `seed` |
| Live | 申購、贖回、成份 / 費率變更、費用 claim |
| Paused | 只可 claim 已結算的申購 / 贖回；新請求被拒絕 |
| WindingDown | 只可贖回；Bot 賣出全部持倉後結算 |
| Closed | 只讀 |

#### 4.4.2 Epoch 結算模型

申購和贖回請求先進入**當前 epoch**，由 Bot 在結算窗口按當期 NAV 一次過結算：

```mermaid
sequenceDiagram
  participant I as 投資人
  participant V as ThemeVault
  participant B as Settlement Bot
  participant K as Mock Broker / 託管
  participant O as NavOracle
  I->>V: requestDeposit(assets)
  Note over V: pUSD 轉入 vault，計入 pendingDeposits[epoch]
  V-->>B: DepositRequested
  B->>V: closeEpoch()（epoch N 停止接收，新請求進 N+1）
  B->>K: 按淨申購額買入（淨贖回則賣出）
  K-->>B: 成交回報 + 最新持倉
  B->>O: pushNav(vault, securitiesValue, holdingsHash)
  B->>V: settleEpoch(N)
  Note over V: 按 NAV 計算 shares / assets，請求變為 Claimable
  I->>V: claimDeposit()（前端可在下次互動時自動代 claim）
```

- **正式環境**：每個美股交易日一個 epoch，截止時間 16:00 ET，T+1 結算。
- **測試網**：由 Admin 手動觸發（S13「結算當前 Epoch」），或每 2 分鐘自動。
- 同一 epoch 內的申購與贖回先**內部對沖**，只有淨額需要鏈下買賣。

#### 4.4.3 NAV 計算

```
totalAssets = securitiesValue（NavOracle）
            + idleCash（vault 內 pUSD，不含 pending 申購與待 claim 贖回款）
            − accruedFees（未結晶的管理費 / 表現費）

navPerShare = totalAssets / totalSupply   （18 位精度）
```

- Seed 時 NAV 固定為 **1.00 pUSD/share**，直接 mint，不需等 epoch（鏈下 Bot 隨後按 seed 金額買入）。
- `pendingDeposits` 的 pUSD 雖在 vault 內，但**不計入 NAV**，避免稀釋現有持有人。

#### 4.4.4 介面

```solidity
interface IThemeVault is IERC20Metadata {
    // ---------- 事件 ----------
    event Seeded(address indexed manager, uint256 assets, uint256 shares);
    event StateChanged(VaultState from, VaultState to);

    event DepositRequested(address indexed controller, uint256 indexed epoch, uint256 assets);
    event DepositCancelled(address indexed controller, uint256 indexed epoch, uint256 assets);
    event DepositClaimed(address indexed controller, uint256 indexed epoch, uint256 shares);

    event RedeemRequested(address indexed controller, uint256 indexed epoch, uint256 shares);
    event RedeemClaimed(address indexed controller, uint256 indexed epoch, uint256 assets);

    event EpochClosed(uint256 indexed epoch, uint256 totalDepositAssets, uint256 totalRedeemShares);
    event EpochSettled(uint256 indexed epoch, uint256 navPerShare, uint256 sharesMinted, uint256 assetsPaid);

    event CompositionProposed(uint256 indexed version, bytes32 hash, string uri, uint64 validAt);
    event CompositionAccepted(uint256 indexed version, bytes32 hash, string uri);
    event CompositionRevoked(uint256 indexed version);

    event FeesProposed(uint16 mgmtFeeBps, uint16 perfFeeBps, uint64 validAt);
    event FeesAccepted(uint16 mgmtFeeBps, uint16 perfFeeBps);

    event FeesAccrued(uint256 mgmtFeeShares, uint256 perfFeeShares, uint256 newHighWaterMark);
    event FeesClaimed(address indexed to, uint256 shares);

    // ---------- Manager ----------
    function seed(uint256 assets) external;                                  // Seeding → Live
    function proposeComposition(bytes32 hash, string calldata uri, ApprovalVoucher calldata v, bytes calldata sig) external;
    function acceptComposition() external;                                   // 任何人可在 validAt 後執行
    function revokeComposition() external;                                   // manager 或 GUARDIAN
    function proposeFees(uint16 mgmtFeeBps, uint16 perfFeeBps) external;     // 降費即時生效，加費需 timelock；ETF-style 的 perfFeeBps 只能是 0
    function acceptFees() external;
    function claimFees() external;                                           // manager 與平台各自 claim
    function startWindDown() external;

    // ---------- 投資人 ----------
    function requestDeposit(uint256 assets, address controller) external returns (uint256 epoch);
    function cancelDeposit() external;                                       // 僅限當前未關閉的 epoch
    function claimDeposit(address controller) external returns (uint256 shares);

    function requestRedeem(uint256 shares, address controller) external returns (uint256 epoch);
    function claimRedeem(address controller) external returns (uint256 assets);

    // ---------- Operator / Guardian ----------
    function closeEpoch() external;                                          // OPERATOR
    function settleEpoch(uint256 epoch) external;                            // OPERATOR，讀 NavOracle
    function withdrawForInvestment(uint256 assets) external;                 // OPERATOR，pUSD 轉到託管地址
    function returnFromInvestment(uint256 assets) external;                  // OPERATOR，賣出後轉回
    function pause() external;                                               // GUARDIAN
    function unpause() external;                                             // GUARDIAN

    // ---------- 前端讀取 ----------
    struct VaultInfo {
        VaultState state;
        address manager;
        uint256 navPerShare;
        uint256 totalAssets;
        uint256 totalSupply;
        uint256 idleCash;
        uint256 currentEpoch;
        uint64  lastSettledAt;
        uint16  mgmtFeeBps;
        uint16  perfFeeBps;
        uint256 highWaterMark;
        bytes32 compositionHash;
        string  compositionUri;
        uint256 compositionVersion;
        uint32  timelockSeconds;
        bytes32 cellId;
        string  termsUri;
    }

    struct PendingChange {
        bool    exists;
        bytes32 compositionHash;
        string  compositionUri;
        uint64  validAt;
    }

    struct UserPosition {
        uint256 shares;
        uint256 pendingDepositAssets;
        uint256 pendingDepositEpoch;
        uint256 claimableShares;
        uint256 pendingRedeemShares;
        uint256 pendingRedeemEpoch;
        uint256 claimableAssets;
    }

    function vaultInfo() external view returns (VaultInfo memory);
    function pendingComposition() external view returns (PendingChange memory);
    function positionOf(address user) external view returns (UserPosition memory);
    function previewDepositAtCurrentNav(uint256 assets) external view returns (uint256 shares); // 僅估算
}
```

**錯誤**：

```solidity
error WrongState(VaultState expected, VaultState actual);
error BelowMinimum();          // 申購 < 10 pUSD 或 seed < minSeedAssets
error NothingToClaim();
error EpochNotClosed();
error EpochAlreadySettled();
error NavStale();              // NavOracle 數據超過 maxStaleness
error TimelockNotElapsed();
error NoPendingChange();
error NotEligible();           // ComplianceRegistry 拒絕
error SeedLocked();            // manager 的 seed shares 鎖定期內不可贖回
```

### 4.5 NavOracle

```solidity
interface INavOracle {
    struct NavReport {
        uint256 securitiesValue;   // pUSD 計價，6 位小數
        bytes32 holdingsHash;      // keccak256(託管持倉明細)，供審計 / 證明
        uint64  asOf;              // 估值時間（收市時間）
        uint64  reportedAt;
    }

    event NavPushed(address indexed vault, uint256 securitiesValue, bytes32 holdingsHash, uint64 asOf);

    error DeviationTooLarge();     // 單次變動 > maxDeviationBps，需要 ADMIN 確認

    function pushNav(address vault, uint256 securitiesValue, bytes32 holdingsHash, uint64 asOf) external; // NAV_REPORTER
    function latest(address vault) external view returns (NavReport memory);
    function isStale(address vault) external view returns (bool);
}
```

### 4.6 ComplianceRegistry

```solidity
interface IComplianceRegistry {
    enum Tier { None, Open, Qualified, Professional }

    event TierSet(address indexed account, Tier tier);

    function setTier(address account, Tier tier) external;  // ADMIN / COMPLIANCE_SIGNER
    function tierOf(address account) external view returns (Tier);
    function canHold(address vault, address account) external view returns (bool);
}
```

- `ThemeVault` 在 `requestDeposit` 與 share 轉賬（`_update` hook）時調用 `canHold`。
- **MVP**：`defaultTier = Open`，所有 vault 的 `minInvestorTier = Open`，等同全部放行，但介面與檢查路徑已經存在，正式環境只需改配置。
- **正式環境**：私人 SPV 一般只向專業投資人發售，vault 預設 `minInvestorTier = Professional`；units 的轉賬同樣受限，確保 SPV 權益只在合資格投資人之間流轉。

---

## 5. 參數

| 參數 | 測試網（Booth） | 正式環境建議 |
|---|---|---|
| Faucet 金額 | 1000 pUSD / 用戶 | — |
| 最低 seed | 100 pUSD | 視法律架構 |
| 最低申購 | 10 pUSD | 視投資人分級 |
| 預設投資人資格 | Open | Professional |
| NAV 交叉驗證閾值 | 0.5%（IBKR vs Webull 收市價） | 0.5% |
| Epoch 長度 | 手動或每 2 分鐘 | 每交易日，16:00 ET 截止 |
| Timelock | 60 秒 | ≥ 48 小時 |
| NAV `maxStaleness` | 1 小時 | 4 天（覆蓋週末與假期） |
| NAV `maxDeviationBps` | 3000（30%，容許情景演示） | 1500 |
| 現金緩衝目標 | 5% | 5–10% |
| Seed 鎖定期 | 0 | 90 天 |
| 管理費上限 | 2.5% | 2.5% |
| 表現費上限 | ETF-style 0%；HF/PE 25% | ETF-style 0%；HF/PE 25% |
| 表現費結晶週期 | 每次 settle（方便演示） | 每季 |

---

## 6. 費用計算

### 6.1 管理費（按秒計提，以增發 shares 支付）

```
r  = mgmtFeeBps / 10000 × Δt / 365 days
feeShares = totalSupply × r / (1 − r)
```

在每次 `settleEpoch`、`claimFees` 前先調用內部 `_accrueFees()`。

### 6.2 表現費（vault 層級高水位，僅 HF/PE 類產品；ETF-style 不收）

```
若 navPerShare（扣管理費後）> highWaterMark：
  gain       = (navPerShare − highWaterMark) × totalSupply
  feeAssets  = gain × perfFeeBps / 10000
  feeShares  = feeAssets × totalSupply / (totalAssets − feeAssets)
  highWaterMark = 新的 navPerShare（扣表現費後）
```

### 6.3 分成

| 費用 | 經理人 | 平台 |
|---|---|---|
| 管理費 | 75% | 25% |
| 表現費 | 80% | 20% |

分成比例為全局參數（`DEFAULT_ADMIN` 可調），待商業確認（PRD §11）。費用 shares 記賬於 vault 內，經理人與平台金庫各自 `claimFees()` 領取。

---

## 7. 鏈下服務介面（App API，供前端）

| Method | Path | 用途 | 對應頁面 |
|---|---|---|---|
| — | Privy（前端 SDK） | Email / Google / 錢包登入，Privy 建立嵌入式錢包；後端用 `verifyAuthToken` 驗證 Privy JWT，不自建 OTP | S01 |
| POST | `/faucet/voucher` | 驗證 Privy JWT 後，以 Privy `userId` 去重簽發 FaucetVoucher（`userIdHash = keccak256(userId)`），並打少量測試 ETH 作 gas | S01 |
| GET | `/themes` | 預設主題列表 | S03 |
| POST | `/drafts` | 建立草稿（thesis 問答答案） | S04 |
| POST | `/drafts/:id/construct` | 執行構建，**SSE 串流**返回每一步結果（漏斗數字、入選 / 剔除理由） | S05 |
| PATCH | `/drafts/:id/portfolio` | 微調後重算權重與規則檢查 | S06 |
| GET | `/drafts/:id/analytics?years=3` | 回測、數據卡、分佈、重疊度、容量 | S07 |
| POST | `/drafts/:id/compliance` | 規則引擎檢查，返回紅 / 黃 / 綠清單與報告 hash | S08 |
| POST | `/drafts/:id/approval` | 無紅色項時簽發 ApprovalVoucher，返回 VaultParams、Composition、voucher、sig | S08 → S09 |
| GET | `/drafts/:id/paper-track` | Paper Tracking 曲線 | S10、S12、郵件 |
| GET | `/vaults`、`/vaults/:address` | 列表與詳情（indexer 數據 + 鏈上讀取） | S10、S14 |
| GET | `/vaults/:address/nav-history` | NAV 歷史 | S10 |
| GET | `/me/portfolio` | 持倉與待處理請求 | S11 |
| PUT | `/me/email-preferences` | 訂閱、頻率、退訂 | 郵件 |
| POST | `/admin/epochs/settle` | 觸發 Bot 結算（Admin） | S13 |
| POST | `/admin/market-scenario` | 切換情景行情（Admin） | S13 |

**成份 JSON 格式**（`compositionUri` 指向此文件，`compositionHash` 為其規範化字串的 keccak256）：

```json
{
  "version": 1,
  "vaultSymbol": "qSEC",
  "methodology": { "weighting": "modified_cap", "holdings": 25, "rebalance": "quarterly", "singleCapBps": 1000 },
  "holdings": [
    { "ticker": "XXXX", "exchange": "NASDAQ", "weightBps": 850, "segment": "identity", "tier": "pure_play" }
  ],
  "complianceReportHash": "0x...",
  "createdAt": "2026-12-08T10:00:00Z"
}
```

---

## 8. 測試網的模擬部分

| 環節 | 正式環境 | 測試網做法 |
|---|---|---|
| 設立 | 在傘型 SPV 下開立隔離單元、券商子帳戶、認購條款 | `cellId` 自動生成 `TESTNET-CELL-xxx`，`termsUri` 指向系統生成的 indicative 認購條款 |
| 買賣股票 | SPV 在券商的帳戶（如 IBKR / Webull）按經理人指令下單 | Mock Broker：按 Webull 延遲報價即時成交，記錄在託管帳本資料庫 |
| 託管證明 | 券商 / 託管結單 attestation | `holdingsHash` 由 Mock 託管帳本計算 |
| NAV | SPV 管理人按收市價 + 券商持倉計算 | NAV Reporter 用 IBKR 收市價計算並推送（與郵件 Paper Tracking 同源） |
| pUSD 出入金 | 真實穩定幣，經 SPV 管理人與 SPV 銀行 / 券商帳戶兌換 | `withdrawForInvestment` 轉到平台託管地址，`returnFromInvestment` 轉回 |
| 合規簽核 | 規則引擎 + 平台合規人工覆核 | 規則引擎自動簽發 |

### 8.1 NAV Reporter 的數據來源

```mermaid
flowchart LR
  IB["IBKR 收市價<br/>（主要）"] --> CMP{"差異 ≤ 0.5%？"}
  WB["Webull 收市價<br/>（交叉驗證）"] --> CMP
  LED["託管帳本持倉<br/>（測試網為 Mock）"] --> CALC
  CMP -- 是 --> CALC["計算 securitiesValue<br/>+ holdingsHash"]
  CMP -- 否 --> ALERT["暫停推送，通知人工確認"]
  CALC --> PUSH["NavOracle.pushNav()"]
```

| 數據 | 來源 | 用途 |
|---|---|---|
| 歷史日線 ≥ 5 年 | Algogene | 回測、Paper Tracking 起點（鏈下，不上鏈） |
| 每日收市價 | IBKR（主要）、Webull（交叉驗證） | NAV、Paper Tracking 每日更新 |
| 延遲報價 | Webull（主要）、IBKR（後備） | Mock Broker 成交價、Vault 頁顯示 |

- 正式環境中，如果 SPV 的券商帳戶開在 IBKR，NAV 的價格與持倉同源，SPV 管理人可直接用券商日結單對帳。
- 對外展示行情（Vault 頁、大屏、郵件）需先取得供應商的再分發授權，詳見 PRD §9.1。

---

## 9. 事件 → UI 狀態對照（給設計師）

| 鏈上事件 / 狀態 | UI 顯示 | 頁面 |
|---|---|---|
| `VaultCreated` | 「Vault 已建立，等待 Seed」 | S09 步驟 ② 完成 |
| `Seeded` + `StateChanged(Seeding→Live)` | 狀態徽章 **Live**，慶祝動畫 | S09 → S10 |
| `DepositRequested` | 持倉卡片：**Pending** 黃色，「等待下一個結算窗口」 | S10、S11 |
| `EpochClosed` | **Processing**，「正在執行買入」 | S10、S11 |
| `EpochSettled` | **Claimable**（前端自動代 claim 時可略過，直接到 Settled） | S11 |
| `DepositClaimed` | **Settled** 綠色，顯示 shares 與成交 NAV | S11 |
| `RedeemRequested` → `RedeemClaimed` | 同上流程，結算後 pUSD 餘額增加 | S11 |
| `CompositionProposed` | Vault 頁頂部橫幅：「成份將於 mm:ss 後變更」+ 變更明細 + 「現在贖回」按鈕 | S10、S12 |
| `CompositionAccepted` | 持股表更新，「最近變更」記錄 | S10 |
| `FeesProposed`（加費） | 同 timelock 橫幅 | S10 |
| `StateChanged(→Paused)` | 灰色徽章 **Paused**，申購按鈕禁用並說明原因 | S10 |
| `NavStale` 錯誤 | 「價格更新中，請稍後再試」 | S10 |
| `FeesAccrued` | 經理人 Dashboard 的「可領取費用」增加 | S12 |
| `NavPushed` | NAV 數字與走勢圖更新 | S10、S14 |

---

## 10. 待合約工程師確認

1. 採用 epoch 批量結算模型，還是逐筆 ERC-7540 request（建議 epoch，Bot 與鏈下對帳更簡單）。
2. 費用邏輯內嵌 vault，還是拆 `FeeModule`。
3. `ThemeVault` 是否需要可升級（建議 MVP 不可升級，Factory 可更換實作地址）。
4. 前端自動代 claim：由 Bot 在 `settleEpoch` 後批量 `claimDeposit(controller)`，還是用戶下次互動時打包。
5. Embedded wallet 與 paymaster 供應商選型（影響批量交易：approve + createVault + seed 合併為一次確認）。
