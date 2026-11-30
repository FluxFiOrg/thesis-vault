# CyphaLab ThesisVault — backend 一頁說明

Booth demo。鏈是 **Arbitrum Sepolia（chainId 421614）**。測試幣 **pUSD，6 位小數**。完整介面在 `docs/CONTRACT_SPEC.md`；這頁只講接上原型的最小範圍。

## 先看什麼

1. 打開 Netlify 上的原型，點 **Log in**。新用戶餘額是 0，先到 **Deposit** 按 **Simulate deposit** 入金，再走一遍：Vaults under management → Launch a new vault（Portfolio → Terms → Launch）→ 左下角切到 Sara → 在 **Earn** 選 vault → Invest（簽名後立即成交）→ Redeem。Staff ops 的 **Settle epoch** 只用來推進 NAV。
2. 左側 **Activity** 頁：「Your transactions」是用戶看到的交易紀錄；「All chain events」列出每一步對應的合約事件，名稱和參數跟 `CONTRACT_SPEC.md` 一致。
3. 程式碼在 `prototype/index.html`。所有鏈上動作都經過 `const chain = { ... }`（搜尋 `chain adapter`）。把每個函數的函式體換成 `viem` 的 `writeContract` / `readContract`，UI 不用改。

狀態目前存在瀏覽器 `localStorage`（key `thesisvault_proto_v5`），每個人看到的是自己的資料。接上合約後，餘額、份額、請求狀態改從鏈上讀。

## 前端會呼叫的函數

| `chain.*` | 合約 | 行為 |
|---|---|---|
| `deposit` | `Cashier.deposit` | 帳戶地址收到 USDC 後，1:1 換成 pUSD（見下「充值與提款」） |
| `withdraw` | `Cashier.withdraw` | 用戶簽名，pUSD 1:1 換回 USDC，轉到用戶填的 Arbitrum 地址 |
| `transfer` | `PlatformUSD.transfer` | 站內轉帳：pUSD 轉給另一個 ThesisVault 用戶，即時、無手續費 |
| `createVault` | `VaultFactory.createVault` | 部署 vault，狀態 `Seeding` |
| `approve` | `PlatformUSD.approve` | seed / 申購前授權 |
| `seed` | `ThemeVault.seed` | 經理人入金，NAV 固定 1.00，`Seeding → Live`，立即 mint shares |
| `requestDeposit` | `ThemeVault.requestDeposit` | 用戶簽名，pUSD 進入 vault |
| `requestRedeem` | `ThemeVault.requestRedeem` | 用戶簽名，鎖定 shares |
| `processNow` | keeper 呼叫 `ThemeVault.settleRequest(id)` | 用最新 NAV 立即成交（見下） |
| `claimFees` | `ThemeVault.claimFees` | 經理人領自己那份費用 shares |

申購 / 贖回**簽名後立即處理，不等 epoch**。UI 是三步：**Confirm in wallet → Investing → Invested**（贖回同理），並顯示 Reference ID（tx hash）。

- Confirm in wallet = 用戶在 Privy 錢包簽 `requestDeposit` / `requestRedeem`
- Investing = 交易上鏈後，keeper 監聽 `DepositRequested` / `RedeemRequested`，馬上用 oracle 最新 NAV 呼叫 `settleRequest(id)`（`OPERATOR`）
- Invested = `settleRequest` 完成：mint shares 或付出 pUSD，claim 一併完成

目標是簽名到成交幾秒內。NAV 過期（`NavStale`）時 `settleRequest` 應 revert，keeper 重試；前端停在 Investing。鏈下的股票買賣仍按淨額在下個交易時段執行，用 vault 的 5% 現金緩衝承接即時贖回。

## 建 vault：Portfolio 步驟

兩種來源，切換按鈕在 Portfolio / Terms / Launch 那一列：

- **Bring your portfolio**：選市場和股票（預設 10 列）→ OK → 設權重 → Ready → 規則檢查與回測
- **AI template**：選主題、持股數、加權方式、產業鏈比例 → Build portfolio → 調整權重 → Ready → 規則檢查與回測

權重以 **0.1%** 為單位（每按一次 −/+ 只改那一列），總和要等於 100.0%（容差 ±0.05）才能按 Ready。上鏈前建議轉成 bps 整數（0.1% = 10 bps，總和 10000）。

