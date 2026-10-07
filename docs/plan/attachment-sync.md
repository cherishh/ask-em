# Attachment Sync — Design Rationale

> 这是设计 rationale + 边界目录 + 协议细节。附件同步已实现；本文记录为什么这样设计，具体行为以代码和测试为准。

## Goal

当用户提交带附件的 prompt 时，把附件和文本一起投递到同一 workspace 里每个启用的 provider。

附件现在是 submit → fan-out → deliver 协议的一等成员，并有严格生命周期，保证二进制数据不超出其投递窗口存活。

## Non-Goals

- v1 不硬编码 image-only，也不维护 file type allowlist/blacklist。source / store / protocol 走通用 `File`，具体类型是否可上传交给目标 provider 原生判断；ask'em 只负责传输、安全预算、数量边界和失败状态展示。
- 不重写用户当纯文本粘贴的远程 URL；除 provider 原生把长文本 paste 转成附件的场景外，ask'em 不把普通文本自行升级成附件。
- 不复用 provider 服务端已存文件句柄；每个 target 各自上传。
- 不劫持 provider 自己的 XHR 上传。
- 不跨浏览器 session 持久化附件。
- 不做格式转换、压缩、远程 fetch、same-file dedupe。

## Original Baseline（text-only 链路）

这些是附件同步实现前的约束，保留在这里解释为什么需要 ref/store/lifecycle 设计：

- `runtime/messages.ts` 的 `UserSubmitMessage` / `DeliverPromptMessage` 只有 `content: string`。
- `adapters/types.ts` 的 composer 是 `setComposerText(content)` / `subscribeToUserSubmissions(onSubmit: (content) => void)`。
- `adapters/factory.ts` 在 `keydown`(Enter) 和 send-button `click` 上读 `getEditableText` 观察提交——**两条路径都会 fire**，1500ms 去重窗就是为此存在。
- `adapters/dom.ts` 用 `execCommand('insertText')` 写文本，无法承载二进制。
- `content/submit-fingerprint.ts` 用 `${currentUrl}::${content}` 做指纹。
- workspace 在 background `handleUserSubmit` → `prepareSubmitWorkspaceContext` 才解析/创建；content 提交时**没有 workspaceId**。

## Key Design Decisions

### 1. 二进制传输：base64 on wire，raw at rest

`chrome.runtime.sendMessage` 的序列化**不能可靠承载** `File`/`Blob`/`ArrayBuffer`/`Uint8Array`（跨进程 + 历史 JSON 语义 + Blob 引用语义，版本行为不一）。结论：

- **wire**：附件 bytes 一律 base64 chunk，且**只允许**出现在 `ATTACHMENT_APPEND_CHUNK` / `ATTACHMENT_READ_CHUNK`。禁止进 `USER_SUBMIT`/`DELIVER_PROMPT`、`chrome.storage` metadata、debug log。
- **at rest**：IndexedDB 原生支持 `Blob`/`ArrayBuffer`（structured clone），**落盘存 raw bytes，不经 base64，无膨胀**。预算以 raw bytes 计。
- **瞬时内存**：base64 膨胀 ~33%（UTF-16 字符串实占约 2×），且每个 target 各自重读一遍 → ×N 搬运。接收端必须**增量解码**（逐 chunk append 成 Blob parts / 累积 Uint8Array），不要先拼巨型 base64 再整体 decode。

这条把膨胀约束在最短的瞬时窗口，是处理二进制的通用形态。

### 2. 预算与上限（含本轮调整）

| 量 | 值 | 说明 |
|---|---|---|
| 每 submit 文件数 | `ATTACHMENT_MAX_COUNT = 20` | provider 更低者由 capability gate 收紧 |
| **单文件** | **`ATTACHMENT_MAX_FILE_BYTES = 25 MB`** | 新增。压瞬时内存峰值 + 贴合 provider 实际限制 |
| **总 in-flight raw** | **`ATTACHMENT_SESSION_BUDGET_BYTES = 50 MB`** | 从 100MB 下调（base64 wire 膨胀 + ×N 重复搬运放大瞬时压力）；可调旋钮 |
| TTL | `ATTACHMENT_MAX_AGE_MS = 10 min` | |
| chunk | `ATTACHMENT_CHUNK_BYTES ~256KB` | raw 计，base64 后 ~1.33× |

