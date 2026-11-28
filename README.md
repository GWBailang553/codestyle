# codefind

> [!WARNING]
> **免责声明 / Disclaimer**
>
> 本站及本仓库展示的所有信息**均来自公开渠道**：C++ 源码来自 CSP-S 2026 公开提交，姓名、学校与 OIerDb 链接来自公开名单。
> 本项目不对上述公开信息的完整性、准确性或时效性作任何保证，也未将其用于身份确认。
>
> 匹配结果仅表示代码书写习惯的相似程度，**不代表同一作者，也不构成任何身份判定**，请务必人工复核。
> 请勿将结果用于骚扰、人肉搜索或其他侵犯他人权益的行为。
>
> All information shown by this project comes from **public sources**. Similarity scores describe coding style only and are **not evidence of identity**. Do not use the results for harassment, doxxing, or any other harmful purpose.

按 C++ 代码习惯检索相似作者。默认引擎是 v3.2；保留 legacy、v2 用于比较。Python **3.10+**，仅使用标准库，无需安装依赖。

本仓库同时包含一个可在 GitHub Pages 上运行的浏览器端站点：选择比赛与省份（或全国）、粘贴代码，即可在本地比对并展示最相似的 10 位作者及其源码、姓名、学校与 OIerDb 链接。站点说明见 [`web/README.md`](web/README.md)。

网站数据源固定为 `data/raw/<比赛名>/codes.zip` 与 `data/raw/<比赛名>/names.zip`，目录名即比赛名称。新增比赛只需新建一个含这两个文件的目录后重新构建，无需修改代码。

本目录仅包含程序、算法说明和测试代码，不包含比赛源码、真实样本与答案、缓存数据库或运行结果。单元测试使用临时生成的微型合成代码。

## 快速使用

```sh
cd ~/codefind
python3 style_match_remote.py \
  --root /path/to/corpus \
  --target-root /path/to/target \
  --target . \
  --years 2024,2025 \
  --cache-dir /path/to/cache \
  --json-out /path/to/ranking.json
```

目标目录可以包含多份 `.cpp`。候选语料由你单独提供，按以下结构组织（仅为结构示意）：

```text
corpus/
  2024/
    BJ-S00001/
      task-a/source.cpp
      task-b/source.cpp
    BJ-S00002/
      task-a/source.cpp
  2025/
    BJ-S00003/
      task-a/source.cpp
```

程序逐个扫描 `--root/{年份}/{考号}/**/*.cpp`，单文件考号也参与排名；每个年份独立计算 IDF 和排名，不跨年互相加分。

主要参数：

| 参数 | 含义 |
|---|---|
| `--engine` | `v3`（默认）、`v2`、`legacy` |
| `--root` | 候选语料根目录；默认本项目下的 `data/` |
| `--target-root` | 目标代码根目录；默认与 root 相同 |
| `--target` | 相对 target-root 的目标目录，必填 |
| `--years` | root 下的目录名，用逗号分隔；默认 `2024,2025`，也可使用非数字目录名 |
| `--author-prefix` | 考号目录前缀；默认 `BJ-S` |
| `--author-glob` | 替代前缀的 glob 模式 |
| `--dataset-label` | 输出的数据集标签 |
| `--top` | 终端显示数量；默认 30，JSON 保存完整排名 |
| `--cache-dir` | 默认本项目下的 `.cache/`，首次运行时创建 |
| `--json-out` | 可选 JSON 结果路径，父目录需已存在 |

例如 NOIP 类型的目录可以使用 `--years answers --author-prefix BJ-`，无需改代码。数据和缓存不必放在本项目内，建议用显式绝对路径。

## 旧引擎

```sh
python3 style_match_remote.py --engine v2 --root /path/to/corpus --target-root /path/to/target --target .
python3 style_match_remote.py --engine legacy --cache-dir /path/to/cache --root /path/to/corpus --target-root /path/to/target --target .
```

显式 `legacy` 不加 `--cache-dir` 时运行不带缓存的原算法。`v2` 另外支持 `--workers 1..4`、`--verify-cache`、`--rebuild-cache` 和 `--no-dataset-cache`；这些参数不适用于 v3。

## 测试和评估

```sh
python3 -m unittest test_style_match_v2.py test_style_match_v3.py
```

这组测试只使用临时小文件，不依赖外部语料。全库扫描、建库和留一评估应放在资源充足的机器运行，例如通过 `ssh hongshi` 执行；本项目不自动连接远程机器。

验证真实样本时，自行提供 JSON 清单。字段示意如下，不随项目提供数据文件：

```json
{
  "cases": [
    {
      "id": "sample",
      "code": "sample/source.cpp",
      "expected": {"2024": "BJ-S00001"}
    }
  ]
}
```

`code` 相对于清单目录；也可改用 `target` 指定候选语料根目录下的目标目录。可选的 `negative` 按年份列出已确认的错误考号；`additional` 支持其他数据集的 root、year、dataset、author_prefix、expected，其中 root 相对于主候选根目录的父目录。评估脚本的考号解析支持 `BJ-S数字` 和 `BJ-数字`，匹配器本身可使用其他前缀。

```sh
python3 style_match_known_cases.py --root /path/to/corpus --cases /path/to/cases.json --engines v3 --output /path/to/evaluation.json
python3 style_match_validate.py --root /path/to/corpus --year 2024 --samples 8 --cache-dir /path/to/cache --output /path/to/holdout.json
```

`style_match_v3_probe.py` 用于分通道诊断，需要显式传入 `--cases`；`style_match_v3_holdout.py` 使用先前留一评估的 `--baselines` 文件复查 v3。这些评估工具会读取答案以计算指标，评分器不会读取答案。

## 文件

- `style_match_remote.py`：统一命令入口及 legacy 基线、公共关键字表。
- `style_match_v3.py`：默认匹配器；`style_match_v2.py`：旧匹配器与公共词法定义。
- `style_match_legacy_cache.py`：legacy 可选缓存。
- `style_match_known_cases.py`、`style_match_validate.py`、`style_match_v3_probe.py`、`style_match_v3_holdout.py`：外部数据评估工具。
- `test_style_match_v2.py`、`test_style_match_v3.py`：合成数据单元/集成测试。
- `ALGORITHM.md`：算法、公式、缓存及限制。
- `tools/`：网站静态数据构建、黄金样例生成与真实数据一致性校验。
- `web/`：Vite + TypeScript 浏览器站点（含 Web Worker 版 v3.2 评分器）。
- `.github/workflows/pages.yml`：构建数据、构建站点并部署到 GitHub Pages。

保留旧模块是因为 v3 复用了其中的公共定义，并非需要随附旧比赛数据。分数表示相似程度，不是同一人的概率；不同题目和不同时期的习惯可能变化，检索结果仍需人工复核。
