#!/usr/bin/env bash
# 将 apps/perpsim-mobile/ 同步到独立 GitHub Pages 发布目录（默认 ~/perpsim）
# 用法:
#   bash apps/perpsim-mobile/tools/publish_perpsim.sh [目标仓库路径] [--force]
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd -P)"
SRC_DIR="$(cd "$SCRIPT_DIR/.." && pwd -P)"
DEST_ARG=""
FORCE=0

for arg in "$@"; do
  if [[ "$arg" == "--force" ]]; then
    FORCE=1
  elif [[ -z "$DEST_ARG" ]]; then
    DEST_ARG="$arg"
  else
    echo "❌ 未知参数: $arg" >&2
    exit 1
  fi
done

DEST_RAW="${DEST_ARG:-$HOME/perpsim}"
mkdir -p "$DEST_RAW"
DEST_DIR="$(cd "$DEST_RAW" && pwd -P)"
HOME_REAL="$(cd "$HOME" && pwd -P)"

# 安全防误删校验：严禁同步到根目录、家目录、源码目录或源码的任意祖先目录（如整个工作区根）
if [[ "$DEST_DIR" == "/" || "$DEST_DIR" == "$HOME_REAL" || "$DEST_DIR" == "$SRC_DIR" ]]; then
  echo "❌ 拒绝发布：目标目录 ($DEST_DIR) 不允许是系统根、家目录或源码目录本身。" >&2
  exit 1
fi
if [[ "$SRC_DIR" == "$DEST_DIR/"* ]]; then
  echo "❌ 拒绝发布：目标目录 ($DEST_DIR) 是源码目录的祖先目录，--delete 会清空工作区！" >&2
  exit 1
fi

# 若目标目录已存在且非空（忽略 .git），必须包含 PerpSim 发布标记或显式传 --force
NON_GIT_COUNT="$(find "$DEST_DIR" -mindepth 1 -maxdepth 1 ! -name '.git' | wc -l | tr -d ' ')"
if [[ "$NON_GIT_COUNT" -gt 0 && "$FORCE" -ne 1 ]]; then
  if [[ ! -f "$DEST_DIR/.perpsim-publish-target" ]] && ! grep -q "永续模拟" "$DEST_DIR/manifest.webmanifest" 2>/dev/null; then
    echo "❌ 拒绝发布：目标目录 ($DEST_DIR) 非空且不是已初始化的 PerpSim 发布目录。" >&2
    echo "   请指定空目录/专用仓库（默认 ~/perpsim），或确认无误后附加 --force。" >&2
    exit 1
  fi
fi

rsync -av --delete \
  --exclude '.git' \
  --exclude '.DS_Store' \
  --exclude '.perpsim-publish-target' \
  --exclude 'tests/' \
  --exclude 'tools/' \
  "$SRC_DIR/" "$DEST_DIR/"

# 写入发布目录标记 & 阻止 GitHub Pages Jekyll 解析
touch "$DEST_DIR/.nojekyll"
echo "perpsim-mobile" > "$DEST_DIR/.perpsim-publish-target"

echo ""
echo "✅ 已同步 PerpSim 静态应用到: $DEST_DIR"
echo "下一步发布到 GitHub Pages（免费托管）:"
echo "  cd $DEST_DIR"
echo "  git init && git branch -M main   # 首次建仓时执行"
echo "  git add -A && git commit -m 'Deploy PerpSim mobile PWA'"
echo "  git push -u origin main"
echo "  然后在 GitHub 仓库 Settings → Pages 选择 main / root，访问 https://<用户名>.github.io/perpsim/"
