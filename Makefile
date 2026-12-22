# 常用入口命令
.PHONY: help test test-engine test-chanlun-web test-ops audit build data serve

help:
	@echo "make test          缠论引擎 + chanlun-web JS/Python 单测 + ops 单测"
	@echo "make audit         缠论因果审计"
	@echo "make build         构建前端生产压缩包 (apps/chanlun-web/dist/)"
	@echo "make data          重建全品种 KBIN + 宏观 CBIN 二进制"
	@echo "make serve         启动本地静态预压缩与按需缠论服务 (:8081)"

test: test-engine test-chanlun-web test-ops

test-engine:
	python3 -m unittest discover -s packages/chanlun-core/tests -p 'test_*.py' -q

test-chanlun-web:
	find apps/chanlun-web/js -name '*.js' -print0 | xargs -0 -r -n1 node --check
	node --test apps/chanlun-web/tests/*.test.mjs
	python3 -m unittest discover -s apps/chanlun-web/tests -p 'test_*.py' -q

test-ops:
	python3 -m unittest discover -s scripts/ops/tests -p 'test_*.py' -q

audit:
	python3 scripts/audit_chanlun_causality.py

build:
	node apps/chanlun-web/tools/build_frontend_bundle.mjs

data:
	python3 apps/chanlun-web/build_all_symbols.py --mode fast
	python3 scripts/ops/build_context_data.py --from-cache --no-legacy-js

serve:
	python3 apps/chanlun-web/serve.py --port 8081