超数量 / 超单文件 / 超总预算 → 跳过附件 fan-out + indicator 提示，**不阻断源 provider 原生发送**。单文件在 25MB 内但某 provider 自身拒绝（大小/格式）→ 原生失败 → `upload-failed` / `upload failed`。

### 3. 生命周期：submitId 作用域，不做 per-delivery 引用计数

一个附件的 bytes 被同一 submit 的**所有 target 共享**——任何单个 delivery 完成都不能释放（其他 target 还要读）。所以「最后一个 target 完成」≡「该 submit fan-out 完成」≡ 按 submitId 删除。`pendingDeliveryIds` 引用计数本质就是在重算这个等价物，却是最易泄漏的簿记（漏 release / double release / release-after-force-delete 竞态）。

v1 用**作用域绑定生命周期**替代引用计数：

- release 挂在 **`handleUserSubmit` 的 outer finally**，按 `submitId` 删光该 submit 的全部附件（metadata + IndexedDB bytes），无论成败。**必须是最外层**：`handleUserSubmit` 在 fan-out（`deliverPromptToWorkspaceTargets`）之前有三处早退——无 workspace、provider disabled、global sync paused（均在 `src/background/delivery.ts` 的 `handleUserSubmit` 内）。把 finally 放进 fan-out 内层会漏掉这三条路径，泄漏已 finalize 的附件到 TTL。
- `ATTACHMENT_ABORT(submitId)`：source 捕获写入失败/取消/卸载时即时释放，不等 TTL。
- TTL sweep（**create-time** + startup）兜 SW 崩溃 / 残留。
- delete 必须 idempotent，容忍并发已删。

这不削弱任何硬约束：字节"多活"的窗口被 50MB 预算 + create-time sweep + 10min TTL 三重兜住。

### 4. staging owner-binding

生命周期要求 metadata 有 `ownerWorkspaceId` / `submitId`，但 source 在 submit 时还没 workspaceId（background 才解析；new-chat 首次提交时 workspace 还不存在）。所以：

- content 过 dedupe 后铸 `submitId`（唯一 handle），`ATTACHMENT_CREATE` 带 `submitId + name/mime/size` 建 **staging** 条目。
- `ownerTabId` 由 background 从 `sender.tab?.id` 写入，不信任 message payload（与 `handleUserSubmit` 等 handler 的约定一致，避免 tab 身份伪造/误传）。
- background 在 `handleUserSubmit` 解析出 workspace 后 `bindAttachments(submitId, workspaceId)` 回填 owner。
- release / abort / cleanup 全部以 `submitId` 为 handle；`AttachmentRef.id` 仍是落库 key。未 bind 的 staging 条目也能被 submitId 定位清理；TTL 兜底。

### 5. 写入/发送时序

- **dedupe 先于 store 写入**：store 写入插在 `submit-controller.ts` 去重之后（`rememberSubmitFingerprint` 后）、发 `USER_SUBMIT` 之前。否则 keydown+click 双触发会在 dedupe 拦下前产生双写。
- **capture-time 稳定 id**：附件 id 在 capture 时分配、留在 buffer 直到清空，不在每次 onSubmit 重新生成——保证双触发同指纹、可被 dedupe 折叠。
- **`USER_SUBMIT` 等 finalize**：所有 ref `status=ready` 后才发；`readAttachmentChunks` 对非 ready 明确失败，杜绝 target 读半截。
- **budget reserve-on-create**：budget = 未释放条目声明 size 之和，create 时 check+reserve（SW 单线程串行 → 原子）。
- **sweep 在 reserve 之前**：预算入口是 `ATTACHMENT_CREATE`，所以 expired sweep 必须先于每次 create 的 reserve，否则过期附件会卡死 create 预算、source 发不出 USER_SUBMIT。USER_SUBMIT 前 sweep 只是次要入口。

