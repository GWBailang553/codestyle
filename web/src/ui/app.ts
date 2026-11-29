import { loadDatasets, loadManifest, loadSources } from "../data/fetch";
import type {
  AuthorMeta,
  AuthorSourceBundle,
  DatasetManifest,
  DatasetMeta,
} from "../data/types";
import type {
  DatasetSource,
  WorkerRequest,
  WorkerResponse,
} from "../scorer/protocol";
import { RequestGate } from "../scorer/protocol";
import { highlightCpp } from "./highlight";
import { escapeHtml } from "./html";
import {
  canLoadProvince,
  canSubmitMatch,
  initialProvince,
  provinceOptions,
  sourceProvince,
} from "./selection";

interface MatchRow {
  author: string;
  score: number;
  components: Record<string, number>;
}

type Status = "idle" | "preloading" | "loading" | "done" | "error";

interface State {
  datasets: DatasetMeta[];
  dataset: string;
  manifest: DatasetManifest | null;
  province: string;
  filename: string;
  status: Status;
  preloaded: boolean;
  pendingMatch: { code: string; filename: string } | null;
  error: string;
  progress: {
    stage: string;
    loaded: number;
    total: number;
    source?: "network" | "memory" | "cache";
  } | null;
  matches: MatchRow[];
  meta: Record<string, AuthorMeta>;
  candidateCount: number;
  truncated: boolean;
  sourceAuthor: string | null;
  sourceBundle: AuthorSourceBundle | null;
  sourceTask: string | null;
  sourceLoading: boolean;
}

const STAGE_TEXT: Record<string, string> = {
  download: "正在准备特征",
  extract: "正在提取代码特征",
  score: "正在比对作者",
  source: "正在加载源码",
};

export class App {
  private state: State = {
    datasets: [],
    dataset: "",
    manifest: null,
    province: "",
    filename: "",
    status: "idle",
    preloaded: false,
    pendingMatch: null,
    error: "",
    progress: null,
    matches: [],
    meta: {},
    candidateCount: 0,
    truncated: false,
    sourceAuthor: null,
    sourceBundle: null,
    sourceTask: null,
    sourceLoading: false,
  };

  private worker: Worker | null = null;
  private frame = 0;
  private readonly requests = new RequestGate();

  constructor(private readonly root: HTMLElement) {
    this.root.innerHTML = this.template();
    this.bind();
    void this.init();
  }

  private async init(): Promise<void> {
    try {
      const datasets = await loadDatasets();
      if (!datasets.length) {
        throw new Error("没有可用的比赛数据。");
      }
      const dataset = datasets[0].id;
      const manifest = await loadManifest(dataset);
      this.state.datasets = datasets;
      this.state.dataset = dataset;
      this.state.manifest = manifest;
      this.state.province = initialProvince();
      this.fillDatasets();
      this.fillProvinces();
      this.scheduleRender();
    } catch (error) {
      this.fail(error);
    }
  }

  private fillDatasets(): void {
    const select = this.root.querySelector<HTMLSelectElement>("#dataset");
    if (!select) {
      return;
    }
    select.innerHTML = this.state.datasets
      .map((dataset) => `<option value="${dataset.id}">${escapeHtml(dataset.label)}</option>`)
      .join("");
    select.value = this.state.dataset;
  }

  private fillProvinces(): void {
    const select = this.root.querySelector<HTMLSelectElement>("#province");
    if (!select || !this.state.manifest) {
      return;
    }
    select.innerHTML = provinceOptions(this.state.manifest)
      .map(
        (option) =>
          `<option value="${option.value}"${option.disabled ? " disabled" : ""}>${escapeHtml(option.label)}</option>`,
      )
      .join("");
    select.value = this.state.province;
  }

