import {allMarkdown} from "./all-download.js?v=20261211";

const $ = (id) => document.getElementById(id);
const states = {
  current: "原典で現行確認", previous: "前回確認版", unconfirmed: "現行未確認", withdrawn: "掲載終了",
};
const variants = {current: "収集時の現行版", unknown: "現行未確認版", historical: "過去版", future: "未施行版"};
const dateTime = new Intl.DateTimeFormat("ja-JP", {dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Tokyo"});
const number = new Intl.NumberFormat("ja-JP");
const cityIndexes = new Map();
let manifest;
let activeSearch;
let displayRequest = 0;
let allDownload;

async function downloadEverything() {
  if (allDownload) return;
  const controller = new AbortController();
  allDownload = controller;
  $("download-all").disabled = true;
  $("cancel-download-all").hidden = false;
  try {
    const file = await allMarkdown(manifest.municipalities, {
      signal: controller.signal,
      progress: ({done, total, name, loaded}) => {
        $("download-all-status").textContent = `一括ZIPを準備中 ${done}/${total}収録先 · ${name} · ${number.format(Math.round(loaded / 1_000_000))} MB取得済み`;
      },
    });
    const url = URL.createObjectURL(file);
    const anchor = link("", url);
    anchor.download = "全例規集_Markdown.zip";
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
    $("download-all-status").textContent = "全例規集のZIPの保存を開始しました。展開すると収録先別のフォルダーに本文が入っています。";
  } catch (error) {
    $("download-all-status").textContent = error.name === "AbortError" ? "一括ダウンロードを中止しました。"
      : error.message || "一括ZIPを準備できませんでした。再操作してください。";
  } finally {
    allDownload = null;
    $("download-all").disabled = false;
    $("cancel-download-all").hidden = true;
  }
}

function node(tag, text, className) {
  const element = document.createElement(tag);
  if (text != null) element.textContent = text;
  if (className) element.className = className;
  return element;
}

function link(text, url, external = false) {
  const anchor = node("a", text);
  anchor.href = url;
  if (external) {
    anchor.target = "_blank";
    anchor.rel = "noopener noreferrer";
  }
  return anchor;
}

function detailLink(city, id, version) {
  const params = new URLSearchParams({law: `${city}/${id}`});
  if (version) params.set("v", version);
  return `#${params}`;
}

async function fetchJSON(path, signal) {
  const response = await fetch(path, {signal});
  if (!response.ok) throw new Error(`データを読み込めませんでした（HTTP ${response.status}）`);
  if (!path.endsWith(".gz")) return response.json();
  const bytes = await response.arrayBuffer();
  if (new Uint8Array(bytes, 0, Math.min(1, bytes.byteLength))[0] !== 0x1f) return new Response(bytes).json();
  return new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"))).json();
}

function cityIndex(id) {
  if (!cityIndexes.has(id)) {
    const request = fetchJSON(`data/${id}/index.json`).catch((error) => {
      cityIndexes.delete(id);
      throw error;
    });
    cityIndexes.set(id, request);
  }
  return cityIndexes.get(id);
}

const normalized = (text) => text.normalize("NFKC").toLowerCase();
const formatTime = (value) => value ? dateTime.format(new Date(value)) : "不明";

function originalLink(value) {
  return link(value.individual ? "原典を開く" : "公式例規集の入口", value.url, true);
}

function nationalPublisher(version) {
  return version.url.startsWith("https://laws.e-gov.go.jp/") ? "e-Gov法令検索" : "人事院ウェブサイト";
}

function cityResults(city, rows, open, filtered) {
  const details = node("details", null, "municipality");
  const summary = node("summary", city.name);
  summary.append(node("small", `保存 ${number.format(city.count)}件${filtered ? ` · 検索結果 ${number.format(rows.length)}件` : ""}`));
  if (city.failed || city.acquisitionNote) {
    const failed = link(`取得失敗 ${number.format(city.failed)}件`, `#${new URLSearchParams({failures:city.id})}`);
    failed.className = "failure-link";
    failed.setAttribute("aria-label", `${city.name}の取得失敗 ${city.failed}件を見る`);
    failed.addEventListener("click", (event) => event.stopPropagation());
    summary.append(" · ", failed);
  }
  if (city.acquisitionNote) summary.append(node("small", `【${city.acquisitionNote}】`));
  if (city.count && city.downloadBytes) {
    const download = link(city.national ? "（全件DL）" : "（全例規DL）", `data/${city.id}/markdown.zip`);
    download.className = "download-link";
    download.download = city.id === "national-jinji" ? "人事院規則・通知等.zip"
      : city.national ? `${city.name}.zip` : `${city.name}_例規集.zip`;
    const size = number.format(Math.ceil(city.downloadBytes / 100_000) / 10);
    download.title = `保存済み全${number.format(city.count)}件のMarkdown ZIP・約${size} MB。検索条件にかかわらず、現行未確認・前回確認版も含みます。`;
    download.setAttribute("aria-label", `${city.name}の保存済み全${city.count}件をダウンロード（Markdown ZIP）`);
    download.addEventListener("click", (event) => event.stopPropagation());
    summary.append(" ", download);
  }
  details.append(summary);
  if (!city.acquisitionNote && !$("include-unconfirmed").checked && city.current < city.count) {
    const note = node("p", city.acquisitionNote
      ? "公式の本文URLから取得した保存版です。本文は保存済みで、公式目録との照合は未完了です。"
      : "現行未確認・前回確認版の本文も保存しています。", "metadata");
    const saved = node("button", `${city.name}の保存済み例規を見る`);
    saved.type = "button";
    saved.addEventListener("click", () => {
      $("municipality").value = city.id;
      $("include-unconfirmed").checked = true;
      search();
    });
    details.append(note, saved);
  }
  if (!rows.length) return details;
  const list = node("ul");
  const more = node("button", "続きを表示");
  more.type = "button";
  let position = 0;
  function appendRows() {
    const end = Math.min(position + 30, rows.length);
    for (; position < end; position++) {
      const row = rows[position];
      const item = node("li");
      item.append(link(row.title, detailLink(city.id, row.id)));
      const asOf = row.asOf ? ` · 公式収録時点 ${row.asOf}` : "";
      item.append(node("span", states[row.state] + asOf, "metadata"));
      const official = originalLink(row);
      official.className = "original";
      item.append(official);
      list.append(item);
    }
    more.hidden = position === rows.length;
  }
  details.append(list, more);
  more.addEventListener("click", appendRows);
  details.addEventListener("toggle", () => { if (details.open && position === 0) appendRows(); });
  details.open = open;
  if (open) appendRows();
  return details;
}

async function search(event) {
  event?.preventDefault();
  activeSearch?.abort();
  const controller = new AbortController();
  activeSearch = controller;
  const words = normalized($("word").value.trim()).split(/\s+/).filter(Boolean);
  const selected = $("municipality").value;
  const fullText = words.length && $("scope").value === "body";
  const showUnconfirmed = $("include-unconfirmed").checked;
  const cities = manifest.municipalities
    .filter((city) => !selected || city.id === selected)
    .sort((first, second) => Number(Boolean(second.national)) - Number(Boolean(first.national)));
  const results = $("results");
  results.replaceChildren();
  const placeholders = cities.map(() => {
    const section = node("div");
    results.append(section);
    return section;
  });
  let next = 0, processed = 0, total = 0, failures = 0;
  $("status").textContent = "検索しています";
  async function processCities() {
    while (next < cities.length && !controller.signal.aborted) {
      const i = next++;
      const city = cities[i];
      try {
        const index = await cityIndex(city.id);
        let rows = index.filter((row) => row.state === "current" || showUnconfirmed
          || Boolean(city.acquisitionNote) && row.state === "unconfirmed");
        if (fullText && rows.length) {
          const candidates = new Set(rows.map((row) => row.id));
          const archive = await fetchJSON(`data/${city.id}/search.json.gz`, controller.signal);
          const found = new Set(archive.filter(([id, body]) => candidates.has(id) && words.every((word) => body.includes(word)))
            .map(([id]) => id));
          rows = rows.filter((row) => found.has(row.id));
        } else {
          rows = rows.filter((row) => words.every((word) => normalized(row.title).includes(word)));
        }
        if (controller.signal.aborted) return;
        total += rows.length;
        if (rows.length || !words.length) placeholders[i].replaceChildren(cityResults(city, rows, cities.length === 1, words.length > 0));
      } catch (error) {
        if (controller.signal.aborted) return;
        failures++;
        placeholders[i].textContent = `${city.name}の検索データを読み込めませんでした。`;
      }
      processed++;
      $("status").textContent = `${number.format(total)}件 · 収録先 ${processed}/${cities.length}`;
    }
  }
  await Promise.all([processCities(), processCities(), processCities()]);
  if (controller.signal.aborted) return;
  $("status").textContent = (words.length ? `検索結果 ${number.format(total)}件` : "保存済みの例規を収録先ごとに表示しています。")
    + (failures ? ` · 読み込みに失敗した収録先 ${failures}件` : "");
}

function versionName(version, row) {
  const kind = version.id === row.version ? states[row.state] : variants[version.variant] || "旧版";
  return `${version.asOf || version.firstSeen.slice(0, 10)} · ${kind}`;
}

function textBlocks(data) {
  return [...data.blocks, ...data.tables.flatMap((table, i) =>
    [`表 ${i + 1}`, ...table.map((row) => row.map(([text, height, width]) =>
      `${text}${height !== 1 || width !== 1 ? `（${height}行×${width}列）` : ""}`).join(" ／ "))])];
}

function diffBlocks(before, after) {
  let start = 0, oldEnd = before.length, newEnd = after.length;
  while (start < oldEnd && start < newEnd && before[start] === after[start]) start++;
  while (oldEnd > start && newEnd > start && before[oldEnd - 1] === after[newEnd - 1]) { oldEnd--; newEnd--; }
  const old = before.slice(start, oldEnd), latest = after.slice(start, newEnd);
  if ((old.length + 1) * (latest.length + 1) > 1_000_000) {
    return [...old.map((text) => ["removed", text]), ...latest.map((text) => ["added", text])];
  }
  const width = latest.length + 1;
  const scores = new Uint32Array((old.length + 1) * width);
  for (let i = old.length - 1; i >= 0; i--) {
    for (let j = latest.length - 1; j >= 0; j--) {
      const cell = i * width + j;
      scores[cell] = old[i] === latest[j] ? 1 + scores[cell + width + 1] : Math.max(scores[cell + 1], scores[cell + width]);
    }
  }
  const changed = [];
  for (let i = 0, j = 0; i < old.length || j < latest.length;) {
    const cell = i * width + j;
    if (i < old.length && j < latest.length && old[i] === latest[j]) { i++; j++; }
    else if (i < old.length && (j === latest.length || scores[cell + width] >= scores[cell + 1])) changed.push(["removed", old[i++]]);
    else changed.push(["added", latest[j++]]);
  }
  return changed;
}

function saveMarkdown(city, row, version) {
  const escape = (text) => text.replace(/[\\`*_\[\]<>|]/g, "\\$&");
  const attribution = city.national ? [`- 出典 ${nationalPublisher(version)}の公開本文を整形して収録`] : [];
  const lines = [`# ${escape(version.title)}`, "", `- ${city.national ? "収録先" : "自治体"} ${city.name}`, `- 版 ${versionName(version, row)}`,
    `- 公布・制定日 ${version.published || "不明"}`, `- 施行日 ${version.effective || "不明"}`,
    `- 公式収録時点 ${version.asOf || "不明"}`, `- 取得確認日時 ${formatTime(version.checked)}`,
    `- 原典 <${version.url}>`, ...attribution, `- 添付 ${version.attachments}点`, "", ...textBlocks(version).map(escape)];
  const file = new Blob([lines.join("\n\n") + "\n"], {type: "text/markdown;charset=utf-8"});
  const url = URL.createObjectURL(file);
  const anchor = link("", url);
  const name = version.title.replace(/[<>:"/\\|?*\x00-\x1f]/g, "＿").slice(0, 110);
  anchor.download = `${name}_${version.asOf || version.firstSeen.slice(0, 10)}_${version.id.slice(0, 8)}.md`;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

function reader(city, row, versions, version) {
  const card = node("article", null, "reader-card");
  card.append(node("p", city.name, "metadata"), node("h1", version.title));
  const actions = node("div", null, "actions");
  const versionLabel = node("label", "表示する版");
  const versionSelect = node("select");
  versions.forEach((item) => {
    const option = node("option", versionName(item, row));
    option.value = item.id;
    option.selected = item.id === version.id;
    versionSelect.append(option);
  });
  versionLabel.append(versionSelect);
  versionSelect.addEventListener("change", () => { location.hash = detailLink(city.id, row.id, versionSelect.value); });
  const download = node("button", "この版をMarkdownで保存");
  download.addEventListener("click", () => saveMarkdown(city, row, version));
  actions.append(versionLabel, download, originalLink(version));
  card.append(actions);
  const details = node("dl", null, "details");
  if (city.national) {
    details.append(node("dt", "出典"), node("dd", `${nationalPublisher(version)}の公開本文を整形して収録`));
  }
  for (const [label, value] of [["公布・制定日", version.published], ["施行日", version.effective],
    ["公式収録時点", version.asOf], ["取得確認日時", formatTime(version.checked)], ["添付", `${version.attachments}点`]]) {
    details.append(node("dt", label), node("dd", value || "不明"));
  }
  card.append(details);
  if (versions.length > 1) {
    const compare = node("details");
    const choices = node("select");
    choices.setAttribute("aria-label", "比較元の版");
    for (const item of versions.filter((item) => item.id !== version.id)) {
      const option = node("option", versionName(item, row));
      option.value = item.id;
      choices.append(option);
    }
    const show = node("button", "差分を表示");
    const output = node("div");
    const controls = node("div", null, "actions");
    controls.append(choices, show);
    compare.append(node("summary", "ほかの版と比較"), controls, output);
    show.addEventListener("click", () => {
      const other = versions.find((item) => item.id === choices.value);
      const differences = diffBlocks(textBlocks(other), textBlocks(version));
      const list = node("ul", null, "diff");
      for (const [kind, text] of differences) list.append(node("li", `${kind === "added" ? "＋" : "−"} ${text}`, kind));
      output.replaceChildren(node("p", `${versionName(other, row)} → ${versionName(version, row)}`),
        differences.length ? list : node("p", "本文と別表に差分はありません。"));
      if (other.assetHash !== version.assetHash) output.append(node("p", "添付の保存内容に変更があります。"));
    });
    card.append(compare);
  }
  const body = node("section", null, "text");
  body.append(node("h2", "本文"));
  const fragment = document.createDocumentFragment();
  for (const text of version.blocks) fragment.append(node("p", text));
  if (version.tables.length) fragment.append(node("h2", "別表"));
  for (const data of version.tables) {
    const wrapper = node("div", null, "table");
    const table = node("table");
    const tableBody = node("tbody");
    for (const row of data) {
      const tr = node("tr");
      for (const [text, height, width] of row) {
        const cell = node("td", text);
        cell.rowSpan = height;
        cell.colSpan = width;
        tr.append(cell);
      }
      tableBody.append(tr);
    }
    table.append(tableBody);
    wrapper.append(table);
    fragment.append(wrapper);
  }
  body.append(fragment);
  card.append(body);
  return card;
}

async function showLocation() {
  const request = ++displayRequest;
  const params = new URLSearchParams(location.hash.slice(1));
  const law = params.get("law");
  const failures = params.get("failures");
  $("catalogue").hidden = Boolean(law || failures);
  $("document").hidden = !(law || failures);
  if (!law && !failures) return;
  $("reader").replaceChildren(node("p", "保存版を読み込んでいます"));
  try {
    if (failures) {
      const city = manifest.municipalities.find((entry) => entry.id === failures);
      if (!city) throw new Error("収録先が見つかりません");
      const [items, index] = await Promise.all([fetchJSON(`data/${city.id}/failures.json?v=0.9.19`), cityIndex(city.id)]);
      if (request !== displayRequest) return;
      const card = node("section", null, "reader-card");
      card.append(node("h1", `${city.name}の取得失敗`), node("p", `${number.format(items.length)}件`),
        node("p", "記録に位置や名称が残っていないものは未確認と表示します。"));
      const list = node("ul", null, "failure-list");
      for (const item of items) {
        const row = node("li");
        row.append(node("p", `${item.title} ｜ ${item.label || "取得失敗"} ｜ ${item.target}`, "failure-target"));
        const details = node("details");
        details.append(node("summary", "失敗の詳細"), node("p", `${formatTime(item.failedAt)} ｜ ${item.reason}`, "failure-reason"));
        row.append(details, originalLink(item));
        if (index.some((entry) => entry.id === item.id)) row.append(" ｜ ", link("前回の保存版", detailLink(city.id, item.id)));
        list.append(row);
      }
      card.append(list);
      if (!items.length) card.append(node("p", "取得失敗はありません。"));
      $("reader").replaceChildren(card);
      window.scrollTo(0, 0);
      return;
    }
    const [municipality, id, extra] = law.split("/");
    const city = manifest.municipalities.find((entry) => entry.id === municipality);
    if (!city || extra !== undefined || !/^[a-f0-9]{24}$/.test(id)) throw new Error("例規が見つかりません");
    const [index, data] = await Promise.all([cityIndex(city.id), fetchJSON(`data/${city.id}/records/${id}.json.gz`)]);
    const row = index.find((entry) => entry.id === id);
    const version = data.versions.find((entry) => entry.id === (params.get("v") || row?.version));
    if (!row || !version) throw new Error(params.get("v")
      ? "指定された版は公開していません。旧版の確認はローカルアプリの版履歴をご利用ください。"
      : "保存版が見つかりません");
    if (request !== displayRequest) return;
    $("reader").replaceChildren(reader(city, row, data.versions, version));
    window.scrollTo(0, 0);
  } catch (error) {
    if (request === displayRequest) $("reader").replaceChildren(node("p", error.message));
  }
}

try {
  manifest = await fetchJSON("data/manifest.json?v=20261211-latest");
  const count = manifest.municipalities.reduce((sum, city) => sum + city.count, 0);
  $("edition").textContent = `${manifest.municipalities.length}収録先 · 保存版 ${number.format(count)}件`;
  const bytes = manifest.municipalities.reduce((sum, city) => sum + (city.downloadBytes || 0), 0);
  $("download-all-info").textContent = `公開中の全${manifest.municipalities.length}収録先・${number.format(count)}件（約${number.format(Math.ceil(bytes / 1_000_000))} MB）。検索条件にかかわらず、前回保存版・現行未確認も含みます。添付画像等は原典を参照してください。`;
  $("download-all").disabled = count === 0;
  $("download-all").addEventListener("click", downloadEverything);
  $("cancel-download-all").addEventListener("click", () => allDownload?.abort());
  const select = $("municipality");
  for (const [label, national] of [["大阪府内", false], ["国", true]]) {
    const group = node("optgroup");
    group.label = label;
    for (const city of manifest.municipalities.filter((entry) => Boolean(entry.national) === national)) {
      const option = node("option", city.name);
      option.value = city.id;
      group.append(option);
    }
    if (group.children.length) select.append(group);
  }
  const selected = new URLSearchParams(location.search).get("municipality");
  select.value = manifest.municipalities.some((entry) => entry.id === selected) ? selected : "";
  $("search").addEventListener("submit", search);
  $("search").querySelector("button").disabled = false;
  window.addEventListener("hashchange", showLocation);
  await Promise.all([showLocation(), search()]);
} catch (error) {
  $("status").textContent = "公開データを読み込めませんでした。ページを再読み込みしてください。";
}