### 6. Source capture：四入口 + transient hook

观察用户附文件的全部现实路径：

1. `paste`：`ClipboardEvent.clipboardData.files`（截图、图片查看器复制）。
2. `drop`：`DragEvent.dataTransfer.files`（OS / 其他 tab 拖入）。
3. 稳定 `<input type="file">` 的 `change`（上传按钮）。
4. Manus / Gemini 类 **transient detached input**：provider 临时 `createElement('input')` + `.click()` 后从不挂到 document，普通 document-level `change` 监听抓不到——需要 narrow / idempotent / 可 teardown 的 **MAIN-world hook**，只观察 `input[type=file]`，并经受控 bridge（候选 `window.postMessage` structured-clone `File[]`）把 File 交回 isolated content。

file input capture 用 document-level capture + provider-specific scoping（toolbar sibling / 隐藏 input 也要抓，但不能把无关页面 input 当 composer 附件）。

File extraction 不依赖 `instanceof File`：content script isolated world 与页面 MAIN world 之间可能出现跨 realm File-like 对象，需按 `name/type/size/arrayBuffer` duck-typing 接受。

若 capture buffer 为空，submit 前可从 provider-scoped `input[type=file]` 读取当前 `files` 做 late capture，然后仍走 source snapshot gate。没有当前 preview/card 时 fail-closed，不信任 stale `input.files`。

不特殊处理 HTML-with-inline-image 粘贴：这些 composer 实测只保留纯文本，ask'em 镜像该原生行为，不解析 `<img>`。

部分 provider 会把超长纯文本 paste 原生转成一个“pasted text”附件。ask'em 对已验证的 provider 做 provider-specific 捕获与 submit-time DOM 确认；没有验证的 provider 不用全局启发式猜测。

### 7. Target delivery：per-provider DOM replay

优先级：synthetic `paste`（ProseMirror/React composer）→ composer 子树内 `<input type=file>` 注入 → transient input（菜单触发后捕获）。不依赖 synthetic `drop`（构造的 DragEvent 不等价真实 OS 拖放，易被页面拦截）。

adapter 必须能完全 override payload 顺序。多数 target 可 text-first；Gemini 等需要 attach-first 时由 adapter 自己控制，core 不假设统一顺序。

**submit 前 baseline+delta 正向确认**：很多 provider 只要有文本 send button 就 enable，注入静默失败时会把附件丢成纯文本却上报成功——这是 silent data loss。`detectAttachmentUploadError` 只测"上传出错"，测不到"上传没发生"，所以需要正向确认。adapter 暴露 `getComposerAttachmentPresence()`（count 或 preview-key 集合）；delivery controller 注入前快照 baseline、注入后比 **delta** 是否等于本次 refs。只看绝对 count 会被 target 已有草稿/旧 preview 误判（baseline=1 + 注入 2 但只落 1 → count=2 假通过）。filename/preview-key 精确匹配为 per-adapter 可选强化。

附件场景把 send button 等待窗口延长到约 30s，期间轮询 `detectAttachmentUploadError()`。explicit error 与 timeout 都映射 `upload-failed`，文案 `upload failed`。

rollout 顺序按 provider 分开交付，避免一套不稳定 DOM 策略同时污染多家：