  private bind(): void {
    const textarea = this.required<HTMLTextAreaElement>("#code");
    const fileInput = this.required<HTMLInputElement>("#file");
    const dataset = this.required<HTMLSelectElement>("#dataset");
    const province = this.required<HTMLSelectElement>("#province");
    const form = this.required<HTMLFormElement>("#match-form");

    textarea.addEventListener("input", () => {
      this.state.filename = "";
      this.updateFileLabel();
    });

    fileInput.addEventListener("change", async () => {
      const file = fileInput.files?.[0];
      if (!file) {
        return;
      }
      textarea.value = await file.text();
      this.state.filename = file.name;
      this.updateFileLabel();
    });

    dataset.addEventListener("change", () => {
      void this.selectDataset(dataset.value);
    });

    province.addEventListener("change", () => {
      this.state.province = province.value;
      this.state.matches = [];
      this.state.meta = {};
      this.state.preloaded = false;
      this.state.pendingMatch = null;
      this.state.error = "";
      this.state.sourceAuthor = null;
      this.state.sourceBundle = null;
      if (!canLoadProvince(this.state.province)) {
        this.cancelActiveRequest();
        this.state.status = "idle";
        this.state.progress = null;
      } else {
        this.preload();
      }
      this.scheduleRender();
    });

    form.addEventListener("submit", (event) => {
      event.preventDefault();
      const code = textarea.value;
      if (!code.trim()) {
        this.fail("请先粘贴或上传一份 C++ 代码。");
        return;
      }
      if (!canSubmitMatch(this.state.province)) {
        this.fail("请先选择省份或全国。");
        return;
      }
      const wasPreloading = this.state.status === "preloading";
      this.state.status = "loading";
      this.state.error = "";
      this.state.matches = [];
      this.state.meta = {};
      this.state.sourceAuthor = null;
      this.state.sourceBundle = null;
      this.state.truncated = false;
      this.state.pendingMatch = {
        code,
        filename: this.state.filename,
      };
      if (!wasPreloading) {
        this.state.progress = { stage: "download", loaded: 0, total: 0 };
        this.startMatch();
      }
      this.scheduleRender();
    });

    this.root.addEventListener("click", (event) => this.onClick(event));
  }

  private async selectDataset(dataset: string): Promise<void> {
    if (dataset === this.state.dataset) {
      return;
    }
    this.cancelActiveRequest();
    this.state.dataset = dataset;
    this.state.matches = [];
    this.state.meta = {};
    this.state.manifest = null;
    this.state.province = "";
    this.state.preloaded = false;
    this.state.pendingMatch = null;
    this.state.status = "loading";
    this.state.error = "";
    this.state.sourceAuthor = null;
    this.state.sourceBundle = null;
    this.state.progress = { stage: "download", loaded: 0, total: 0 };
    this.scheduleRender();
    try {
      const manifest = await loadManifest(dataset);
      if (this.state.dataset !== dataset) {
        return;
      }
      this.state.manifest = manifest;
      this.state.province = initialProvince();
      this.state.status = "idle";
      this.fillProvinces();
      this.scheduleRender();
    } catch (error) {
      this.fail(error);
    }
  }

  private async onClick(event: MouseEvent): Promise<void> {
    const target = (event.target as HTMLElement).closest<HTMLElement>("[data-action]");
    if (!target) {
      return;
    }
    const action = target.dataset.action;
    if (action === "clear") {
      this.ensurePreloadAfterCancel();
      this.required<HTMLTextAreaElement>("#code").value = "";
      this.required<HTMLInputElement>("#file").value = "";
      this.state.filename = "";
      this.state.matches = [];
      this.state.sourceAuthor = null;
      this.state.sourceBundle = null;
      if (this.state.status !== "preloading") {
        this.state.status = "idle";
      }
      this.state.pendingMatch = null;
      this.state.error = "";
      this.updateFileLabel();
      this.scheduleRender();
    }
    if (action === "toggle-source") {
      const author = target.dataset.author ?? "";
      const province = sourceProvince(this.state.province, this.state.meta, author);
      if (!province) {
        this.state.error = "无法确定该作者所属省份。";
        this.scheduleRender();
        return;
      }
      if (this.state.sourceAuthor === author && !this.state.sourceLoading) {
        this.state.sourceAuthor = null;
        this.state.sourceBundle = null;
        this.scheduleRender();
        return;
      }
      if (this.state.sourceBundle?.author === author) {
        this.state.sourceAuthor = author;
        this.state.sourceTask = this.state.sourceBundle.files[0]?.task ?? null;
        this.scheduleRender();
        return;
      }
      this.state.sourceAuthor = author;
      this.state.sourceBundle = null;
      this.state.sourceLoading = true;
      this.scheduleRender();
      try {
        const bundle = await loadSources(this.state.dataset, province, author);
        if (this.state.sourceAuthor !== author) {
          return;
        }
        this.state.sourceBundle = bundle;
        this.state.sourceTask = bundle.files[0]?.task ?? null;
      } catch (error) {
        this.state.error = error instanceof Error ? error.message : String(error);
        this.state.sourceAuthor = null;
      } finally {
        this.state.sourceLoading = false;
        this.scheduleRender();
      }
    }
    if (action === "select-task") {
      this.state.sourceTask = target.dataset.task ?? null;
      this.scheduleRender();
    }
  }

  private required<T extends Element>(selector: string): T {
    const element = this.root.querySelector<T>(selector);
    if (!element) {
      throw new Error(`missing element ${selector}`);
    }
    return element;
  }

