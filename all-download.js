// Join the existing Markdown ZIPs without inflating or recompressing their contents.
// ZIP layout: https://pkware.cachefly.net/webdocs/casestudies/APPNOTE.TXT (4.3).
const MAX32 = 0xffffffff;
const invalid = () => new Error("公開ZIPを確認できませんでした。ページを再読み込みしてから再操作してください。");

export class MarkdownZip {
  constructor() {
    this.files = new Set();
    this.locals = [];
    this.directories = [];
    this.offset = 0;
    this.directorySize = 0;
  }

  add(buffer, city) {
    const bytes = new Uint8Array(buffer);
    const view = new DataView(buffer);
    let end = -1;
    for (let pos = bytes.length - 22; pos >= Math.max(0, bytes.length - 65557); pos--) {
      if (view.getUint32(pos, true) === 0x06054b50 && pos + 22 + view.getUint16(pos + 20, true) === bytes.length) {
        end = pos;
        break;
      }
    }
    if (end < 0 || view.getUint16(end + 4, true) || view.getUint16(end + 6, true)) throw invalid();
    const count = view.getUint16(end + 10, true);
    const size = view.getUint32(end + 12, true);
    const start = view.getUint32(end + 16, true);
    if (count !== city.count || count !== view.getUint16(end + 8, true) || count === 65535
        || start + size !== end || bytes.length !== city.downloadBytes) throw invalid();
    if (this.files.size + count >= 65535 || this.offset + start + this.directorySize + size + 22 >= MAX32) {
      throw new Error("一括ZIPの容量上限を超えています。団体名の横のDLをご利用ください。");
    }
    const directory = bytes.slice(start, end);
    const headers = new DataView(directory.buffer);
    const names = new Set();
    const decoder = new TextDecoder("utf-8", {fatal: true});
    let pos = 0;
    for (let index = 0; index < count; index++) {
      if (pos + 46 > size || headers.getUint32(pos, true) !== 0x02014b50) throw invalid();
      const flags = headers.getUint16(pos + 8, true);
      const method = headers.getUint16(pos + 10, true);
      const compressed = headers.getUint32(pos + 20, true);
      const length = headers.getUint16(pos + 28, true);
      const next = pos + 46 + length + headers.getUint16(pos + 30, true) + headers.getUint16(pos + 32, true);
      const local = headers.getUint32(pos + 42, true);
      if (next > size || flags & 1 || ![0, 8].includes(method) || headers.getUint16(pos + 34, true)
          || compressed === MAX32 || headers.getUint32(pos + 24, true) === MAX32 || local + 30 > start) throw invalid();
      const name = decoder.decode(directory.subarray(pos + 46, pos + 46 + length));
      if (!name.startsWith(city.name + "/") || !name.endsWith(".md") || name.includes("\\")
          || name.split("/").some((part) => !part || part === ".." || part === ".")
          || this.files.has(name) || names.has(name)) throw invalid();
      if (view.getUint32(local, true) !== 0x04034b50 || view.getUint16(local + 6, true) !== flags
          || view.getUint16(local + 8, true) !== method || view.getUint16(local + 26, true) !== length) throw invalid();
      const content = local + 30 + length + view.getUint16(local + 28, true);
      if (content + compressed > start
          || decoder.decode(bytes.subarray(local + 30, local + 30 + length)) !== name) throw invalid();
      headers.setUint32(pos + 42, this.offset + local, true);
      names.add(name);
      pos = next;
    }
    if (pos !== size) throw invalid();
    for (const name of names) this.files.add(name);
    this.locals.push(new Blob([bytes.subarray(0, start)]));
    this.directories.push(directory);
    this.offset += start;
    this.directorySize += size;
  }

  finish() {
    if (!this.files.size) throw new Error("ダウンロードできる保存済み例規がありません。");
    const end = new Uint8Array(22);
    const view = new DataView(end.buffer);
    view.setUint32(0, 0x06054b50, true);
    view.setUint16(8, this.files.size, true);
    view.setUint16(10, this.files.size, true);
    view.setUint32(12, this.directorySize, true);
    view.setUint32(16, this.offset, true);
    return new Blob([...this.locals, ...this.directories, end], {type: "application/zip"});
  }
}

function checkCancelled(signal) {
  if (signal?.aborted) {
    const error = new Error("中止しました。");
    error.name = "AbortError";
    throw error;
  }
}

export async function allMarkdown(cities, {signal, progress = () => {}, fetcher = fetch} = {}) {
  const targets = cities.filter((city) => city.count > 0);
  const zip = new MarkdownZip();
  let loaded = 0;
  for (const [index, city] of targets.entries()) {
    checkCancelled(signal);
    if (!/^[a-z0-9-]+$/.test(city.id) || !Number.isSafeInteger(city.count) || !city.downloadBytes) throw invalid();
    progress({done: index, total: targets.length, name: city.name, loaded});
    const response = await fetcher(`data/${city.id}/markdown.zip`, {signal, cache: "no-store"});
    if (!response.ok) throw new Error(`${city.name}のZIPを読み込めませんでした（HTTP ${response.status}）。再操作してください。`);
    const buffer = await response.arrayBuffer();
    checkCancelled(signal);
    zip.add(buffer, city);
    loaded += buffer.byteLength;
    progress({done: index + 1, total: targets.length, name: city.name, loaded});
  }
  checkCancelled(signal);
  return zip.finish();
}