| Provider | 目标注入路径 | 正向确认信号 | 主要风险 | 收口条件 |
| --- | --- | --- | --- | --- |
| Claude | stable file input fallback | `data-testid="file-thumbnail"` / `img[alt]` / `Remove <filename>` filename key | 已完成，作为 baseline | 单图、文本文件、多文件可 fan-out 并自动发送 |
| ChatGPT | composer-scoped `#upload-files` file input；无 scoped input 时 synthetic paste fallback | `role="group"` file tile / filename key | ChatGPT DOM 版本漂移，input 或 file tile selector 失效时会静默失败 | presence delta 确认后才 submit；失败不发纯文本 |
| Gemini | synthetic paste；attach-first，附件 ready 后再写文本 | `.text-input-field` 内的 `uploader-file-preview` / `gem-attachment` / `.gem-attachment-text` filename key；长文件名需读 `aria-describedby` tooltip；注入前 baseline + 无文本时 send button enabled 作为 attachment-only ready 信号 | ProseMirror/Angular event 处理可能不吃合成 paste；当前页面无稳定 file input；preview 出现早于 upload 绑定到下一次 submit，不能用固定 delay | attachment-only ready delta 后才写文本并 submit；失败不发纯文本 |
| DeepSeek | composer-scoped hidden/stable `input[type=file][multiple]` fallback | `.ds-animated-size-item` filename key | hidden input 查找范围过宽会误打页面无关 input；icon buttons 需避开 DeepThink/Search/upload | 只在 composer root 内找 input；找不到 scoped input 就 fail fast，不改 core |
| Manus | plus tools menu → `Add from local files` → transient input delivery | `[class*="group/attach"]` attachment card / filename key；图片卡 filename 可能只在 `img[alt]`；`+N` 聚合只用 count delta | free plan 一次最多 1 个文件；一次选择 2 个文件会弹 `role="dialog"` modal（`You can upload up to 1 file at once`），所以 capability `maxFiles=1`；`/app` 会恢复未提交 draft，不保证 clean composer；transient input 与菜单状态都脆弱，菜单父级与 item 文本相同，必须点 clickable item | 多文件在 capability gate 阶段以 `attachment-limit` 跳过 Manus target；new-chat delivery 先经 provider `prepareForDelivery` 点击 `New task` 并确认附件 baseline 为 0；成功、失败、timeout 都清理 pending transient delivery；presence delta 后才 submit |

每家 provider 的 DOM 路径、payload 顺序、presence key、upload error selector 都留在 adapter；delivery core 不引入 provider 分支。

### 8. Capability gate

```ts
type UploadCapability = {
  maxFiles: number;
} | null; // null = 不支持附件
```

- ask'em 不维护 MIME/extension allowlist 或 blacklist，不做 plain-text sniff，不尝试预测 provider 的文件类型策略。
- 文件类型是否可上传交给目标 provider 原生路径决定；provider 拒绝、超 provider 自身大小/格式等都经 `detectAttachmentUploadError()` / timeout 映射为 `upload-failed`，展示 `upload failed`。
- count 超 `min(ATTACHMENT_MAX_COUNT, maxFiles)` → `attachment-limit`。
- gate 在 background delivery 步骤只处理 ask'em 可确定的 support/count 边界；不支持附件只标记该 provider，不影响 fan-out 其他 provider，不重试。
- `unsupported-attachment` / `attachment-limit` 的 presentation helper 与 gate **同批**完成（否则 issue 已产、UI 解释不了）。

### 9. Fingerprint with attachments

```
fingerprint = `${currentUrl}::${content}::${attachmentIds.sort().join(',')}`
```

attachmentIds 用 capture-time 稳定 id，保证"同文本不同附件"不被误折叠，"同一次提交的双触发"被正确折叠。

### 10. Source truth：capture buffer 只是 byte source，submit-time DOM 才是当前真相

附件 capture 发生在 paste/drop/input change/transient input 时，但用户可能在真正发送前删除、替换、或让 provider 把长文本 paste 转成自己的 attachment chip。实现上不把 capture buffer 当作“待发送附件列表”的权威来源：

- capture buffer 只负责保留可重放的 `File` bytes 和稳定 id。
- submit 前读取 provider-scoped `getComposerAttachmentSnapshot()`，把当前 DOM 的 chip/preview 与 buffer 匹配。
- 匹配不到、数量不一致、同名重复导致无法判断时，跳过本次附件 fan-out，并 toast 提示；不猜、不发旧 buffer、不阻断源 provider 原生发送。
- buffer 在 submit payload 被消费后清空，避免旧附件污染下一次 prompt。