  private workerInstance(): Worker {
    if (!this.worker) {
      this.worker = new Worker(new URL("../scorer/worker.ts", import.meta.url), {
        type: "module",
      });
      this.worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
        this.onWorkerMessage(event.data);
      };
      this.worker.onerror = (event) => {
        this.fail(event.message || "后台线程异常");
      };
    }
    return this.worker;
  }

  private send(request: WorkerRequest): void {
    this.workerInstance().postMessage(request);
  }

  private cancelActiveRequest(): void {
    const requestId = this.requests.cancel();
    if (requestId === null) {
      return;
    }
    this.send({ type: "cancel", requestId });
  }

  private ensurePreloadAfterCancel(): void {
    if (this.state.status === "preloading") {
      return;
    }
    const shouldPreload = !this.state.preloaded;
    this.cancelActiveRequest();
    if (shouldPreload) {
      this.preload();
    }
  }

  private datasetSource(): DatasetSource | null {
    if (!this.state.manifest) {
      return null;
    }
    return {
      dataset: this.state.dataset,
      version: this.state.manifest.version,
      sourceCapBytes: this.state.manifest.sourceCapBytes,
      base: import.meta.env.BASE_URL,
    };
  }

  private preload(): void {
    const source = this.datasetSource();
    if (!source || !canLoadProvince(this.state.province)) {
      return;
    }
    this.cancelActiveRequest();
    const requestId = this.requests.start();
    this.state.status = "preloading";
    this.state.preloaded = false;
    this.state.progress = { stage: "download", loaded: 0, total: 0 };
    this.scheduleRender();
    this.send({
      type: "load",
      requestId,
      source,
      province: this.state.province,
    });
  }

  private startMatch(): void {
    const source = this.datasetSource();
    const pending = this.state.pendingMatch;
    if (!source || !pending) {
      return;
    }
    this.cancelActiveRequest();
    const requestId = this.requests.start();
    this.state.status = "loading";
    this.state.error = "";
    if (
      this.state.progress?.loaded === 1 &&
      this.state.progress.total === 1
    ) {
      this.state.progress = { stage: "download", loaded: 0, total: 0 };
    }
    this.scheduleRender();
    this.send({
      type: "score",
      requestId,
      source,
      province: this.state.province,
      code: pending.code,
    });
  }

  private onWorkerMessage(message: WorkerResponse): void {
    if (!this.requests.accepts(message.requestId)) {
      return;
    }
    if (message.type === "progress") {
      if (this.state.status === "loading" || this.state.status === "preloading") {
        this.state.progress = {
          stage: message.stage,
          loaded: message.loaded,
          total: message.total,
          source: message.source,
        };
        this.scheduleRender();
      }
      return;
    }
    if (message.type === "loaded") {
      if (this.state.province !== message.province || message.dataset !== this.state.dataset) {
        return;
      }
      this.requests.finish(message.requestId);
      this.state.preloaded = true;
      this.state.progress = null;
      if (this.state.pendingMatch) {
        this.state.status = "loading";
        this.startMatch();
      } else {
        this.state.status = "idle";
      }
      this.scheduleRender();
      return;
    }
    if (message.type === "error") {
      if (message.cancelled) {
        return;
      }
      this.requests.finish(message.requestId);
      this.fail(message.message);
      return;
    }
    if (this.state.province !== message.province || message.dataset !== this.state.dataset) {
      return;
    }
    this.requests.finish(message.requestId);
    this.state.status = "done";
    this.state.preloaded = true;
    this.state.pendingMatch = null;
    this.state.progress = null;
    this.state.matches = message.top;
    this.state.meta = message.meta;
    this.state.candidateCount = message.candidateCount;
    this.state.truncated = message.truncated;
    this.state.sourceAuthor = null;
    this.state.sourceBundle = null;
    this.scheduleRender();
  }

  private fail(message: unknown): void {
    this.state.status = "error";
    this.state.error = message instanceof Error ? message.message : String(message);
    this.state.pendingMatch = null;
    this.state.progress = null;
    this.scheduleRender();
  }

  private updateFileLabel(): void {
    const label = this.root.querySelector<HTMLElement>("#file-label");
    if (label) {
      label.textContent = this.state.filename || "拖入或选择 .cpp 文件";
    }
  }

  private scheduleRender(): void {
    if (this.frame) {
      return;
    }
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.render();
    });
  }

  private render(): void {
    this.renderSummary();
    this.renderStatus();
    this.renderProgress();
    this.renderResults();
    this.updateFileLabel();
  }

  private renderSummary(): void {
    const node = this.root.querySelector<HTMLElement>("#summary");
    const manifest = this.state.manifest;
    if (!node || !manifest) {
      return;
    }
    node.textContent = `${manifest.authors.toLocaleString()} 位作者 · ${manifest.sources.toLocaleString()} 份源码 · 名单匹配 ${manifest.roster.matched.toLocaleString()} 人`;
    const hero = this.root.querySelector<HTMLElement>("#hero-dataset");
    if (hero) {
      hero.textContent = manifest.label;
    }
  }

  private renderStatus(): void {
    const status = this.root.querySelector<HTMLElement>("#status");
    const error = this.root.querySelector<HTMLElement>("#error");
    if (!status || !error) {
      return;
    }
    error.hidden = this.state.status !== "error";
    error.textContent = this.state.error;
    if (this.state.status === "preloading") {
      status.textContent = "正在预加载特征";
    } else if (this.state.status === "loading") {
      status.textContent = "匹配中";
    } else if (this.state.status === "done") {
      const truncated = this.state.truncated ? "（已按 20 KB 截断）" : "";
      status.textContent = `${this.state.candidateCount.toLocaleString()} 位候选作者 ${truncated}`;
    } else {
      status.textContent = "";
    }
  }

  private renderProgress(): void {
    const progress = this.root.querySelector<HTMLElement>("#progress");
    const bar = this.root.querySelector<HTMLElement>("#progress-bar");
    const text = this.root.querySelector<HTMLElement>("#progress-text");
    if (!progress || !bar || !text) {
      return;
    }
    const visible =
      (this.state.status === "loading" || this.state.status === "preloading") &&
      this.state.progress !== null;
    progress.hidden = !visible;
    if (!visible || !this.state.progress) {
      return;
    }
    const { stage, loaded, total, source } = this.state.progress;
    const label = stage === "download" && source === "cache"
      ? "正在读取并解压浏览器缓存"
      : stage === "download" && source === "network"
        ? "正在下载特征"
        : STAGE_TEXT[stage] ?? "处理中";
    if (stage === "download" && total > 0) {
      const percent = Math.min(100, (loaded / total) * 100);
      bar.style.width = `${percent.toFixed(1)}%`;
      if (source === "memory") {
        text.textContent = "特征已在内存中，开始提取代码特征";
      } else {
        text.textContent = `${label}：${(loaded / 1048576).toFixed(1)} / ${(total / 1048576).toFixed(1)} MB`;
      }
    } else {
      const widths: Record<string, number> = { download: 20, extract: 45, score: 75 };
      bar.style.width = `${widths[stage] ?? 50}%`;
      text.textContent =
        stage === "score" ? `${label}：${total.toLocaleString()} 位` : label;
    }
  }

  private renderResults(): void {
    const list = this.root.querySelector<HTMLElement>("#results");
    const empty = this.root.querySelector<HTMLElement>("#empty");
    if (!list || !empty) {
      return;
    }
    empty.hidden = this.state.matches.length > 0;
    if (!this.state.matches.length) {
      list.innerHTML = "";
      return;
    }
    list.innerHTML = this.state.matches
      .map((row, index) => this.card(row, index))
      .join("");
  }

  private card(row: MatchRow, index: number): string {
    const meta = this.state.meta[row.author];
    const name = meta?.name ?? "未匹配名单";
    const school = meta?.school ?? "名单中无此考号";
    const link = meta?.oierdbLink
      ? `<a class="external" href="${escapeHtml(meta.oierdbLink)}" target="_blank" rel="noopener noreferrer">OIerDb 档案 ↗</a>`
      : `<span class="muted">无 OIerDb 链接</span>`;
    const expanded = this.state.sourceAuthor === row.author;
    return `
      <article class="result" style="animation-delay:${index * 45}ms">
        <div class="result__rank">${String(index + 1).padStart(2, "0")}</div>
        <div class="result__content">
          <div class="result__head">
            <div class="result__identity">
              <h3>${escapeHtml(name)}</h3>
              <p>${escapeHtml(row.author)} · ${escapeHtml(school)}</p>
            </div>
            <div class="result__score">
              <strong>${(row.score * 100).toFixed(2)}</strong><span>%</span>
            </div>
          </div>
          <div class="result__actions">
            ${link}
            <button class="linkish" type="button" data-action="toggle-source" data-author="${row.author}">
              ${expanded ? "收起源码" : "查看源码"}
            </button>
          </div>
          <dl class="channels">
            <div><dt>排版</dt><dd>${(row.components.profile * 100).toFixed(1)}</dd></div>
            <div><dt>结构片段</dt><dd>${(row.components.grams * 100).toFixed(1)}</dd></div>
            <div><dt>词元片段</dt><dd>${(row.components.lexical * 100).toFixed(1)}</dd></div>
            <div><dt>命名</dt><dd>${(row.components.names * 100).toFixed(1)}</dd></div>
          </dl>
          ${expanded ? this.sources() : ""}
        </div>
      </article>
    `;
  }

  private sources(): string {
    if (this.state.sourceLoading) {
      return `<p class="source-loading">正在读取该选手的源码…</p>`;
    }
    const bundle = this.state.sourceBundle;
    if (!bundle || !bundle.files.length) {
      return `<p class="source-loading">没有可显示的源码。</p>`;
    }
    const active =
      bundle.files.find((file) => file.task === this.state.sourceTask) ?? bundle.files[0];
    return `
      <div class="source">
        <div class="source__tabs" role="tablist">
          ${bundle.files
            .map(
              (file) =>
                `<button type="button" role="tab" aria-selected="${file.task === active.task}" class="source__tab ${file.task === active.task ? "is-active" : ""}" data-action="select-task" data-task="${escapeHtml(file.task)}">${escapeHtml(file.task)}</button>`,
            )
            .join("")}
        </div>
        <pre class="source__code"><code>${highlightCpp(active.code)}</code></pre>
      </div>
    `;
  }

  private template(): string {
    return `
      <header class="hero">
        <div class="hero__inner">
          <p class="eyebrow">BROWSER-SIDE CODE STYLE RETRIEVAL</p>
          <h1>码风检索</h1>
          <p class="hero__sub">
            在 <strong id="hero-dataset">所选比赛</strong> 的公开提交中，按 C++ 书写习惯查找相似作者。
            特征提取与相似度计算全部在浏览器本地完成，代码不会上传到任何服务器。
          </p>
          <p class="hero__summary" id="summary">正在读取数据集…</p>
        </div>
      </header>

      <main class="layout">
        <section class="panel input-panel">
          <div class="panel__head">
            <h2>提交代码</h2>
            <button type="button" class="ghost" data-action="clear">清空</button>
          </div>
          <form id="match-form">
            <label class="field">
              <span class="field__label">比赛</span>
              <select id="dataset" name="dataset"></select>
            </label>
            <label class="field">
              <span class="field__label">省份</span>
              <select id="province" name="province"></select>
            </label>
            <label class="upload" for="file">
              <input id="file" type="file" accept=".cpp,.cc,.cxx,text/plain" />
              <span class="upload__mark">↥</span>
              <span id="file-label">拖入或选择 .cpp 文件</span>
            </label>
            <label class="field">
              <span class="field__label">代码</span>
              <textarea
                id="code"
                spellcheck="false"
                autocomplete="off"
                placeholder="#include <bits/stdc++.h>&#10;using namespace std;&#10;&#10;int main() {&#10;    return 0;&#10;}"
              ></textarea>
            </label>
            <div class="submit-row">
              <button class="primary" type="submit">开始匹配</button>
              <p class="note">仅前 20 KB 参与特征计算；注释与字符串内容不计入词元。</p>
            </div>
          </form>
        </section>

        <section class="panel results-panel">
          <div class="panel__head">
            <h2>最相似的 10 位作者</h2>
            <span class="status" id="status"></span>
          </div>
          <div class="error" id="error" hidden></div>
          <div id="progress" hidden>
            <div class="progress"><span id="progress-bar"></span></div>
            <p class="progress__text" id="progress-text"></p>
          </div>
          <div class="results" id="results"></div>
          <div class="empty" id="empty">
            <p>匹配结果会出现在这里。</p>
            <p>相似度衡量书写习惯的一致程度，不代表作者身份的概率。</p>
          </div>
        </section>
      </main>

      <footer class="footer">
        <div class="disclaimer">
          <p class="disclaimer__title">免责声明</p>
          <p>
            本站所有信息均来自公开渠道：C++ 源码来自 CSP-S 2026 公开提交，姓名、学校与 OIerDb 链接来自公开名单。
            本站不对上述公开信息的完整性、准确性或时效性作任何保证，也未将其用于身份确认。
          </p>
          <p>
            匹配结果仅表示代码书写习惯的相似程度，<strong>不代表同一作者，也不构成任何身份判定</strong>，请务必人工复核。
            名单中缺失的考号以「未匹配名单」显示。请勿将本站结果用于骚扰、人肉搜索或其他侵犯他人权益的行为。
          </p>
        </div>
      </footer>
    `;
  }
}

