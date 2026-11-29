# 码风检索网页

浏览器端 C++ 码风匹配站点。用户在指定省份内提交一份代码，页面在本地提取特征并与该省全部作者比对，展示最相似的 10 位作者及其源码、姓名、学校与 OIerDb 链接。

所有计算都在浏览器完成，源码不会上传。数据由 `../tools/build_data.py` 预先生成。

## 本地开发

```sh
# 数据源：../data/raw/<比赛名>/codes.zip + names.zip（目录名即数据集 id/名称）
python3 ../tools/build_data.py --raw-dir ../data/raw --out public/data --workers 4
npm install
npm run dev
```

`public/data` 会被原样复制进构建产物，适合本地预览。注意 `vite preview` 对 `.gz` 静态文件会回退到 `index.html` 导致 404，正式预览请用纯静态服务器：

```sh
cd dist && python3 -m http.server 4174
```

## 构建与测试

```sh
npm test          # 提取器与 Python 的黄金样例对照 + 评分单元测试
npx tsc --noEmit
npm run build
```

真实数据一致性检查：

```sh
python3 ../tools/parity_check.py --zip ../data/raw/CSP-S2026/codes.zip --province BJ --limit 400
npx vitest run test/parity.real.test.ts
```

## 目录

- `src/scorer/`：词法器、特征提取、TF-IDF 与排名，逐行对照 `style_match_v3.py`。
- `src/scorer/worker.ts`：Web Worker；下载并缓存省份或全国特征包，执行匹配。
- `src/data/`：静态数据加载与类型。
- `src/ui/`：页面、结果卡片与语法高亮。
- `test/`：Vitest 测试与 Python 生成的黄金样例。

## 数据格式

```
public/data/
  datasets.json                 数据集注册表（支持多年份追加）
  CSP-S2026/
    manifest.json               作者总数、名单匹配情况、省份索引
    BJ.fp.json.gz               单省作者特征包 + 作者元数据
    NATIONAL.fp.json.gz         全国统一特征包，用于全国统一 IDF 排名
    src/BJ/BJ-S00001.json.gz    单作者源码（按题分文件）
```

数据包含真实姓名与学校。部署前请确认这一信息公开范围符合你的预期。

## 特征加载与缓存

页面初始化停留在“请选择省份”，不会自动下载任何省份。选择具体省份后自动预加载该省特征；选择“全国”后自动预加载全国统一特征包。进度条始终显示当前请求；切换省份或比赛会取消旧请求，因此不同省份的下载进度不会混在一起。

预加载尚未完成时点击“开始匹配”，会等待同一个省份任务完成，而不会再次下载。压缩后的 `.fp.json.gz` 保存在浏览器 Cache Storage 中；缓存命名空间包含数据格式、比赛、特征版本和源码截断长度，版本变化时旧缓存会自动清理。内存只保留最近加载的一个省份，切换到全国时释放省份特征。

全国包使用 `national-records-v2` 行格式：文件头携带按全国作者计算的 IDF 与作者数，后续每行包含一个作者的特征及元数据。全国预加载只将压缩包保存到浏览器磁盘缓存并校验内容，不在内存保留全体作者。匹配时从缓存重新解压，逐个作者评分后丢弃，仅保留前 10 名及其元数据；使用的仍是全国统一 IDF，排名规则不变。省份匹配也逐个计算候选向量，不再同时保存全部归一化向量。

这会降低内存占用，但每次全国查询需要重新读取、解压缓存。全局 IDF 表和单条记录仍需要内存；实际峰值取决于特征数量及浏览器垃圾回收。缓存不可用时直接从网络流式读取；写缓存失败时会重新请求并直接读取，因此可能额外下载一次。首次下载先写磁盘再解析，避免克隆响应时积累另一份压缩数据。全国结果中的源码仍从作者所属省份目录加载。

升级到该格式后须重新构建静态数据；GitHub Pages 工作流会自动完成。旧全国包会报需要更新，不会退回高内存匹配。

## 新增一个比赛

1. 新建 `data/raw/<比赛名>/`，放入该比赛的 `codes.zip` 与 `names.zip`。目录名就是页面中的比赛名称（限 ASCII）。
2. 重新运行 `tools/build_data.py`，前端会自动多出一个比赛选项。