### 11. Core/provider split：脏 DOM 留在 adapter，core 只管协议与生命周期

当前实现刻意把 provider 差异压在 adapter：

- source snapshot、target presence key、upload error selector、payload 顺序、transient menu 操作都在 provider adapter 内。
- core delivery 只依赖 `prepareForDelivery` / `setComposerPayload` / `getComposerAttachmentPresence` / `detectAttachmentUploadError` 这些抽象 hook。
- generic source snapshot 是 opt-in fallback，不作为默认猜测；不确定时 fail closed。
- Manus 这类特殊 provider 可以在 adapter 里特殊处理，但不把 `if manus` 扩散进 background/content core。

### 12. Failure model：source 可降级，target 不静默降级

源页面已经由用户原生点击发送，ask'em 不能阻断源 provider：

- source-side staging 失败（超预算、过大、IndexedDB 写失败等）→ 跳过附件 fan-out，仍发 `USER_SUBMIT` 文本，UI 提示附件同步跳过。
- target-side 附件注入/确认失败 → 该 target 不 submit 纯文本，返回 `upload-failed` / `delivery-failed`。
- target 数量超能力（例如 Manus free plan 1 file）→ 只跳过该 target，其他 target 继续；不发送前 N 个，也不发送纯文本。
- provider 原生拒绝格式/大小 → 不在 background 预测，交给 target adapter 检测并映射为 `upload-failed`。

### 13. Programmatic echo suppression is part of attachment safety

target 注入会触发 DOM/input/change/paste 等事件，不能被 source-capture 逻辑反射成“用户又提交了一次”。所以 delivery 开始前就开启两层 suppression：

- submit observation suppression：避免程序化 submit 被当作用户 submit fan-out 回来。
- attachment capture suppression：避免 target 注入时的 file input/change 被 capture buffer 当作 source 附件。

窗口覆盖整个 attachment delivery timeout + buffer，宁可多 suppress 一小段时间，也不允许程序注入造成递归 fan-out。

### 14. Debug logs：准确但有大小边界

日志用于开发期定位真实 provider 行为，不能把 prompt preview、filename key、DOM signal、失败原因替换成无用占位。但日志也不能无限增长：

- 本地 debug log 是 tail buffer：entry count + serialized bytes 双限制。
- 单条 message/detail 过长时做 middle truncation，保留头尾和明确截断标记。
- feedback 附带 logs 再用更小预算二次裁剪，避免 bug report 发送超大 payload。
- 当前实现常量：本地最多 500 条 / 512KB，message 2KB，detail 8KB，feedback logs 256KB。

## Protocol Changes

### `runtime/types.ts`

```ts
export type AttachmentRef = {
  id: string;     // metadata + blob 的 key
  name: string;   // 原文件名，给 provider UI
  mime: string;
  size: number;
};

export type CapturedAttachment = {
  file: File;
  name: string;   // 浏览器/provider 给空名时合成
  mime: string;   // 从 file.type 或扩展名推断
  size: number;
  source: 'paste' | 'pasted-text' | 'drop' | 'file-input' | 'transient-file-input';
};

export type WorkspaceIssue =
  | 'needs-login' | 'loading' | 'delivery-failed' | 'upload-failed' | 'error-page'
  | 'attachment-limit'
  | 'unsupported-attachment';
```

> 注意：`AttachmentRef` **不含 sha256**——v1 无消费者（不做 dedupe，指纹用 id，同进程 IndexedDB 完整性风险低）。

### `runtime/messages.ts`

- `UserSubmitMessage` / `DeliverPromptMessage` 各加 `attachments: AttachmentRef[]`（恒在，text-only 为空数组）。`UserSubmitMessage` 另加 `submitId`（content 过 dedupe 后铸，贯穿 create/bind/release 的唯一 handle）。
- 新增传输消息：`ATTACHMENT_CREATE`、`ATTACHMENT_APPEND_CHUNK`（base64）、`ATTACHMENT_FINALIZE`、`ATTACHMENT_READ_CHUNK`（base64）、`ATTACHMENT_ABORT`（按 `submitId` 或 explicit ids）。

