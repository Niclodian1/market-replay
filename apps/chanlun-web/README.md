# chanlun-web（行情复盘、缠论结构与逻辑工坊）

极速纯静态前端（Lightweight Charts v5 Multi-Pane + 无损 `KBIN`/`CBIN` 列式二进制 + Service Worker 离线缓存）：
- **首屏静态壳**：HTML + CSS + LW v5 + `core.bundle.js` Brotli 压缩约 **176 KB**，默认品种 `btc.kbin.br` **47.8 KB**（合计 ~224 KB，对比旧版 10.9 MB 提速数十倍）。
- **本地只留轻量前端 / 数据托管 GitHub Pages**：开启仓库 GitHub Pages（Source 选择 `GitHub Actions`）后，每日定时自动构建全部 46 品种无损二进制并部署至 Pages；本地零市场数据也能直接运行。

[持仓复盘库使用说明](../../docs/runbooks/HOLDING_LIBRARY.md) 涵盖导入实盘成交、加载历史练习、离线回放和风险对照。

## 快速运行（推荐）

```bash
# 1) 构建全部 46 品种无损 KBIN 二进制（约 2.4 秒，增量 0.5 秒）
python apps/chanlun-web/build_all_symbols.py --mode fast

# 2) 构建宏观/财报/基准 CBIN 二进制（约 0.5 秒）
python scripts/ops/build_context_data.py --from-cache --no-legacy-js

# 3) 打包压缩前端核心与按需懒加载模块（约 1 秒）
node apps/chanlun-web/tools/build_frontend_bundle.mjs

# 4) 启动预压缩静态服务 + 按需缠论 API（零 CPU Brotli/Gzip 直传 + ETag/304）
python apps/chanlun-web/serve.py --port 8081
# 打开 http://127.0.0.1:8081/index.html（调试源码模式可加 ?dev=1）
```

### 仅保留本地前端（数据全放 GitHub Pages）

```bash
# 导出极简本地前端目录（约 1.5 MB，不含任何行情数据；默认指向 GitHub Pages data-bin）
node apps/chanlun-web/tools/build_frontend_bundle.mjs --export-thin ./chanlun-thin-client
python ./chanlun-thin-client/serve.py --port 8081
# 或直接访问 GitHub Pages 线上地址，或在 URL 指定数据源：?dataBase=https://<user>.github.io/<repo>/data-bin/
```

## 数据产物与个人标注（均不入库）

- `data-bin/`、`dist/`、`data-view/*.js`、`intraday/` 为构建产物，已写入 `.gitignore`，由本地脚本或 `.github/workflows/update-chanlun-data.yml` 自动生成。
- 个人买点标注 `annotations-*.json` 与 `js/13-ma20-reference.js` 已写入 `.gitignore`，仅保留在用户本地，不提交到公开仓库。

常用重建命令：

```bash
# 仅更新日线(1D) + 构建快速 KBIN 二进制（适合日常同步/CI）
python scripts/ops/update_all_data.py --only-1d --no-backup --build-mode fast
# 数据源暂不可用时保留原贵金属，更新其余品种
python scripts/ops/update_all_data.py --skip-metals --build-mode fast
# 只更新行情，或只重建 KBIN 二进制
python scripts/ops/update_all_data.py --fetch-only
python apps/chanlun-web/build_all_symbols.py --mode fast --incremental
```

> 一键脚本：`scripts/ops/update_all.sh` 转发到全部品种的 Python 更新入口。
> 更新前备份写入 `reports/data-update-*/backup.zip`；逐项失败写入 `result.json`，失败不覆盖原文件。

## 测试

```bash
node --check apps/chanlun-web/js/*.js          # CI 已跑
node --test apps/chanlun-web/tests/*.test.mjs  # 前端单元测试
python3 -m unittest discover -s apps/chanlun-web/tests -p 'test_*.py'
node apps/chanlun-web/tools/perf/verify-equivalence-browser.mjs --url=http://127.0.0.1:8081
```

## 核心功能模块说明

- **看盘与多窗格图表**：Lightweight Charts v5 原生 Multi-Pane（主图 + 成交量 + MACD），支持拖曳分隔条持久化比例与主题切换（`js/03-charts.js`、`js/03-pane-layout.js`）。
- **开始练习 / 规则研究 / 快速下单**：盲测推进、三档止损候选线（本根/前波段/1.5×ATR）、分批加减仓、平仓打标卡与 GitHub Gist 云同步（`js/05-journal.js`、`js/06-trainer.js`、`js/06-quick-*.js`、`js/06-practice*.js`、`js/06-tag-*.js`）。
- **加密演练工坊 / 交易员回放 / 小周期下钻**：支持多币单图与双图联动、15m/1H/4H/1D 因果无未来函数切换（`js/31-crypto-drill-*.js`、`js/30-trader-replay-*.js`、`js/06-drill-core.js`、`js/29-drill-entry.js`）。
- **复盘覆盖弹窗与时光轨**：统计各品种历史回放覆盖率、深度热力轨与开平仓绩效复盘（`js/32-coverage-*.js`）。
- **题库 RAG、实盘工作台与逻辑/结构/箱体工具**：内置题库弹窗与独立 [holding.html](holding.html) 持仓盲练工作台（`js/holding*.js`、`js/qbank-core.js`、`js/28-qbank-rag.js`、`js/21-logic-core.js`、`js/22-logic-studio.js`、`js/24-shelf-*.js`、`js/25-struct-*.js`）。
- **指标与标注抽屉**：按需懒加载 MA 双均线、MA 突破、结构 V3、三段背离与手工买点标注（`js/12-ma-dual.js`、`js/13-*.js`、`js/14-cover67-indicator.js`、`js/15-ma20-structure.js`、`js/18-macd-3seg.js`）。

