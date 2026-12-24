# 加密盲测复盘设计提案

## 第一部分　架构诊断与产品设计提案

**评审基线**　[GitHub main · cac1820](https://github.com/Niclodian1/market-replay/tree/cac18209509d5fc9208a02be20c3e52f2ebd82b9) 的 `apps/chanlun-web/`。本文为待确认的规格。代码行号、数据分布都固定在该提交。后文未标“现状”的功能为拟新增行为。

### 1.1 用户从哪里来，复盘完带走什么

**建议采用“按时间作答，按持仓诊断，按原题重练”。** 结算后，用户先重做当时的决策，原来有多少笔、哪笔赚钱都不显示。揭晓以后默认聚焦一处值得核对的操作，允许用户驳回系统判断。离开时能留下一个下一次可验证的动作，例如“加仓前重新计算剩余风险”。没有交易时直接给行情复盘入口。

| 已查证的现状 | 影响 | 改造选择 |
|---|---|---|
| [新版首页](../apps/chanlun-web/js/35-home-hub-ui.js#L196) 从 PracticeStore 取历史。[首页聚合](../apps/chanlun-web/js/35-home-hub-core.js#L392) 汇总完成、爆仓局，`resumable` 当前只有加密草稿和经典训练中断 | 先保存公开战绩再盖住 K 线，返回首页仍能从盈亏变化猜到答案 | 未揭晓局落入本地待复盘区，首页只取进度。揭晓才写入原 sessions，计数归原训练日 |
| [结束逻辑](../apps/chanlun-web/js/31-crypto-drill-ui.js#L981) 在终局可能先刷新盘面。`revealDrill` 结算、设 revealed、清草稿、写库和展示相互耦合 | 完赛时可能闪现终局，写入失败后难恢复 | 分开“结束交易”“锁定回答”“查看结果”。发起结束立即撤下原图和盈亏提示 |
| [当前收益横幅](../apps/chanlun-web/js/31-crypto-drill-ui.js#L3603) 有每币区间收益、过程分和题库核对。[九类行情](../apps/chanlun-web/js/34-practice-goals-core.js#L592) 包含方向及转化 | 直接增加一排总标签会挤压图表，也会混淆行情和交易质量 | 行情卡显示训练价值、难度和可点击证据。保留九类人工确认与原过程分 |
| [现有出题函数](../apps/chanlun-web/js/31-crypto-drill-core.js#L449) 用锚币的窗口特征选题，指定起点还可取最近值 | 选择题材、评估题质、确认同题各需不同依据 | 保持原选题分布。新评分逐币计算。重练必须匹配原起点和数据版本 |
| [平仓明细](../apps/chanlun-web/js/31-crypto-drill-core.js#L1917) 每次减仓都复制 entries，并把当时的 stop 存为 initial_stop，后续缩小资本和 r0 | 逐行画入场会重复，移动止损后无法证明初始风险 | 新局记录成功操作的顺序和当时可见图。旧局只还原有证据的事实 |
| [战绩回看](../apps/chanlun-web/js/31-crypto-drill-ui.js#L4998) 和[覆盖图](../apps/chanlun-web/js/32-coverage-atlas.js#L1849) 都可直接 startRevealed | 回看一开始就看到了结局 | 所有入口按 sessionId 路由。已揭晓局给“逐步重答”和“看已揭晓结果”两个选择 |

### 1.2 机制 A · 一道题能练什么

一题对应一次开局选定的币种集合。每个币有自己的 200 根评价，按 BTC、ETH、SOL 固定顺序展示。首屏只写一条带证据的总结，例如“65 分 · A　9 次独立观察，4 次先到 +2 个波幅单位，3 次回归后继续反向移动”。点“3 次”依次定位发生处，图上同时标第一次触及、确认时间。多币局显示最高分币名称和其他币分数，整局不累加。中途加币独立展示。

| 维度 | 系统给出的标签或数据 | 人工补充 |
|---|---|---|
| 行情结构 | 五段方向带、持续段、转向次数、九类建议 | 确认或改选原九类，分开保留机器建议 |
| 机会样本 | 收盘突破、刺穿收回、10 根内先达目标或先触保护、无结论 | 选择想练的突破、回归、持有、风险预算、等待，最多三项 |
| 陷阱 | 上沿或下沿、收回、确认后继续逆向、双侧反复 | 标记具体证据“不同意”，不推断操纵者意图 |
| 波动与成交 | 波动扩张、收缩、相对放量、量数据未知 | 可备注特殊事件。只用 OHLCV 无法识别真实盘口深度或滑点 |
| 难度与适配 | 容易、一般、困难；顺势持有、回归确认、风险调整专项 | 体感难度 1–5，样本取舍“典型 / 普通 / 噪声” |
| 联动 | 初始币同向、分化、混合，列出收益差 | 指定重练时重点观察的币，保留原题所有初始币 |

**题分仅由行情决定。** 结构 30 分、独立观察及后续空间 30 分、收回和反向证据 25 分、波动切换 15 分。S 为 75–100，A 为 65–74，B 为 50–64，C 为 0–49。S/A 推荐收藏，B/C 可做专项。单边行情可以非常适合练持有，即使没有多次转折。难度和个人优先级都不计入题分。

**阈值依据。** 对该提交下六个历史行情文件按第 4.1 节重新分窗试算。1,267 个有效窗口中，S 有 46 个，A 有 177 个，B 有 579 个，C 有 465 个。高价值占 17.6%。这组阈值控制推荐量，尚无用户长期学习效果数据。15m 缺同口径样本，显示“试算”，不触发仅由题分引起的自动建议。动态出题和同源币之间存在相关性，比例不能解释为未来胜率。

### 1.3 机制 B · 从一次选择到一条可检验的结论

```text
作答     品种 A · 1H · 已确认 1 项                           稍后继续
┌───────────────────────────────────┬─────────────────────────┐
│ 当前仓位 01 · 多头 · 原保护线       │ 再来一次，会在这里加仓吗？│
│                                  │ 1 会   2 不会   3 犹豫  │
│       截至当前的 K 线   ◇    留白   │ 主要依据  [风险] [计划]  │
│       同步均线、量、MACD           │ 选填  信心、情绪、短注    │
│ ← 查看已答             F 复位      │ 确认并继续       跳过本项 │
└───────────────────────────────────┴─────────────────────────┘
揭晓     [交易诊断] [行情价值]    [本仓 / 全局]   [题后走势，默认关]
┌──────────────┬──────────────────────────────┬────────────────┐
│ 01 多 · 3 步 │ 真实操作图、持仓带、风险线      │ 实际 / 重答 / 结果│
│ 02 空 · 2 步 │ 选中图标居中，其他持仓淡化      │ 证据、确认或驳回  │
│ 已选操作列表  │ 可跳到峰值或假突破确认处        │ 下次规则、重练    │
└──────────────┴──────────────────────────────┴────────────────┘
```

1. 入场问“如果再来一次，会在这里开多 / 开空吗？”只给当时已知的盘面和原先已有仓位。首次入场计划不提示答案。
2. 每笔实际加仓、减仓、主动全平逐次询问。上次答“不做”后仍然沿原历史推进，明确写“以下假设原仓位仍在”。不会调用任何开平仓函数。
3. 多仓交织按用户可见时间统一排序。自动保护在上一次真正看过的画面问“如果继续持有，会保留当前保护安排吗？”不提前说将发生什么。到期结算只作事实展示。
4. 全部确认后单独点“揭晓”。先显示一处有行动意义的差异，并列实际动作、重答、可证后果。自评“扛单”“冲动”等需用户认领。空仓显示题卡和可选观望原因。
5. 用户可以单独收藏、标错、加入重练、忽略建议。手工标错仍是原 `flag`，原“核对入题库”保持用户主动操作。相同历史重答与再做一次新盲测分开记录。

### 1.4 交互与采集优先级

| 优先级 | 交互与数据 |
|---|---|
| 高收益必做 | 首页分开显示“继续盲测”“继续复盘”和“今日到期”。每题只要求选择和一个依据，允许明确跳过。首答锁定、断点恢复、快捷键、按交易聚焦、图表和列表双向定位、移动端底部确认键 |
| 高收益必做 | 自动记录真实可见时钟、仓位变化、首开风险、已实现盈亏、最大浮盈浮亏、峰值回吐、固定观察期对照、资料完整性和有效作答时间。选填信心、情绪、犹豫点、首处偏差、纪律自评和一条下次规则 |
| 高收益必做 | 近 30 天按动作、品种、周期、行情标签看分歧率，单列保护问题和重答。显示样本量、缺证笔数和已确认错因。禁止按亏损自动判错 |
| 锦上添花 | 揭晓后对照两次重练的选择变化、同类案例联看、按异常事件回到节点前几根、顺序训练提醒。先收集可复核样本，再考虑个性化权重 |

## 第二部分　代码级架构设计方案

### 2.1 分层、接入点与可见边界

继续使用原生 JavaScript、UMD、IndexedDB 和仓库内 [Lightweight Charts v5.3.0](../apps/chanlun-web/lightweight-charts-v5.standalone.production.js)。TS 仅用于描述协议，不引入编译器、服务端、第三方运行库或第二套撮合器。行情评分在本机封存后运行。原主页与经典训练器无需加载复盘图表代码。

| 载入时机 | 导出与文件。路径从 `apps/chanlun-web/js/` 起算 | 允许的数据 |
|---|---|---|
| 核心包 | `PracticeStore` 扩展，新增 `06-crypto-review-index.js → CryptoReviewIndex` | 首页只收待办摘要、到期计数。轻量队列推导不读行情 |
| 原 `cryptoDrill` 包 | `31-crypto-drill-core.js` → 新 `31-crypto-recorder.js → CryptoRecorder` → 原 `31-crypto-drill-ui.js` | 原引擎、交易观察器、结算锁、前缀采集。不能导入评分或结果视图 |
| 新 `cryptoReview` 包 | `36-market-exercise.js → MarketExercise`、`36-position-audit.js → PositionAudit`、`36-decision-flow.js → DecisionFlow`、`36-trade-layer.js → TradeLayer`、`36-decision-panel.js → DecisionPanel`、`36-review-report.js → ReviewReport`、`36-review-controller.js → ReviewController`，顺序固定 | 控制器独占档案读取权。答题组件只收 `QuestionView`。揭晓成功后结果组件才收 `ReportView` |

```ts
type Sym = 'BTC'|'ETH'|'SOL'
type Tf = '15m'|'1H'|'4H'
type Side = '多'|'空'
type N = number|null
type BySym<T> = Partial<Record<Sym,T>>
type Bar = {time:number, open:number, high:number, low:number, close:number,
            volume:N, synthetic?:boolean, forming?:boolean}
type Run = {uid:string, sid:N, symbols0:Sym[], tf:Tf, forward:number,
            t0:number, limit:N, ended:N, source:BySym<string>, digest:BySym<string>,
            retryOf:N, retryScheduleMs:N, capital0:number, topic:string, era:string}
type Change = 'open'|'add'|'reduce'|'close'|'edit'|'breakeven'|
              'stop'|'movingStop'|'tp'|'liqPos'|'liqAccount'|'settle'
type OrderEvent = {seq:number, pid:number, sym:Sym, side:Side, kind:Change,
  at:number, seen:number, before:number, tf:Tf, matchTf:Tf|null, batch:number,
  frame:string|null, price:N, capital:N, leverage:N, fraction:N, tradeIndex:N,
  stopBefore:N, stopAfter:N, tpBefore:N, tpAfter:N}
type Slice = {start:number, end:number, tf:Tf, bars:BySym<Bar>,
              seqLo:N, seqHi:N, held:string[]}
type PromptKind = 'open'|'add'|'reduce'|'close'|'protect'
type Prompt = {id:string, pos:string, sourceSeq:number, kind:PromptKind,
  cutoff:number, through:number, frame:string|null, tf:Tf}
type Point = [number,number]
type QuestionView = {id:string, alias:string, posLabel:string, side:Side,
  kind:PromptKind, hypothetical:boolean, confirmed:number, tf:Tf, step:number,
  candles:Bar[], ma:{period:number,points:Point[]}[],
  macd:{dif:Point[],dea:Point[],hist:Point[]}|null, volumeOn:boolean,
  holding:{avg:number,stop:N,tp:N}|null, readonly:boolean, answer:Answer|null}
type Signal = [signedIndex:number, type:'B'|'W', outcome:-1|0|2, back:number, follow:number]
type Label = {id:string, sym:Sym|null, bars:number[], value:number|string|null}
type Assessment = {model:'exercise-1', sym:Sym,
  quality:'ok'|'partial'|'unsupported'|'unverified'|'invalid',
  tentative:boolean, reason:string[], score:N, grade:'S'|'A'|'B'|'C'|null,
  parts:[number,number,number,number]|null, phases:(-1|0|1)[],
  signals:Signal[], vol:number[], labels:Label[], suggestedRegime:string|null}
type Position = {pos:string, quality:'exact'|'bound'|'missing', issues:string[],
  riskU:N, plannedR:N, actualU:N, actualR:N, addU:N, heldSec:N,
  mfeU:N, maeU:N, peakU:N, givebackU:N, peakAt:N, worstAt:N,
  exitReferenceU:N, exitDeltaR:N}
type Answer = {promptId:string, choice:'yes'|'no'|'unsure'|'skip',
  reason:string|null, doubts:string[], confidence:N, emotion:string|null,
  note:string, activeMs:number, savedMs:number, source:'original'|'missing'}
type Attempt = {id:string, startedMs:number, seenResultMs:N, doneMs:N,
  origin:'immediate'|'resumed'|'repeat'|'history'|'skipped',
  status:'active'|'paused'|'locked'|'revealed'|'done', answers:Answer[]}
type Finding = {rule:string, pos:string, seq:number, attempt:string,
  kind:'fact'|'hypothesis', evidence:Record<string,number|string|null>,
  verdict:'pending'|'confirm'|'reject'}
type Reflection = {attempt:string, firstDeviation:N,
  discipline:'followed'|'early'|'late'|'other'|'unknown',
  watch:'noSetup'|'risk'|'unsure'|'other'|null, nextRule:string}
type Queue = {state:'none'|'suggested'|'queued'|'dismissed'|'done',
  priority:0|1|2|3, why:string[], focus:Sym|null, dueMs:N, updatedMs:number, completedBy:N}
type Review = {v:1, rev:number, run:Run, fieldMs:Record<string,number>,
  events:OrderEvent[], prompts:Prompt[],
  markets:BySym<Assessment>, positions:Position[], attempts:Attempt[],
  findings:Finding[], reflections:Reflection[], queue:Queue, revealedMs:N,
  manual:{focus:string[], quality:'typical'|'normal'|'noise'|null,
          difficulty:N, disputed:string[], preferred:Sym|null}}
type ReportView = {session:Session, activeAttempt:string, candles:BySym<Bar[]>,
                   tail:BySym<Bar[]>, readOnly:boolean}
```

`Session` 沿用 [buildArchiveRow](../apps/chanlun-web/js/31-crypto-drill-core.js#L2138) 的完整返回类型，只追加可选 `cryptoReview?:Review`。所有成交与旧字段只读。`N` 未知为 null，禁止 Number(null) 变成零。时间轴用 UTC 整秒，墙钟用整数毫秒，日期展示沿用站点。`t0 = drill.startEndSec`，`row.startTs = t0 - Δ` 是背景最后一柱开盘秒。`Δ = TF_SEC[baseTf]`，`limit = drill.endCapSec`，`ended = ST.cursorEndSec` 精确取值。相对刻度允许小数。禁止通过四舍五入的 step 判定完赛。

`uid` 和答卷 id 用 Web Crypto UUID，局 uid 开局生成并随草稿保存，每次创建答卷重新分配答卷 id。`sid` 在训练中为 null，封存时为原数字 session id，封存前用 Date.now() 分配，在同事务检查 sessions 和待办表，碰撞时递增。`pos = uid/sym/pid`，`prompt.id = uid/seq/kind`，seq 从 1 严格递增。多加仓、同秒操作不合并。`tradeIndex` 是退出事件对应原 `trades` 的零基位置。`symbols0` 为开局固定的 BTC→ETH→SOL 子序列。`source` 用原数据来源字段，无法证明填缺省，换源记 mixed。`digest` 为本币 `[time,O,H,L,C,volume,synthetic?1:0]` 数组从背景柱至实际完整末柱按时间排列后，`JSON.stringify` 的 UTF-8 SHA-256 十六进制小写摘要。

| 稳定接口 | 合同 |
|---|---|
| `CryptoRecorder.create(run, io)` | 返回 `beforeDraw(context)`、`onSuccess(event)`、`onSlice(slice)`、`flush()`。捕获失败写 issues，原撮合继续。下单前引用最近一次已绘制的不可变帧 |
| `MarketExercise.grade({run,sym,mode,replayMode,cond,bars})` | 返回单个 Assessment。`compare(run,markets,returns)` 返回 `{focus,high,labels}`。均为同步纯函数 |
| `PositionAudit.index(run,events)` / `measure(run,events,trades,slices,base)` | 分别返回 Prompt[]、Position[]。`find(review,attemptId)` 返回 Finding[]。`summarize(sessions,filter,nowMs)` 返回第 2.4 节计数 |
| `CryptoReviewIndex.suggest(session,attemptId,nowMs)` / `list(sessions,nowMs)` | 返回 Queue 和 `{sid,round,queue}[]`。使用已算字段，不加载行情或重算指标 |
| `DecisionFlow.reduce(state,event)` | 返回 `{state, effects}`。控制器依次执行 `fetchView / persist / publish / draw / dispose / startDrill`，禁止 reducer 访问 DOM、时钟和存储 |
| `CryptoDrillUI.openReview(sid)` / `retrySession(sid)` | 两者均返回 `Promise<{ok:true}\|{ok:false,code:string}>`。保持原 open/close。优先按 id 解析待办、已公开局或旧局，不信任入口携带的完整行 |
| `DecisionPanel.draw(view,dispatch)` / `ReviewReport.draw(view,dispatch)` | 返回幂等销毁函数。前者禁止读取 ST、PracticeStore、原交易图、完整答卷或后续提示。`dispatch` 只接受白名单事件，不返回私有状态 |

### 2.2 题目评价算法 exercise-1

**输入校验按如下顺序短路。** 非 `crypto_intraday`、非 blind、forward≠200 为 unsupported。放弃、中断、进行中或已知结束秒早于计划为 partial。旧档无截止、来源或完整时间证明为 unverified。其余必须为完成或爆仓，且 ended=limit=t0+200Δ。每币从原始基准周期取 `[t0-Δ, t0+200Δ)` 内的开盘时间，检查原始顺序，恰好 201 行，`time[i]=t0+(i−1)Δ`。重复、漏柱、填充、形成中、OHLC 非正或非有限、极值包不住开收，均 invalid。原始缺口不能靠延长时钟补足。非 ok 的 score、grade、parts、suggestedRegime 为 null，证据数组空。题外数据先排除。量缺失或来源混合只禁用量标签。中途新增币按相同规则评价，但不参与整局推荐和联动。

**索引与计算。** 所有区间两端包含，保留双精度，比较前不舍入，mean 为算术均值，偶数中位数取中间两数平均。背景柱只用 C[0] 参与计算。TR[i]=max(H[i],C[i−1])−min(L[i],C[i−1])。下列伪代码中 `first` 无命中返回 0，`sign(0)=0`。

```text
phases = []
for j in [0,40,80,120,160]:
    net = C[j+40] - C[j]
    travel = sum(abs(C[k]-C[k-1]) for k=j+1..j+40)
    clear = travel>0 and abs(net)>=0.22*travel and abs(net)>=2*mean(TR[j+1..j+40])
    phases.push(clear ? sign(net) : 0)
dirs = phases 去掉 0
flips = dirs 中相邻异号对数
hold = phases 中存在相邻同向非零对 ? 1 : 0
S = min(30, 4*len(dirs) + 5*min(2,flips) + 5*hold)

blocked = 0
signals = []
for i in 21..190:
    if i<=blocked: continue
    U=max(H[i-20..i-1]), D=min(L[i-20..i-1]), A=mean(TR[i-20..i-1])
    if A<=0 or U<=D: continue
    up=H[i]>U+0.15*A, down=L[i]<D-0.15*A
    if up==down: continue
    edge=up ? +1 : -1
    if edge*(C[i]-(up ? U : D))>0.15*A: type=B
    else if D<=C[i]<=U: type=W
    else: continue
    dir = (type==B ? edge : -edge)
    back = type==B ? first(k in i+1..i+3 where D<=C[k]<=U) : 0
    seed = type==W ? i : back
    follow = seed==0 ? 0 : first(k in seed+1..seed+5 where edge*(C[seed]-C[k])>=A)
    entry=O[i+1], outcome=0
    for k in i+1..i+10:
        openMove=dir*(O[k]-entry)
        if openMove<=-A: outcome=-1, break
        if openMove>=2*A: outcome=2, break
        if dir*((dir==1 ? L[k] : H[k])-entry)<=-A: outcome=-1, break
        if dir*((dir==1 ? H[k] : L[k])-entry)>=2*A: outcome=2, break
    signals.push([edge*i,type,outcome,back,follow])
    blocked=i+10

N=len(signals), W2=count(outcome==2)
traps=filter(type==W or back>0)
confirmed=filter(traps where follow>0)
both=confirmed 同时含上沿和下沿 ? 1 : 0
Oscore=2*min(5,N)+5*min(4,W2)
T=3*min(3,len(traps))+4*min(3,len(confirmed))+4*both
for b in 1..10:
    x[b]=median(TR[k]/C[k-1] for k=20*b-19..20*b)
vol=[sign(x[b]-x[b-1])*b for b=2..10 if min(x[b],x[b-1])>0
     and max(x[b],x[b-1])>=1.6*min(x[b],x[b-1])]
V=5*min(3,len(vol))
parts=[S,Oscore,T,V], score=sum(parts)
```

B 表示收盘突破，W 表示同柱刺穿收回。正负号标上沿、下沿，W 的观察方向与符号相反。信号一出现就锁住后续 10 根，不能只保留“成功”的窗口。跳空先认开盘，随后双触按保护优先。这里的单位是信号前 20 根平均真实波幅，和用户仓位 R 分栏。它只是统一的事后观察题，不预测真实可成交收益。i=191…200 缺完整观察期，不重开样本。即使初次触及目标，其后出现回归也可作为独立的结构证据，两件事分开显示。


**自动标签字典。** labels 按 id 排序，每类每币只存一条，bars 为升序去重的一基索引，界面可展开所有证据。无命中省略。首尾阶段分别取 phases[0] 和 phases[4]，映射 −1/0/1 为下跌/震荡/上涨，相同取“X趋势”，不同取“X转Y”。仅预选建议，必须显式确认才能写原 regimeTag。中间路径始终展示，首尾相同也可能有反转。

| id | 规则、证据和显示值 |
|---|---|
| `path.hold / path.flip` | 持续取相邻同向非零段的后一段末柱。转向取过滤 0 后反向段的末柱，保留原段号。值为次数 |
| `setup.break / setup.reclaim / setup.twoUnits` | 分别取 B、W、outcome=2 的触发柱。显示 N、W2、W2/N。N=0 时成功比例为“—” |
| `trap.upper / trap.lower` | 正、负 traps 的触发柱。点击依序标出 i、非零 back、非零 follow；“已继续反向”仅统计 follow>0 |
| `vol.expand / vol.compress` | 正、负 vol 的 `20×abs(b)`。波动率表用 100×x[b]，不年化 |
| `volume.burst / volume.normal / volume.unknown` | 同源且 200 根量均有限非负、前 20 根量中位数逐窗均大于 0 才评。i=21…200，量≥前 20 根中位数 2.5 倍为放量，记录 i。无命中 normal，条件不足 unknown。量不加分 |
| `difficulty.easy / medium / hard` | `d=flips+min(3,len(confirmed))+min(2,len(vol))`。0–2、3–5、≥6。若 TR 全零则另记 `activity.flat`，显示“无有效波动”，不派发难度 |
| `practice.hold / reclaim / risk / wait` | hold=1，或 confirmed≥2，或 vol 次数≥2 时分别给前三者，可共存。无信号且无明确方向时给等待专项 |
| `pair.aligned / split / mixed` | 至少两枚合格初始币，r=100×(C[200]/C[0]−1)。全正或全负且极差≤2 个百分点判 aligned，有正有负且极差≥5 判 split，余 mixed。整局标签 sym=null，不改各币分 |

人工 `focus` 从 `break/reclaim/hold/risk/wait` 选 0–3 个，争议键为 `sym/id`，不篡改证据。`preferred` 仅取初始币。`compare` 的 high 为所有非试算 S/A 初始币，focus 取有效分最高者，平分取固定币序，无分取第一个初始币。15m 试算升级条件为取得三个币各至少 100 个完整独立窗口、公开分布并人工批准模型版本，禁止后台自动改分。

### 2.3 操作证据、节点和仓位指标

**一次记录成功事实。** 给 `createPortfolio` 加可选 `onOrderCommitted` 与 `readContext`，原调用不传时行为不变。每次成功 open/add/updateStopTp/pushBreakeven/closePosition 从唯一写点发布不可变副本。拒单、撤销、相同保护值不发。批量推保本只依赖单仓写点。手动操作写 `at=seen=ST.cursorEndSec`、before=seq−1、tf=实际视图。新增腿取引擎裁剪后的资本、杠杆与原价。首开 stopAfter、tpAfter 是唯一初始计划来源。修改保护价格 price=null。减平取真正生效的 fraction，按原 0.05 下限和 0.9999 全平阈值，记录舍入前价格。

**快进和自动成交。** 每个 stepForward 批次分配 batch，冻结上一次已绘制且用户可见的截止秒、视图周期、序号和指标配置。沿用 [collectStepSliceBars](../apps/chanlun-web/js/31-crypto-drill-core.js#L1215)，逐切片记录 (start,end]、实际 stepTf、切片开始时在仓 pos、对应 bars 和当次事件序号范围，无成交范围为 null。空仓切片不存。自动事件 at 取 barEndSec，seen/before 取批前快照，matchTf 取切片周期。引擎明传 stop/movingStop/tp/liqPos/liqAccount/settle，禁止解析提示语作为新局依据。收盘强平、单仓封顶、跳空按开盘、同柱先止损的原算法均不改动。结算按新时钟取价，`ST.lastFrame` 时钟不一致时重新构建因果收盘帧。

**视图证据。** 每次成功绘制非揭晓帧时更新内存中的只读快照引用，只在该时点有决策需保存时复制。以 uid、seen、tf、sym、指标配置为键去重。增量绘图时须物化完整可见序列，不能把尾部增量当全图。采用现成 [buildMultiTfCausalFrame](../apps/chanlun-web/js/31-crypto-drill-core.js#L1386)，固定 revealed=false、tailOnly=false、withIncInfo=false，保存用户实际看见的最多 200 根及对应的 MA、量、MACD。其余品种、账户摘要、日线卡与自绘物不复制到题面。对未显示币的自动退出，若没有当时可证明的币种盘面，本题标缺帧。

- 完成柱须满足 `time+tfSec≤seen`。未完母柱仅用开盘至 seen 连续完整的子柱拼成一根 forming，按可用的 1H、15m 从大到小逐段覆盖，不重叠。O 取首、H/L 取极值、C 取末、量求和，缺量为 null。缺子柱不展示事后完整母柱。指标用原预热前缀和这根形成柱计算。时间轴不能越过 seen。
- `alignSymbolOntoTimeline` 当前会以首个有效价填前导缺口。新规则拒绝前导缺口，中段保留原前价填充并打 synthetic，影响范围内题分 invalid、路径指标 missing，不能按零成交量猜测。开局共用时间轴也需检查真实间距。
- 作答时读取截断帧，把真实时间转换为相对编号。最后一根映射至固定虚拟 UTC 时刻 946684800，之前各根按周期逆推。刻度、十字和无障碍文本仅用相对编号。持仓只折叠同 pos、seq≤through 且 at≤cutoff 的事件。新开前 holding=null。复用原 `MarketShared.posAvgEntryOf` 展示均价。题面不得透出当次实际成交价、下单量、未来交易总数或持仓终局。

**节点构造伪代码**

```text
seenAutomatic = set()
for e in events sorted by seq:
    if e.kind in [edit,breakeven,settle]: continue
    if e.kind in [open,add,reduce,close]: kind=e.kind
    else:
        if (e.batch,pos(e)) in seenAutomatic: continue
        seenAutomatic.add((e.batch,pos(e)))
        kind=protect
    append Prompt(id=uid/e.seq/kind, pos=pos(e), sourceSeq=e.seq,
                  cutoff=e.seen, through=e.before, frame=e.frame, tf=e.tf, kind=kind)
sort prompts by (cutoff,sourceSeq)
```

同截止按 seq 排，事件保存的 before 优先于 seq−1。若一仓回答过 no，后续同仓节点显示“按原仓位假设”。已答回看只使用其前面的答案推导提示。**整局锁答前不单独揭晓任何一仓**，否则先开后平的 A 会泄露中途 B 的后续行情。手动退出和自动退出必须分开问。

**逐仓计算。** 每个 pos 一份指标。按原引擎顺序，在同一结束秒先处理撮合切片及其自动退出，再按 seq 处理手动动作与到期结算，禁止重复消费 seqLo…seqHi。开仓柱内早于开仓的高低点不得参与。令 s=多 +1、空 −1，变量 R0 使用首腿的实际保证金和杠杆。

```text
q0    = capital0_of_leg * leverage0 / entry0
riskU = s*(entry0-stop0)*q0      // stop0 原始存在且在风险侧时有效
plannedR = s*(tp0-entry0)*q0/riskU  // 目标在盈利侧且风险有效
actualU  = sum(originalTrades[k].pnl_u)  // 同仓每个退出索引仅一次
addU     = sum(originalTrades[k].add_pnl)
F(p) = MarketShared.posPnlAt(remainingPosition,p)
     = sum(s*(p-entry_j)/entry_j * leverage_j * remainingCapital_j)
realized=0, mfe=mae=peak=0
sample(p,t):
    mfe=max(mfe,F(p)), mae=max(mae,-F(p)), peak=max(peak,realized+F(p))
正常完整切片: sample(high,end), sample(low,end)
盘中保护退出: 只采样开盘与原成交，不取本柱两极，标 bound
单仓强平: 只用可证开盘和原封顶已实现结果，标 bound
账户按收盘强平: 有完整切片才可取整根，否则标 missing
新增腿: 成交前对旧仓 sample，追加实际腿，按成交价重新 sample
减仓或平仓: 成交前 sample，realized += 原腿 pnl_u
            每个剩余腿资本 = Number((原剩余资本*(1-fraction)).toFixed(6))
            再采样剩余仓，清仓时 peak=max(peak,realized)
actualR=actualU/riskU, givebackU=max(0,peak-actualU)
heldSec=末次退出秒−首开秒
```

风险无效则所有 R 均 null。MFE/MAE 是非负的在仓浮动额，另示除以 riskU 的倍数；peak 含已落袋的部分。峰值和最差浮亏记首次出现的截止秒，未超过零时为 null。单仓强平不重复 sample 引擎用于判定强平的极值。成交封顶优先使用账本净额，禁止把极值推算亏损当成实际亏损。任一必要切片缺失、重叠、币错配或无法重建剩余腿，路径指标全部 null，质量优先级为 missing > bound > exact。仍显示可证的实际金额和持有时长。账户回撤使用原 curve，不能叠加各仓峰值。

**理想离场的展示限制。** 标出持仓期间最高总权益对应的可证柱，仅作复核。另给一个固定对照“同量再看 8 根”，仅针对整仓一次主动平、无加减、无改保护、保护价可证、基准周期收盘整点退出、接下来 8 根均在已完成题内的 exact 仓位。按首开原保护逐根先检查止损、再止盈，跳空按开盘，若出现原引擎强平条件则不提供对照，未触发则第 8 根收盘。`exitReferenceU` 为按原资本计算的该价盈亏，`exitDeltaR=(exitReferenceU−actualU)/riskU`。无资格为 null。禁止挑选事后最佳价作为目标、使用题后行情或把差额称作确定可赚的利润。


### 2.4 作答、诊断和重练决策

**输入合同。** 选择 yes/no/unsure 时强制一个 reason，枚举 `structure / confirmation / trend / risk / size / plan / emotion / unclear / other`。doubts 从 `signal / timing / size / stop / context` 选 0–2 个，信心 1–5 可空，情绪从 `calm / fear / fomo / revenge / tired` 选一项或空。note 去首尾空格，至多 120 个 Unicode 码点。skip 清空理由、犹豫点、情绪、信心、短注。activeMs 只累计 ASK 中前台聚焦且已完成绘制的时间，切页、加载、阅读已答和暂停不计。Reflection 默认 unknown、null、空串。首偏差从已发生事件里选，nextRule 至多 80 个码点。没有交易才可选观望原因。

**识别规则。** 复合键 `[attempt,pos,seq,rule]` 去重，排序 seq 升序再按 rule。证据包含原值、阈值和事件序号，金额判定使用未格式化数值。旧档未记录和明确没设置分开。事实仅供核对，假设可确认或驳回，重算保留原裁定。

| rule | 证据门槛 | 揭晓文案 |
|---|---|---|
| noStop，事实 | 已观察的首开 stopAfter=null | 开仓未设保护 |
| wider，事实 | 原有效止损被撤销，或多头下调、空头上调 | 保护范围扩大 |
| changed，事实 | 非 protect 主动节点回答 no | 这次选择和原动作不同 |
| rushed，假设 | open 答 no 且依据为 emotion、size 或 confirmation | 当时是否过早入场？ |
| addCost，假设 | 有加仓、riskU>0 且 addU≤−0.25×riskU | 加仓整体拖累，定位首个 add，全仓仅一次 |
| cutWinner，假设 | 主动 close，actualU>0、exitDeltaR≥0.5 且回答 no | 是否提前兑现？列出固定对照及限制 |
| heldLoss，假设 | 同仓 wider 先于退出且 actualR<−1.25 | 是否在放宽保护后延误退出？ |
| gaveBack，假设 | exact，riskU>0，peakU≥2×riskU 且 givebackU≥riskU | 峰值后回吐是否超出计划？ |

已揭晓局在每次历史重答中单独保存 Reflection，首测统计和主动分歧优先级只认原答卷。事实可标记“证据有误”（verdict=reject），不产生 confirmed。首屏聚焦优先级为用户指定首偏差、首次主动 no、首个风险事实、首个假设、首开。无可问节点直接展示行情。偏差不能由单次亏损推断。主动 no 不扣分，原 `PracticeGoalsCore.scoreSession` 保留名称“原过程分”。

**个人优先级。** high 为非试算初始币存在 A/S；different 为首次完整答卷有主动 no；risk 为有据的 noStop/wider；confirmed 为当前答卷有已确认假设、纪律选 early/late/other 或原 flag=true。由上向下首次匹配，why 记录全部命中项。

| 优先级 | 条件 | 建议和用户点击后的计划 |
|---|---|---|
| 3 | confirmed | 错题重练，1 天后到期 |
| 2 | risk 或 high 且 different | 核对后重练，3 天后到期 |
| 1 | high | 收藏练习，7 天后到期 |
| 0 | 其余 | 不自动提示，手动入队默认 7 天 |

- 只对已揭晓的完成或爆仓局产生建议。提前结束可依据个人证据入队。空仓可推荐行情，不自动置 flag。用户点击“标错”才修改 flag，点击“加入重练”才排期。focus 顺序为人工重点、最早确认的假设、命中个人规则的最早节点、最高分原题币。
- 只允许 `none ↔ suggested` 自动重算。`ENQUEUE` 从 none/suggested/dismissed/done 进入 queued，`dueMs=nowMs+天数×86400000`。已 queued 不延期。`DISMISS` 忽略建议，`REMOVE` 移出待练，均变 dismissed、dueMs=null。`COMPLETE` 只允许匹配的 queued→done。手动再次入队清 completedBy。不要让重算复活 dismissed/done 或改变用户操作时间。
- `round = JSON.stringify([tf,t0,forward,symbols0])`。所有记录按 round 分组，有明确用户操作时取操作时间 updatedMs 最大的 queued/dismissed/done，否则取最新 suggested，同时间取 sid 大者。列表排到期在前、priority 降序、dueMs 升序（null 最后）、sid 升序。统计同时给建议、已排、已到期三个数字，移除项隐藏，完成项单独筛选。
- **同区间重练**用新 uid、新 sid、空仓、空画线、空答案。按原始资本、原参数、初始币与 `targetStartSec=t0−Δ` 启动，进入前检查候选开盘完全相等、同来源及每币原本已走完的完整前缀摘要。原题未满也只比对原前缀。缺证、近邻起点或数据修订均提示“无法确认同题”，允许单独开启普通新题，retryOf=null，不消项。匹配才写 retryOf=源 sid。新局完整走满 200 且所有初始币完整合格，揭晓事务里把仍在排期的同一来源项置 done，completedBy=新 sid。重练开始时把原排期 updatedMs 冻结为 retryScheduleMs，无原排期时为 null。重练期间被移除、重新排期、删除的来源不被迟到写入覆盖，发布事务内再次比对原排期和该快照。保留原题库单案例调度。
- **30 天统计**按 session.ts 的本地自然日含今天和前 29 天。filter 支持 sym、tf、kind（manual/protect）、label、rule、origin、retryOf。每局默认只取首份已揭晓 immediate，历史、暂停后继续、主动全部跳过、重答分开；有 retryOf 的独立局可单筛。按 sid→pos→prompt.id 去重。缺帧单列，不进有证问答分母。返回 sessions、positions、yes、no、unsure、skip、missing、confirmed、rejected、pending、knownR、medianR、followed、assessed。分歧率 no/(yes+no)，犹豫率 unsure/(yes+no+unsure)，跳过率 skip/有证节点数，候选确认率 confirmed/(confirmed+rejected)，计划遵守率 followed/非 unknown。中位数取可证 actualR 的每仓一个值。空分母为“—”，分母 <10 标“小样本”。多错因命中不增加总仓数。

### 2.5 前端状态机与键盘

**控制器状态** `{phase,uid,attemptId,epoch,frontier,selected,pending,intent,closeAfterWrite,error}`。frontier=连续已保存答案数，selected 从 0 起。pending 是本节点未确认草稿，未提交不能影响仓位。每次换请求、换局、暂停、销毁递增 epoch。加载结果必须同时匹配 uid、attemptId、epoch、promptId 和期望阶段。换节点先撤图、价格线、tooltip、旧输入和无障碍文本，再绘制下一帧。所有未列出的事件保持原态且无副作用。

| 阶段 | 事件和约束 | 下一阶段与动作 |
|---|---|---|
| IDLE | FINISH，盲测进行中，无结束锁 | SEALING，冻结交易、停止自动推进、撤旧图，结算一次。保留结算行，再加载 cryptoReview 并写本地待复盘区 |
| IDLE | OPEN(sid)，无进行中盲测或自由持仓 | LOADING 读本地待办。已公开局去 HISTORY_GATE。进行中返回 busy，保留原局 |
| SEALING | SEALED，持久化已确认 | 有节点 LOADING，否则 LOCKED。手动提前结束和爆仓走同一流程 |
| HISTORY_GATE | START_REVIEW 或 VIEW_RESULT | 前者创建独立历史答卷并加载首题；后者只读展示已公开结果，不新建答卷。旧档证据不足显示可用范围 |
| LOADING | READY 且请求匹配 | selected=frontier 进入 ASK，否则 READBACK。缺帧进入 MISSING，不能偷偷改用最新图 |
| ASK | CHOOSE、REASON、EDIT | 只改内存草稿。选项与依据齐备才能 CONFIRM |
| ASK / MISSING | CONFIRM 仅限 ASK；或 SKIP | SAVING，按版本追加唯一答案。MISSING 只允许跳过、重试或暂停 |
| ASK / READBACK | BACK、VISIT(i) 仅 0≤i<frontier | LOADING 读该节点；保留未发草稿，READBACK 严禁改答 |
| READBACK | NEXT、RETURN | LOADING，目标 min(selected+1,frontier) 或 frontier。恢复草稿 |
| ASK / READBACK / MISSING | SKIP_REST，弹框再次确认 | SAVING，剩余每题持久化 skip，origin=skipped，保存成功进 LOCKED |
| SAVING | SAVED(answer) | 递增 frontier。未完 LOADING，已完在同次写入标 locked 后进入 LOCKED |
| LOADING / ASK / READBACK / MISSING / LOCKED | PAUSE、Esc、后退 | SAVING(pause)，保留已答，首份 immediate 改 resumed，锁定答卷保持 locked；落盘成功进 PAUSED 并关闭。已公开历史答卷不改首次来源 |
| PAUSED | RESUME | LOADING 重读版本，首个未答或 LOCKED。浏览器刷新恢复的首次答卷同样标 resumed |
| LOCKED | 显式 REVEAL | PUBLISHING，首次公开原局及答案，原子提交。禁止长按确认键穿透。无交易按钮为“查看行情” |
| PUBLISHING | PUBLISHED | RESULT，首开完整行情、交易列表、题分和诊断。重入不得二次归档 |
| RESULT | FOCUS、ALL、TAIL | 只更新视口与选中项，尾段默认关。回到题面只读标“揭晓后回顾” |
| RESULT | VERDICT、ANNOTATE、FLAG、ENQUEUE、DISMISS、REMOVE | SAVING(annotation) 成功回 RESULT，保留焦点与滚动位置 |
| RESULT | FINISH、RETRY、NEXT、后退 | SAVING(finish)，保存结论后 DONE，清理视图。只有 RETRY/NEXT 再开局，启动失败保留原结果入口 |
| SEALING / SAVING / PUBLISHING | CLOSE 或重复点击 | 忽略重复写入，仅记 closeAfterWrite；成功后暂停未揭晓卷或关闭已公开卷 |
| 任一异步态 | FAILED 且请求有效 | ERROR，保留意图和待写内容；RETRY 重试原操作，冲突先重读；gone 仅退出；禁止重复结算或提前揭晓 |

`ST.revealed` 仅在 PUBLISHED 后设置，原训练按键和交易写入在所有非 IDLE 阶段失效。主站播放、抽屉、镜像、成交 toast、旧图 canvas、旧标记和移动端 `cdMobThumb` 全部撤下或隔离。旧请求包括切周期、预取、主题、resize、懒加载回调均校验代次。复盘壳独占焦点，原控件 inert，禁止仅靠 CSS 遮挡完整行情。关闭时恢复焦点和原 HomeHub 刷新钩子，移除监听、图表 primitive、observer、定时器和请求。原自由模式无强制作答。

| 输入 | 作答 | 已揭晓 |
|---|---|---|
| 1 / 2 / 3，↑ / ↓ | 会、不会、犹豫；上下选择依据 | 上下切换仓位 |
| ← / → | 查看已答、前进至首未答。不可跳题 | 按 seq 切操作 |
| 空格 / Enter | 确认有效回答。LOCKED 不绑定全局确认键 | 聚焦选中操作 |
| F / A / Esc | 复位 / 无动作 / 稍后继续 | 聚焦本仓 / 全局 / 保存退出 |
| 输入框、输入法、按键连发 | 不接管文本编辑、IME 或原生按钮键盘行为，忽略 repeat，Tab 在对话框中循环 | 相同 |

每次进入 LOCKED 先聚焦标题，揭晓按钮须新一次点击或 Tab 聚焦后的显式激活。移动端不依赖悬停，开仓/加仓/减仓/平仓题的一键选择后仍需确认。


### 2.6 图表与组件合同

- `DecisionPanel` 为“进度栏 + 独立盘面 + 问题卡”。`ReviewReport` 为“交易列表 + 成交图 + 交易诊断/行情价值”。两者使用不同的 `MarketShared.createStandardChart` 实例，销毁后再挂载。只用主价格 pane 的绘图区尺寸，排除时间轴、右价格轴和 MACD 副图。`TradeLayer.attach(chart,candle,{theme,onSelect,onCluster})` 返回 `setModel / focus / resize / dispose`，使用 [仓库已有 primitive 接法](../apps/chanlun-web/js/00-market-shared.js#L2294)，禁止按浏览器窗口比例猜价格像素。
- 输入 `{mode:'ask'|'result',bars,items,selectedId}`。item 为 `{id,pos,seq,kind,side,time,price,caption}`，time 为实际或虚拟柱开盘秒，price 原始成交价。ask 模式只接受单个 question，价取最后可见收盘，caption 固定“当前问题”。result 事件按 `bar.time≤at−1<bar.time+Δ` 精确定位。T0 放在背景柱。无匹配或缺价进“仅明细”，不吸附最近柱。实时执行价锚点用 timeToCoordinate 与 priceToCoordinate，主图边界外不硬贴。画布按 CSS px 设计，bitmap 按水平/垂直像素比各缩放一次。

| 类型 | 图形、字标、默认尺寸 | 深色底 / 浅色底 |
|---|---|---|
| 作答点 | 空心菱形加问号，26 px，外圈留白 3 px | #93C5FD / #1D4ED8 |
| 开多 / 开空 | 上三角“多” / 下三角“空”，20 px | #5EEAD4 / #0F766E，#FDA4AF / #BE123C |
| 加仓 / 减仓 | 带加号圆 / 带减号方，18 px | #C4B5FD / #6D28D9，#FCD34D / #92400E |
| 主动全平 | 双框方块“平”，20 px | #E2E8F0 / #334155 |
| 止损 / 移动保护 | 叉号盾牌“损 / 保”，22 px | #FDA4AF / #BE123C |
| 止盈 / 强平 / 结算 | 旗“盈” / 八角“强” / 虚线方“结”，22 / 22 / 16 px | #86EFAC / #166534，#FCA5A5 / #991B1B，#CBD5E1 / #475569 |

**层级与选中。** 从底到顶为持仓底带（方向色 7%，选中 13%）、原 K 线、实际成交轨迹和生效期间的保护线、2 px 锚点与引线、图标、选中环及文案、可键盘操作的聚簇菜单。轨迹线按同仓 seq 连接有成交价的事件，1.5 px，聚焦 2.5 px，连到最后一笔实际退出。保护修改画阶梯线，明确结束点。多头进入图标首选柱下，空头进入首选柱上，减平相反，离高低点至少 12 px。碰边换侧，再按 24 px 间隔尝试最多三层，所有偏移保留精确引线。选中图标统一 26 px，双描边，其他仓透明度 30%。颜色、形状和文字三重区分。标签至少 12 px，显示“平 +40.00 U · +0.80R”，无 R 用“风险未知”。减仓展示该腿盈亏和该腿对原始 R 的贡献，整仓 R 只在整仓小结中展示。

**密度。** 相邻可见柱中心距离 ≥12 px，显示图标和可放下的标签。6–<12 只显示本仓标签。<6 将非选中锚点按 `floor(x/16)` 分组，两个以上显示“×N”，按 seq 弹出全部可跳项。任意缩放碰撞三层后仍放不下的并入邻近簇。选中点永不并簇，先放选中标签，按当前仓、其他仓及 seq 次序贪心放置，标签间留 4 px，放不下进侧栏。指针热区至少 44×44 px，命中多个时按选中、距中心、seq 决定，菜单能访问同柱全部动作。

**视口。** desktop 指绘图区宽≥600 px。设 L 为最后可见逻辑下标，作答宽 W 为桌面 90、窄屏 48，调用 `setVisibleLogicalRange({from:L−0.8W,to:L+0.2W})`。空白侧不填未来占位数据。聚焦一笔仓位首末下标 a,b，n=b−a+1，W=max(桌面 48 或窄屏 28，n+2×max(8,ceil(0.15n)))，中心 (a+b)/2。再点单个操作时以该点为中心，宽 48/28。全局显示 T0 与题内全部已走完柱。首次绘制、横竖屏切换和 F 复位后在图表更新帧重新定位，允许边缘空白，禁止日常 redraw 重置手动缩放。题后最多原配置 60 根，仅完整局、用户显式开启且有可验证数据时加载，分界线和异色底标“题后”，对题分、路径和 8 根对照计算零影响。

**响应式。** ≥1200 px 揭晓页 240 px 列表、中间自适应、右 328 px。900–1199 px 交易列表折叠为下拉，诊断栏 300 px。<900 px 竖屏图表占可用高度 42%，卡片独立滚动，底部保留确认和跳过。横屏高度≤500 px 左图右卡，占 60%/40%，固定确认区，内容独立滚动。顶部留关闭入口，底部适配安全区。切换主题、收起面板或打开详情不能换题。

### 2.7 存储、首页与兼容

**本地先封存，揭晓再公开至个人战绩。** 当前 [PracticeStore](../apps/chanlun-web/js/06-practice-store.js#L44) 打开 `chan_practice_archive` v1。建议升 v2，保留 sessions 原表和所有主键。使用同一数据库，保证发布与删除待办可以原子提交。未揭晓内容只在该浏览器保存。这里的隔离目标是应用内不剧透，不能防止用户自己检查浏览器存储。

| objectStore | 主键和索引 | 内容与寿命 |
|---|---|---|
| `sessions` | id 不变 | 已揭晓 Session。原始 ts 不随复盘变化。瘦身缓存保留首页、统计和队列必要字段，完整记录用 getFull |
| `reviewPending` | sid，uid 唯一，updatedMs 普通索引 | `{sid,uid,rev,updatedMs,kind:'first'或'repeat',sealed,attempt,progress}`。first 的 sealed 为私有完整 Session，repeat 引用已公开原局且 sealed=null。每局最多一条待办。只读取进度时走独立摘要投影 |
| `reviewEvidence` | [uid,key]，索引 uid | `base/sym` 存 T0 及完整题内柱，`screen/帧键` 存作答原始前缀，`match/结束秒` 存持仓切片，`draft/seq` 存草稿事件块。均不经同步和普通导出 |

**事务约束**

1. onupgradeneeded 逐表检查后创建。收到 versionchange 主动关闭旧连接。被旧标签页阻塞时提示关闭旧页并重试，不能删除原库或把阻塞当空档。保留旧 localStorage 读取与经典训练行为。`28-case-index.js` 的外部读取仍只读 sessions。
2. `PracticeStore.listPending()` 只返回 `{sid,updatedMs,confirmed,locked,kind}[]`，不返回币名、盈亏、题分、方向、注释或总问题数。`savePending(sid,expectedRev,command)`、`publishReview(sid,expectedRev,attemptId)`、`editReview(sid,expectedRev,command)` 统一返回 Promise，成功 `{ok:true,rev,durability:'idb'}`，失败 `{ok:false,code:'gone'|'conflict'|'invalid'|'quota'|'blocked'|'unavailable'}`。command 为白名单 `seal / answer / pause / skipRest / reflect / verdict / manual / queue / flag / regime / finish`，payload 对应上述字段。封存 expectedRev=0，首写 rev=1。首次答卷 active，零节点 locked，答案和诊断空，queue.state=none，priority=0，时钟和选填未知项 null。未公开时 pending.attempt 为唯一进度源，sealed.cryptoReview.attempts 暂为空。
3. 每条命令在同一 readwrite 事务内读取最新值，校验身份、前缀、版本和未删除状态后写入，事务外完成行情计算与摘要。只在 oncomplete 更新内存及通知。完全相同的答卷、节点和答案幂等返回，值不同报 conflict。冲突重读，目标仍为首未答且未被他人占用时最多重试一次。禁止对已删除局 upsert。异步提交中关闭只记录意图。
4. 私有保存只发 `pendingChanged`，不触发 Gist。发布时校验已锁定，写 seenResultMs、revealedMs、首份诊断及推荐，写 sessions、删除待办、修复匹配重练项同事务完成。已公开的重答只追加答卷，必须保留首答与账本。重复发布按 uid/attemptId 返回已提交版本。公开提交发一次原 `type:'put'` 每个实际变更行，`savedAt=max(nowMs,旧值+1)`。改星标、九类与人工结论均走 editReview，禁止用旧内存整行覆盖。首页、日历、目标仍按原训练 ts，待办另列，不先计入周目标。
5. 现有 `chan.crypto_drill.draft.v1` 扩展 uid、symbols0、nextSeq、上次已落盘事件游标和小型未刷事件。保留 v1 恢复。每次持仓变化立即把未刷事件写入交易草稿，IDB 事务成功后再推进游标并删掉相同 seq 的冗余副本。普通行情推进沿用 500 ms 草稿节流。重放先核对 uid，再按 seq 去重。成功封存才清交易草稿。相同 uid 的待办或已归档局优先于残留草稿。写屏幕缓存失败仅降级受影响节点，核心封存或答题写失败则保留当前内容、持续报错、提供重试和显式备份；不能把现有吞错的 fallback Promise 当成已持久化。备份可能包含成绩，导出前明确提示，将后续处理标记为已接触结果。禁止自动打开文件。
6. `HomeHubCore.computeHomeOverview` 新增可选 opts.pending、opts.due，原有五个顶层字段不变。`resumable` 增加 review、pendingCount、dueCount，review 取最新 updatedMs，平局取 sid 大者。`renderResumableBanner` 同时支持继续盲测、继续复盘、继续经典训练和到期入口。主操作按有进度盲测→待复盘→原经典中断→到期排序，其他入口保留。普通首页“加密复盘”按钮和快捷键 1 仍进原工坊。待办按钮先 `LazyFeatures.ensure('cryptoDrill')` 再 openReview。旧页或回退历史入口统一调用同方法。进入答题时让首页快捷键、抽屉和页面其它区域 inert，关闭恢复原焦点并执行 `HomeHub.refresh()`。
7. pending 的首局未进入 sessions，故总览、日历、题库、覆盖图不会提前看见这局。重答的旧结果原本已公开，标记“历史重答”，答题壳内仍隔离。历史列表、覆盖图和旧 `open({reviewSession,startRevealed:true})` 按 id 走同一入口。有进度的盲测或自由持仓阻塞切换，允许替换无仓空白起始页。历史回看不得重发 walk、再撮合或改变计数。退出与移动端旋转后不能丢失原设置菜单。
8. `packSession` 明确挑选已发布的 review 协议字段，保留原 featureStub 逻辑。只要关闭同步，就不产生复盘外发。既有同步用户首次上传前需明确选择是否同步复盘扩展，默认不同步新扩展；即便启用，排除 note、emotion、nextRule 和原始屏幕，跨设备缺失字段标本机私有，回写时按答卷和节点保留本机值。未开启不得因远端旧行覆盖本机 review。不同 uid 的同 id 行禁止拼接。未同步的本地字段再次合并时只按同 uid、attemptId、promptId 回填，未匹配字段保持空值，禁止把私有内容并给冲突副本。相同 uid、v、不可变成交一致时，公开 attempts 以 id 并集，公开答案相同时保留版本时间较新者。答案冲突时，按规范 JSON 字典序较大者保留原 id，另一份另存只读 history 副本，键为原 id 加 /conflict/ 与公开答案 UTF-8 SHA-256。已有副本不再次分裂，不得参与任何统计。策略只看公开字段，重复拉取不得新增副本。队列以显式操作优先，再按 updatedMs；其他可编辑结论按 fieldMs 比较，键为 manual、reflection/答卷id、verdict/复合键。缺省 0，修改时取 max(nowMs,原值+1)，完全平局取键递归排序后的规范 JSON 字典序较大者。墓碑优先。原交易同步和总开关不变。
9. `prReadImport` 给 `crypto_intraday` 增加独立校验分支，接受无 research、有 `schema=2, mode=crypto_intraday, barsBySym` 的 [秒,O,H,L,C] 五元组、已打包空 bars 和 featureStub。校验正价、时间、OHLC、事件顺序、仓位及 tradeIndex 引用、每卷答案前缀、复合偏差键、枚举、字数。非法扩展隔离并提示局号与字段，用户决定是否仅导入原账本。未知大版本保留只读，不做统计。原经典训练器校验原封保留，注释仅用 textContent 或 MarketShared.esc。
10. 删除保留现行 6 秒撤销。删除时同步移除待办索引，撤销成功恢复对应 uid，超时且无引用再清证据。未发布首局必须单独二次确认放弃。缓存紧张先清无引用证据，再清最早已公开局可再生成的图层数据。不得清未揭晓答卷；明确提示失去原样重答能力。全清范围对待办和普通战绩分别提示。

**旧档。** 原 `research.barsBySym` 仅是交易附近的基准五元组，可能延伸至退出后 40 根，本身不证明原视图。按 symbol+pid、成交索引和 entries 槽位识别首开、加仓与部分退出。后续减仓复制的相同槽位只核对时间和价格，资本允许缩小。同价同秒不同槽位保留。没有 pid、时钟、视图周期、保护历史或顺序冲突时，不制造可答画面。缺可信原帧只能查看已存成交、曲线和旧九类，标“旧档缺少当时画面”，不计首测，不从最终 stop 猜测原计划。跨设备同样降级。普通重看不写库。


### 2.8 交接时不可省略的控制器约束

- 交易结束时先置同步锁，所有入口返回同一结束 Promise。对原 portfolio 的序列化副本执行 settleAll，冻结结算行和该副本新增的 settle 事件。重试复用冻结对象。原草稿在待办事务成功前可恢复。私有区只接收完整冻结行；本地离线导致复盘包加载失败时，保留冻结行、重试按钮和显式导出，不清交易草稿。
- 首次进入使用 origin=immediate，离开或刷新后续答为 resumed。已公开局新开卷有首答时记 repeat，旧局从未作答记 history。只有完整原帧可参加有证作答；缺帧节点只允许 source=missing 且 choice=skip。首开实际操作、未答草稿、确认答案分三处保存，不能相互补值。历史旧局、再次答卷不得将个人优先级自动覆盖回初始状态。
- `savePending` 负责 seal、answer、pause、skipRest，`publishReview` 是唯一由私有区转入已发布 sessions 的入口，`editReview` 负责其余公开修改。published 重答需要原 sessions 仍存在且 uid 匹配。发布首次写入 status=revealed、seenResultMs=nowMs、revealedMs=nowMs，公开局重答保留原 revealedMs。离开结果时再写 status=done、doneMs。已发布但尚未点击完成的答卷按已曝光处理，不允许恢复首次提问。
- `ReviewController` 是唯一可调用存储命令的复盘组件。`QuestionView` 中的 answer 只对 READBACK 有值，在当前问题中为 null；进度只显示已确认数。答案草稿在局内由组件状态提供。时间轴、悬浮提示、默认系列标题和下载菜单都不能携带原日期或真实品种。屏幕特征只用于还原，不参与交易撮合或选题。
- 失败或无效分支均不得中断原有自由模式和非加密训练器。应用主包不新增网络请求。协议拼装、原子提交和可见数据投影分开测试，不能以组件隐藏或 DOM 截图代替负载白名单校验。

## 第三部分　交给 dsh 的原子任务

**实施前提。** 方案确认后，以本方案所在远端分支为准，从干净检出开始。每个任务先读表内依赖与文件，再按本节顺序执行。路径相对 `apps/chanlun-web/`，未注明目录的 JS 文件在 `js/`。每项提交附实际 diff、测试命令和失败样例。文档中的拟新增文件在基线中不存在。不得导入其他工作区的成果或把生成的行情、dist、个人记录提交到仓库。

| Task | 依赖 | 目标及限定文件 | 输入 → 输出与不可破坏项 |
|---|---|---|---|
| 01 | 无 | 固定回归基线。`tests/crypto-drill-core.test.mjs`、`tests/home-hub-core.test.mjs`、新 `tests/fixtures/decision-cases.mjs` | 固定时钟、3 币、多仓与旧记录 → 交易账本、原首页数字和草稿快照。只补测试，不改生产源码 |
| 02 | 01 | 新 `36-market-exercise.js`、`tests/market-exercise.test.mjs`、`tools/check_exercise_windows.py` | 原始行情 → 2.2 分项和标签。Python 只取文件、分窗并调用 JS，不用另一份打分器替代生产实现。原 scoreCandidateWindow 和选题概率不改 |
| 03 | 01 | `31-crypto-drill-core.js`、`tests/crypto-drill-core.test.mjs` | 成功操作 → 不可变事件和恢复序号。修前导填充，显式标记合成柱。保留原保证金、保护优先级、强平、价格、精度和曲线 |
| 04 | 01 | `06-practice-store.js`、新 `tests/review-storage.test.mjs` | 现有 v1 库 → v2 表、私有摘要、CAS、原子发布与回滚。旧 put/getFull/list 接口兼容。不得清库、丢 market 或误报存储成功 |
| 05 | 03、04 | 新 `31-crypto-recorder.js`、`tests/crypto-recorder.test.mjs` | 已绘制帧、操作、切片 → 有序证据及只读题面。不得从未来母柱补高低点。观察器异常不改变订单 |
| 06 | 03、05 | 新 `36-position-audit.js`、`tests/position-audit.test.mjs` | 原交易和事件 → 节点、仓位指标、缺证状态和旧档事实。逐腿对账；不改原明细或自行撮合 |
| 07 | 02、06 | `36-position-audit.js`、新 `06-crypto-review-index.js`、`tests/review-index.test.mjs` | 评价、答案及人工裁定 → 诊断、队列、统计。无副作用，时钟注入。保护与主动问题分开，严禁自动写 flag |
| 08 | 04、07 | `06-practice.js`、`06-practice-sync-core.js`、`06-practice-sync.js`、`tests/practice-research.test.mjs`、`tests/practice-sync-core.test.mjs` | 新旧 JSON、模拟两端同步 → 兼容验证及白名单合并。保留首页同步状态、旧 featureStub、原墓碑和 Gist 开关，测试不得使用用户账户 |
| 09 | 05、06 | 新 `36-decision-flow.js`、`tests/decision-flow.test.mjs` | 事件流 → 纯状态和副作用指令。每个守卫均有反例。不得访问 window、IDB、Date.now 或导航 |
| 10 | 01 | 新 `36-trade-layer.js`、`tests/trade-layer.test.mjs` | 柱、成交坐标 → 碰撞布局、聚簇、点击、聚焦和清理。复用原共享画图接口，禁止改第三方库及其他图表主题 |
| 11 | 05、09、10 | 新 `36-decision-panel.js`、`css/main.css` | QuestionView → 图、理由、按键、计时。样式限于复盘壳，隔离旧移动工具栏。未揭晓不读取完整 Session |
| 12 | 02、07、10 | 新 `36-review-report.js`、`34-practice-goals-ui.js`、`css/main.css` | ReportView → 成交聚焦、题分证据、原资金曲线、人工结论。沿用 mountRegimeConfirm、scoreSession 和 QBankUI.curateSession；保存不得覆盖新版本 |
| 13 | 04、08、09、11、12 | 新 `36-review-controller.js`、`tests/review-controller.test.mjs` | 状态副作用 → 查询、持久化、揭晓、暂停、撤图。覆盖成功与失败请求乱序、刷新和双击；每节点只写一次 |
| 14 | 03、05、13 | `31-crypto-drill-ui.js` | startNewDrill、stepForward、revealDrill、草稿、popstate → 唯一封存入口和新会话。只在非自由模式开启。终局不得闪现、原盘按键不得穿透 |
| 15 | 07、13、14 | `35-home-hub-core.js`、`35-home-hub-ui.js`、`tests/home-hub-core.test.mjs`、`css/main.css` | 摘要 → 首页待办、继续与到期入口。保留原首屏布局、经典中断、按钮 1/2/3、月历和轻量启动，不默认载入交易或复盘包 |
| 16 | 08、14、15 | `31-crypto-drill-ui.js`、`32-coverage-atlas.js`、`06-trainer.js`、`33-review-calendar-ui.js` | 旧入口 → 统一历史路由、战绩筛选、严格同题重练、删除撤销。日历只为可确定 sessionId 的加密记录提供入口。保留经典训练、原题库排期及自由复盘 |
| 17 | 02–16 | `00-lazy-loader.js`、`tools/build_frontend_bundle.mjs`、`index.html`、`holding.html`、`sw.js` | 按 2.1 接入 `feat-crypto-review.bundle.js`，核心索引置于 PracticeStore 之后、首页之前。开发与生产顺序一致，统一新缓存版本，保留线上首页文件与脚本顺序 |
| 18 | 17 | 新 `tests/crypto-decision-e2e.test.mjs`、`tools/perf/verify-decision-flow.mjs` | 固定时序输入 → 跨模块测试、Chrome 桌面/移动截图、时钟与性能 JSON。隔离临时配置，禁止外部行情、真实交易记录及真实同步。失败或浏览器缺失退出非零 |

建议交付分为三个可独立复核的节点。01–08 验证数据与账本，09–14 验证首次答卷，15–18 验证线上入口及兼容性。正式启用前先完成加载清单和全流程验收，避免把未可用按钮暴露给用户。

## 第四部分　架构师最终验收清单

### 4.1 真实窗口与边界基准

**本次设计试算，非功能验收。** 使用基线 `data/crypto/`。BTC、ETH 取 USDT 文件的 open_time 转 UTC 秒，SOL 取 USD 文件的 time 秒，稳定升序。背景偏移从 0 开始每次 +200，取闭区间 [offset,offset+200]，尾部不足 201 行停止。相邻窗口只共用边界收盘。缺口和 OHLC 异常按 2.2 拒绝。不得自动补齐。仅分布试算源文件按时间整理，线上 grade 仍检查原始输入顺序。

| GitHub 文件 | 有效 | 排除 | ≥50 | ≥65 | ≥75 |
|---|---:|---:|---:|---:|---:|
| BTCUSDT_1h.parquet | 376 | 27 | 247 | 58 | 13 |
| BTCUSDT_4h.parquet | 92 | 8 | 60 | 20 | 5 |
| ETHUSDT_1h.parquet | 376 | 27 | 228 | 68 | 12 |
| ETHUSDT_4h.parquet | 92 | 8 | 67 | 19 | 3 |
| SOL_USD_1h.parquet | 263 | 9 | 156 | 42 | 10 |
| SOL_USD_4h.parquet | 68 | 0 | 44 | 16 | 3 |
| 合计 | 1,267 | 79 | 802 | 223 | 46 |

以下均取 BTCUSDT_1h.parquet。以背景开盘秒为主键，offset 为该提交下的零基提示。相同版本数据的阶段、分项、vol 和总分须完全一致。后续仓库滚动更新应明确报告数据版本差异，不允许修改期望值来通过测试。

| offset | 背景开盘秒 | 五段方向 | S / Oscore / T / V | vol | 结果 |
|---:|---:|---|---|---|---|
| 8200 | 1532671200 | 0,0,-1,0,-1 | 8 / 15 / 21 / 5 | -7 | 49 C |
| 5800 | 1523966400 | 0,1,0,1,0 | 8 / 20 / 17 / 5 | 10 | 50 B |
| 2200 | 1510887600 | 0,1,0,0,0 | 4 / 25 / 25 / 10 | -3,9 | 64 B |
| 600 | 1505127600 | 0,-1,0,0,0 | 4 / 30 / 21 / 10 | 3,-7 | 65 A |
| 55200 | 1702119600 | -1,0,1,0,0 | 13 / 30 / 21 / 10 | 3,-9 | 74 A |
| 60000 | 1719399600 | 0,0,1,-1,-1 | 22 / 30 / 13 / 10 | -4,10 | 75 S |
| 19000 | 1571673600 | -1,-1,1,0,0 | 22 / 30 / 25 / 15 | 5,6,-7,-9 | 92 S |

65 分样例的完整独立信号如下。T+31 与 T+84 的向下突破分别在 T+34、T+85 回到原区间。T+96 的下沿刺穿收回在 T+97 获得继续反向的证据。三种时点必须能从标签跳转。

```json
[[-31,"B",-1,34,0],[-71,"B",2,0,0],[-84,"B",-1,85,0],
 [-96,"W",2,0,97],[110,"W",0,0,0],[-141,"W",2,0,146],
 [152,"W",-1,0,0],[163,"B",-1,0,0],[-186,"W",2,0,187]]
```


### 4.2 行情、成交和诊断

| 编号 | 输入和操作 | 判定 |
|---|---|---|
| A01 | 4.1 七个窗口与六文件分布 | 表中每项一致，65 分样例九条信号逐字段一致，分级包含下边界 |
| A02 | 201 行全价 100、量缺失；另取 i=0…200，O=L=100+i，H=C=101+i | 前者全零、C、activity.flat、volume.unknown。后者五段向上，16 条独立 B，全先到 2，分项 [25,30,0,0]，55 B，有持有专项 |
| A03 | i=190/191 两个独立构造；开盘未越界但同根触及止损和目标；双侧同时刺穿 | 仅 190 可开启窗口；双触为 −1；双刺穿不选方向，不占用下一个窗口 |
| A04 | T+199.75、提前爆仓、放弃、100/300 根、重复时间、跳过一根、内部补齐、无来源 | 分别按 2.2 输出 partial/unsupported/invalid/unverified，零个虚假有效分。量缺失单独降级 |
| A05 | 改题前预热、题后第 201–260 根、交易收益、加入更高分第三币 | 原币分项、证据和原题推荐不变。九类未确认不入原九类统计。15m 试算不能单靠高分推荐 |
| B01 | 1H 多头按下方固定交易表 | 两腿合计 62 U、初始风险 50 U、实际 1.24R、全仓只有 4 个问题。未改引擎对照的余额、曲线、原 trades 深比较相同 |
| B02 | 空头 100、保证金 1000、1 倍，SL105 TP90，下一根 O100 H102 L94 C96 主动全平 | riskU=50，plannedR=2，mfeU=60，maeU=20，actualU=40，actualR=0.8 |
| B03 | 入场柱 H200 L10，收盘 100 开并同秒 100 平；同秒同价三次有效加仓；零交易 | 前者两个节点顺序独立，浮动与时长为零；三次加仓保留三次；零交易无伪操作，直接锁答 |
| B04 | 开仓时无止损后补设；SL95 推到 100；旧档只有 initial_stop=100 | 首例 R 未知，第二例原风险不变，第三例不得从最终值反推初始风险或标 noStop |
| B05 | 多头入 100、数量 10、SL95 TP110，下一柱 O100 H120 L90 C115；再测跳空 O92 H97 L90 C96 | 首笔 95 退出，bound、MFE=0、MAE=50。第二笔 92 退出、观测不利额 80。不得把触发后的极值归于持仓 |
| B06 | 首开、减半、加、再减、全平；跨周期持仓缺一片；单仓与账户强平 | 原退出索引各用一次，剩余资本六位；缺片仅降级路径；金额服从各自封顶和账户原 curve |
| B07 | 单腿主动平后仅 7 根、恰 8 根，另构造有加仓局和题后暴涨 | 只对完整合格的 8 根计算对照。仅有后续上涨不能生成 cutWinner |
| B08 | 高分空仓、高分且回答 no、低分但确认假设、低分无事实 | 优先级 1/2/3/0，均不自动改 flag。入队后 7/3/1/7 天到期。多次点击不延期，忽略后不复活 |

**B01 对账明细。** `capital0=10000`。首腿多，100 开仓，保证金 1000，1 倍，SL95，TP120。所有主动成交均在收盘，分批减仓前的杠杆保持不变。原仓库引擎可以直接复算两次已实现额。

| 步 | O/H/L/C | 收盘后操作 | 当根持仓浮盈 / 浮亏区间，按最小值到最大值列出 | 实现额 |
|---|---|---|---:|---:|
| T0 | 收 100 | 首开 | 不采入场前极值 | 0 |
| T+1 | 100/108/98/105 | 加保证金 42，5 倍 | −20 到 80 | 0 |
| T+2 | 105/110/104/108 | 减 50% | 38 到 110 | +43 |
| T+3 | 108/112/102/104 | 全平 | 7 到 67 | +19 |

预期 plannedR=4、addU=3−1=2、heldSec=10800、mfeU=110、maeU=20、peakU=110、givebackU=48、peakAt=T+2（同峰取首次）、worstAt=T+1、余额 10062。禁止把原明细中第二腿剩余 r0=25 当首开风险，也不能相加两腿 r_final。金额用引擎的分位舍入，舍入前计算误差≤1e−8，R 断言误差≤1e−8。

### 4.3 防泄露、状态机与数据恢复

| 编号 | 实验 | 通过条件 |
|---|---|---|
| C01 | 15m/1H/4H × 多空 × 单币/多币，每组随机改写未来 OHLCV、改变后续成交 100 次。保持已发生前缀及当前问题一致，固定 uid/clock | ≥1,200 次 QuestionView、所有系列 setData 参数、可见文字及无障碍说明一致。不得传入完整数组再裁视口。答题侧抽样禁止出现未来节点数、日期、真实币名、盈亏或题分 |
| C02 | 12–16 点母柱，截止 13:15，分别备有已闭 1H 和首根 15m 子柱，14:00 制造极值，再删首根 15m | 前者只由已闭 75 分钟拼接，指标逐点等于前缀重算；后者缺帧，不猜完整母柱 |
| C03 | A 开于 2，B 开于 4，A 加于 5，B 平于 6，A 平于 9 | 2→4→5→6→9。6 不揭晓 B；A、B 的均价和保护独立。退回答过的 2 只呈现当时盘面 |
| C04 | 快进 5 根触发保护；单步推保本后离场；到期结算 | 批前时间和序号准确，protect 不出现触发价格、类型或触发柱。到期结算无卖点问题，原平仓明细仍完整 |
| C05 | 首开答 no、未答按右键、连点确认 10 次、长按空格、双击结束、锁答后退、暂停刷新 | 仍问原后续节点；不能越过 frontier；每节点一答、结算一次、一次发布、首答不可改。长按不揭晓，暂停恢复不误记首次即时 |
| C06 | 交换两次异步加载的返回顺序；切主题、横竖屏、失焦 10 秒、输入法打字、点旧快捷单 | 过期结果写入 0 次；失焦时间不计；无旧图闪现、提示穿透、后台推进或开仓，输入框不触发热键 |
| C07 | 首页、战绩、覆盖图、可定位日历、旧 open 参数、重答、同题重练 | 入口一致。旧参数不绕过闸门，已揭晓重答另存。重练不显示原题分、旧画线或收益。结束回首页焦点和计数正常 |
| D01 | v1 库升级、两个标签竞争、配额不足、丢失屏幕缓存、保存后报告成功前刷新 | 原 sessions 行数与内容不变。失败未清草稿，不假成功。重试不重复发布，缺帧只能跳过。打开旧标签阻塞时无清库 |
| D02 | 暂停后查看首页、日历、覆盖图和 Gist 打包。隔日揭晓并回看 3 次 | 未揭晓只见待办进度，四处无新增收益或明细。揭晓后原训练日增加一局，后续重看不增。原有草稿/经典中断可继续 |
| D03 | 合法与损坏 JSON，模拟同步重放、不同答卷和删除墓碑。未启用同步及未同意复盘扩展 | 合法信息往返无损；损坏精确报局号与字段；重放合并幂等，旧私有笔记保留。同步关闭无网络发送；已开启也无题面原帧或私有文本外发 |
| D04 | 同题两来源、近邻匹配、换源、重练提前退出、完整重练、删除后迟写、6 秒撤销 | 同一 round 至多一项。只有已验证完成局消源项。删除不复活，撤销保留原证据。原始训练 id 和重练 id 不同 |
| D05 | 旧档重复 entries、不同币同 pid、时间缺失、旧盘无量、仅 featureStub，重答多次 | 不虚构时钟和K线、不重复加仓。首次指标和原九类不被重答覆盖。手动纠正保留自动证据 |

### 4.4 视觉、性能和交付门槛

| 编号 | 条件 | 指标 |
|---|---|---|
| V01 | 1440×900、1024×768、390×844、844×390，深浅两套主题，DPR 1 与 2 | 共 16 组。选中标记 26±1 CSS px，命中区≥44×44，成交锚误差≤2 px，常规文字对比度≥4.5，图形≥3。页面横向溢出 0，旧移动工具条不可见 |
| V02 | 200 根全览、同柱 8 笔、超长持仓、最左/右、跨 6/12 px 阈值、屏幕旋转 | 选中点可见，8 项均能从图和列表访问。可见标签框无重叠，焦点中心误差≤1 根，答题点在绘图区 80%±3% |
| V03 | 缓存命中，3 币×200 根、60 个节点，预热 10 次后计 100 次 | 三币题分 P95≤50 ms；保存成功至下一节点绘制后第二个动画帧 P95 桌面≤150 ms、移动模拟≤250 ms。另报 IDB 保存、用户点击至可见的端到端 P95，记录硬件和浏览器 |
| V04 | 新开关闭 30 次含切主题、返回、重复答题 | 遗留图表、重复热键、未清 observer、异常和无主定时器均为 0。首页首载无 cryptoDrill、cryptoReview 包，首次开盲测不加载结果包 |
| R01 | 默认构建、?dev=1、旧 SW 升级；自由复盘、经典训练、恢复、题库、首页、周目标、同步 | 加载顺序一致。原测试无新增失败或新增跳过；新增验收用例不得跳过。与基线差异须解释到文件和断言 |

后续实施完成后在仓库根运行。新增的工具命令是交付合同，当前设计提交不提供实现。不得以测试跳过或命令不存在认定验收通过。

```sh
python3 apps/chanlun-web/tools/check_exercise_windows.py --check
make test
make build
make audit
git diff --check
# 在另一个终端运行 make serve，然后执行
node apps/chanlun-web/tools/perf/verify-decision-flow.mjs --url=http://127.0.0.1:8081
node apps/chanlun-web/tools/perf/verify-decision-flow.mjs --url=http://127.0.0.1:8081 --dev
```

审核材料包含相对开发起点的 diff、真实窗口比对表、引擎账本对照、测试输出、16 组主题与屏宽截图、性能明细和未通过项。先验防泄露、结算守恒和失败恢复，再验操作与视觉。任何提前揭晓、重复结算、丢失已确认答案、删除复活或私有文本误同步均阻止发布。