### `adapters/types.ts`

- `subscribeToUserSubmissions?(onSubmit: (payload: { text; attachments; attachmentResolution?; onConsumed? }) => void)`。
- `getComposerAttachmentSnapshot?(capturedAttachments)`：source submit-time 当前附件快照，用于过滤 stale buffer。
- `prepareForDelivery?({ text, attachments, expectedSessionId, expectedUrl })`：target 注入前准备页面，适合 Manus clean composer 等操作。
- `setComposerPayload?({ text, attachments })`：渐进替代 `setComposerText`；adapter 可自定 text/attachment 顺序。
- `detectAttachmentUploadError?(): string | null | Promise<...>`：报告 provider 原生上传失败。
- `getComposerAttachmentPresence?(expectedAttachments): { count: number; keys?: string[] }`：报告当前 composer 附件 presence，供 controller 做 baseline+delta 确认。
- `suppressAttachmentCaptureFor?(durationMs)`：target 注入期间关闭 source capture，避免程序化 file input/change 反射。
- `ProviderAdapter.uploadCapability?: UploadCapability`。

### `runtime/attachment-store.ts`

background-owned，`chrome.storage.session` metadata + IndexedDB raw bytes。metadata 有 `status: writing | ready`，target 只能读 ready 附件。函数约：`createAttachment`（staging + reserve，**先 sweepExpired**，owner 取 `sender.tab?.id`）、`appendAttachmentChunk`、`finalizeAttachment`、`bindAttachments(submitId, workspaceId)`、`readAttachmentChunk`、`releaseSubmitAttachments(submitId)`、`abortAttachments(submitId | ids)`、`startupSweepAttachments`、`sweepAttachmentsByOwnerTab(tabId)`、`clearAllAttachments`、`getReservedAttachmentBytes`。

## Edge Cases

### Must handle

1. provider 无 `uploadCapability` → `unsupported-attachment`，跳过，不重试。
2. 文件类型不做 ask'em 预判；provider 原生拒绝 → `upload-failed` / `upload failed`。
3. mixed file types 不做 background all-or-nothing；是否接受由 provider 原生上传决定。
4. **数量超过 target 上限** → 该 target 整单 `attachment-limit`，不发前 N 个，也不发纯文本。
5. 超总预算 / 超单文件 25MB / 超 20 数量 → 写 store 前跳过附件 fan-out + 提示，不阻断原生发送。
6. 单文件在限内但 provider 原生拒绝 → `detectAttachmentUploadError` / timeout → `upload-failed`，文案 `upload failed`。
7. delivery 抛错/超时 **或 `handleUserSubmit` 早退**（无 workspace / provider disabled / sync paused）→ outer finally 仍按 submitId 删除，store 不漏。写入失败/取消 → `ATTACHMENT_ABORT` 即时释放；source tab 关闭只提前清 `status=writing` 且未 bind 的 staging 条目，ready 条目交给 submit lifecycle / TTL，避免 USER_SUBMIT→bind 窗口误删。
8. 文本紧随图片 submit → 上一批附件在 fan-out 完成时已删（release 绑 deliver 完成，不绑下次 submit）。
9. 程序注入反射成用户输入 → target 的 suppression 必须在**任何**注入前开启（synthetic paste / stable input change / transient input change）。
10. **注入静默失败** → `getComposerAttachmentPresence()` 的 baseline+delta 确认不足 → 不发送、`upload-failed`，杜绝"附件丢成纯文本却报成功"。
11. 指纹碰撞 → attachmentIds 进指纹。
12. **用户删附件（submit-time 为准）**：capture buffer 只缓存 `File` bytes 来源；发送前一刻读取 source composer DOM 的 attachment card/preview 作为当前附件真相源，过滤 captured files。无法确认当前附件或无法唯一匹配（例如同名重复文件只剩部分 preview）→ 本次跳过附件 fan-out，并 toast 提示用户；不同步旧 buffer。仅影响 ask'em fan-out，不挡原生发送。
13. 源上传未完成用户已回车 → capture 在 paste/drop/change 时拿到 raw File，不依赖源 provider 上传完成。