Ready 之後跑這些規則（`rules()`）：

| 規則 | 條件 |
|---|---|
| Weights sum to 100% | 總和 100.0% |
| Single holding ≤ 10% | 單一持股上限 |
| At least 10 holdings | 至少 10 檔 |
| Every holding ADV ≥ $5M | 日均成交額 |
| Market cap ≥ $0.5B | 市值下限 |
| Segment cap ≤ 40% | 同一細分產業上限 |
| All tickers in sample dataset | 不認得的代號算不通過 |
| UCITS-style 5/10/40 | 僅提示，不擋 |

原型裡規則逐條出現、回測先顯示 skeleton 再畫線，這些**只是前端動畫**。數字是在瀏覽器裡即時算好的：用內建的樣本數據集，回測用確定性的模擬價格。正式版要在後端用同一套規則重算一次，通過才簽 `ApprovalVoucher`，不能只信前端結果。回測在 demo 階段可以維持模擬。

## 充值與提款（參考 NEAR 的 Receive / Send）

用戶錢包一開始是 0，沒有 faucet。

- **Deposit**：選 Token（USDC）和 Network（Arbitrum，或「From another ThesisVault user」）。頁面顯示用戶的帳戶地址（Privy 嵌入式錢包）、QR code 和複製按鈕。後端監聽 USDC 對這個地址的 `Transfer` 事件，到帳後替用戶呼叫 `Cashier.deposit`（gas 由 paymaster 代付），pUSD 1:1 入帳。原型用 **Simulate deposit** 模擬到帳。
- **Withdraw**：選 Token、Network、Recipient（輸入 0x 地址，或從最近用過的地址選），輸入金額，按鈕依序顯示 Select recipient / Enter amount / Not enough pUSD / Withdraw X USDC。Network 選站內時改成 pUSD 轉給另一個用戶（`PlatformUSD.transfer`）。
- Ethereum、Base、Solana 在選單裡標 Soon，目前只開 Arbitrum。

## Home 頁的數據

Home 只做摘要：總資產、累計盈虧、歷史資產曲線（階梯線，橫軸用實際日期，從第一次入金的前一天開始）、資產分佈（Cash / Earn / Vaults under management / Pending）。明細看 Earn、Vaults under management、Activity。

- 總資產 = pUSD 餘額 + Σ（持有 shares × NAV）+ 處理中的申購
- 累計盈虧 = 總資產 − 淨入金；淨入金 = 充值 − 提款 + 站內收款 − 站內轉出
- 歷史曲線：每個 epoch 一個點，記總資產和淨入金。原型存在 `user.hist`；正式版由 indexer 從 `Cashier`、`PlatformUSD.Transfer`、`EpochSettled`（NAV）事件重建，提供 `GET /users/:addr/history?period=1W|1M|All`

## 結算不在前端

每天收盤（Staff ops 的 **Settle epoch**）是一條後端操作（`OPERATOR`），負責計費和推 NAV：

1. 每個 Live vault：`closeEpoch()`（該 epoch 停收，新請求進下一 epoch）
2. `NavOracle.pushNav(vault, securitiesValue, holdingsHash, asOf)`
3. `ThemeVault.settleEpoch(epoch)`（計提管理費、更新 high-water mark；萬一有未處理的請求也在這裡補結）

同一 epoch 的申購與贖回先內部對沖，只有淨額需要鏈下買賣。Demo 可以不接券商：`securitiesValue` 用腳本按持倉權重推一個價格即可，但 **push 的是證券市值，NAV 由合約算**。

```
totalAssets = securitiesValue + idleCash − accruedFees
navPerShare = totalAssets / totalSupply
```

`idleCash` 不含 pending 申購與待 claim 贖回款。

## 費用：ETF 類型只收管理費

目前所有 vault 都是 **ETF-style**，`perfFeeBps = 0`。表現費的欄位和計算保留，留給之後的 hedge fund / PE 類產品。