### Secondary

14. 动画 GIF/WebP 一家接受一家拒绝 → capability gating，无客户端转换。
15. 同图 attach 两次 → 存两份，按各自 id 独立删除。
16. SW restart mid-fan-out → TTL/startup sweep 清残留；orphan blob（无 metadata）startup 删除。
17. IndexedDB 写失败/配额超 → 同超预算处理：跳过 fan-out，移除该附件的部分 chunk。
18. dev "Clear persistent storage" → 同时清 session metadata + IndexedDB object store。
19. mixed 文本+内联 `<img>` 粘贴 → 跟随 provider 原生行为（实测只取文本），不解析。

### Out of scope (v1)

- 远程 `<img>` URL（`text/uri-list` 无 `files`）当 text-only。
- 跨 provider 格式转换、客户端压缩。

## Lifecycle / Pitfalls

- Logs are development diagnostics. They should keep prompt previews, filenames, id prefixes, byte counts, provider DOM signals, and failure reasons when useful for debugging. Do not replace useful facts with privacy placeholders. The hard boundary is large binary content: no base64 chunks, data URLs, or raw payload bytes in debug logs. Debug logs are bounded by entry count and serialized byte budget; oversized message/detail fields are middle-truncated with an explicit truncation marker.
- Never assume the source provider has finished its own upload just because a `File` was captured earlier. Capture buffer entries are byte sources only; submit-time provider DOM snapshots are the current truth. If the current source attachments cannot be confirmed or uniquely matched, skip attachment fan-out and let the source provider send natively.
- Base64 is a transport-only encoding. It may appear in `ATTACHMENT_APPEND_CHUNK` and `ATTACHMENT_READ_CHUNK` messages, then gets decoded back to raw `Blob` bytes in IndexedDB or reconstructed `File` parts in content. It must not enter `USER_SUBMIT`, `DELIVER_PROMPT`, storage metadata, or debug logs.
- Attachment lifetime is scoped to `submitId`. Background binds staged attachments to the workspace, fans out to targets, and releases all bytes in the outer `handleUserSubmit` finally path. Per-delivery reference counting is intentionally avoided because one target finishing does not mean the other targets are done reading the shared bytes.
- Service-worker restart does not attempt to resume an in-flight attachment delivery. Startup sweep deletes expired metadata and orphan IndexedDB blobs; create-time sweep keeps the reserved-byte budget from being pinned by old entries.
- Provider DOM complexity belongs in adapters. Core delivery should stay limited to ref reading, `File` reconstruction, baseline/delta presence gating, upload-error mapping, submit dispatch, and lifecycle cleanup.

## Guardrails

- dev debug log 优先准确和可诊断：允许记录 prompt preview / filename key / provider DOM signal 等排查信息；禁止记录大块二进制 payload、base64 chunk、dataURL。
- debug log 必须有大小边界：本地保留最近 tail，feedback 附带日志再用更小 budget 裁剪；截断只能标记过长字段，不能把有用事实改成隐私 placeholder。
- base64 只出现在 `ATTACHMENT_APPEND_CHUNK` / `ATTACHMENT_READ_CHUNK`。
- 不在主协议塞 inline 二进制——ref 间接层是重点。
- 不写没有 TTL / 没有 release 路径的附件。
- target submit 前必须通过 `getComposerAttachmentPresence()` 做 baseline+delta 确认，不静默降级为纯文本。
- 不引入 `chrome.alarms` 或其他新权限（manifest 现有 `storage`/`tabs`）。
- 不阻止源 provider 原生发送。

## Open Questions

- 总预算 50MB 是否需做成可配置？提案：v1 固定，留常量便于调。
- 是否给用户"此附件将发往 N 个 provider"的预提交预览？提案：v1 不做。