- `VaultParams` 加 `uint8 productType`：`0 = ETF`（`perfFeeBps` 必須是 0，否則 `createVault` revert），`1 = HF/PE`（之後開放）
- 管理費在 `settleEpoch` 裡先計提，用增發 shares 支付，不轉 pUSD：`feeShares = supply × r / (1 − r)`，`r = mgmtFeeBps/1e4 × Δt/365d`。分成 **經理 75 / 平台 25**。上限 250 bps
- 表現費（之後才用）：NAV 超過 high-water mark 才收，分成 80 / 20，上限 2500 bps

## 登入：Privy

- 沒有 App ID：顯示 demo 登入，按 **Log in** 直接進入，左下角有 **Log out**。
- 有 App ID：改 `index.html` 的 `PRIVY_APP_ID_DEFAULT` 後重新部署；或在網址後面加一次 `?privy=<APP_ID>`（此瀏覽器會記住，`?privy=off` 清除）。本地 `file://` 一律用 demo 登入。

Privy dashboard 要設定：

- **Allowed origins**：加 Netlify 網域（例如 `https://xxx.netlify.app`）和本地測試用的 `http://localhost:8766`
- 登入方式：Email、Google、Wallet
- 嵌入式錢包：EVM，`createOnLogin: users-without-wallets`，鏈 Arbitrum Sepolia

前端拿到的東西：

| 值 | 來源 | 用途 |
|---|---|---|
| `AUTH.addr` | Privy 嵌入式錢包地址 | Deposit 頁顯示的充值地址；合約裡的 `manager` / `controller` |
| `await AUTH.api.getProvider()` | EIP-1193 provider | `createWalletClient({ chain: arbitrumSepolia, transport: custom(provider) })` |
| `await AUTH.api.getAccessToken()` | Privy JWT | 呼叫 App API 時放 `Authorization: Bearer` |

後端要做：

1. 用 `@privy-io/server-auth` 的 `verifyAuthToken` 驗證 JWT，取 `userId`。地址從 Privy 用戶資料讀，不要信前端傳來的。
2. 監聽每個用戶地址收到的 USDC，到帳後代為呼叫 `Cashier.deposit`。
3. Gas：嵌入式錢包沒有 Arbitrum Sepolia ETH，用 Privy smart wallet + paymaster 代付。

打包檔都放在 `prototype/`，`index.html` 本身不用 build。原始碼和指令都在 `build/`（先 `npm install`）：

| 產出 | 原始碼 | 指令 |
|---|---|---|
| `prototype/privy.bundle.js` | `build/entry.js`（Privy 登入設定） | `npm run build` |
| `prototype/qr.bundle.js` | `build/qr-entry.js`（Deposit 頁的 QR code） | `npm run qr` |
| `prototype/backend.html` | `docs/BACKEND.md`（這一頁） | `npm run docs` |

部署到 Netlify 時，整個 `prototype/` 資料夾都要上傳，三個產出檔缺一不可。

## 部署時前端要拿到的

`PlatformUSD`、`Faucet`、`VaultFactory`、`ThemeVault` implementation、`NavOracle` 的地址與 ABI。`ThemeVault` 用 EIP-1167 clone。

`createVault` 的 `VaultParams` 至少帶：`name`、`symbol`（3–6 大寫、全局唯一）、`manager`、`productType`、`mgmtFeeBps`、`perfFeeBps`、`minSeedAssets`（≥ 100e6）、`cellId`、`termsUri`。成份只上鏈 `compositionHash = keccak256(規範化 JSON)`，JSON 本體放鏈下 URI。規範化：按 ticker 排序，權重用 bps 整數，例如 `[["CRWD",1020],["OKTA",990],…]`。原型目前按畫面順序算 hash，接合約時要改成這個規則，不然同一組持股會得到不同的 hash。

## Demo 可以先不做

- Email 行銷名單同步（Privy 已拿到 email，之後再接）
- `ApprovalVoucher`：用一把測試用 `COMPLIANCE_SIGNER` 對任何通過的組合簽名即可
- `ComplianceRegistry`：`canHold` 全部回 true
- 真行情、真券商、timelock（測試網 60 秒）、持倉披露分級

## 請對一下的數字

pUSD 與 `securitiesValue` 用 **6 位小數**；share 與 `navPerShare` 用 **18 位**。Seed 最低 100 pUSD，單筆申購最低 10 pUSD。NAV 過期（`NavStale`）或單次跳動超過 `maxDeviationBps` 時 `settleEpoch` 應 revert，不要靜默用舊值。
