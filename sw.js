// 一笔的 service worker：离线可用 + 安卓"分享到一笔"。路径都相对于注册范围（GitHub Pages 在子目录下）
const SHELL = "shell-v1";
const BASE = new URL(self.registration.scope).pathname; // 例如 /quick_ledger/

// 首页引用的 JS、CSS 一起缓存：只缓存首页的话，第一次断网打开会白屏（2026-12-14 测试发现）
async function cacheShell(html) {
  const assets = [...html.matchAll(/(?:src|href)="([^"]+\/assets\/[^"]+)"/g)].map((m) => m[1]);
  const c = await caches.open(SHELL);
  await c.addAll([BASE + "manifest.webmanifest", BASE + "icon-192.png", ...assets]);
}

/** 存首页和它用到的文件。先存文件，再换首页：存到一半断了，手上还是完整的旧版，不会打开是白的 */
async function save(r) {
  const page = r.clone();
  await cacheShell(await r.text());
  await (await caches.open(SHELL)).put(BASE, page);
}

self.addEventListener("install", (e) => {
  e.waitUntil(fetch(BASE).then(save));
  self.skipWaiting();
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== SHELL && k !== "share").map((k) => caches.delete(k)))).then(() => self.clients.claim()),
  );
});

async function share(req) {
  const form = await req.formData();
  const c = await caches.open("share");
  const img = form.get("image");
  if (img && typeof img !== "string") await c.put("/shared-image", new Response(img));
  const text = [form.get("title"), form.get("text")].filter((x) => typeof x === "string" && x).join("\n");
  if (text) await c.put("/shared-text", new Response(text));
  return Response.redirect(BASE + "?share=1", 303);
}

self.addEventListener("fetch", (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (url.origin !== location.origin || !url.pathname.startsWith(BASE)) return; // AI 接口、汇率、同域名下别的项目都不经过这里
  if (req.method === "POST" && url.pathname === BASE + "share") return e.respondWith(share(req));
  if (req.method !== "GET") return;
  // 页面本身（含"有没有新版本"的检查）：先联网拿新的。断网、或者 3 秒还没回应（信号差），先用存好的那份；
  // 网上的后来到了就存起来，下次打开用（2026-12-25：原来一直白屏等，12 秒才回就等 12 秒）。只有 /assets/ 下带哈希的文件走缓存优先
  if (req.mode === "navigate" || url.pathname === BASE || url.pathname === BASE + "index.html") {
    // 新版本发布后，首页换了新的文件名，顺手缓存新文件。
    // shortcut: 旧版本的文件不清理，缓存会随发布次数慢慢变大；哪天占用明显了再按版本清理
    let saving;
    const online = fetch(req).then((r) => {
      if (r.ok) saving = save(r.clone()); // 先复制好：返回给页面的那份会被读走
      return r;
    });
    const saved = () => caches.match(BASE, { ignoreVary: true });
    e.waitUntil(online.then(() => saving).catch(() => {}));
    e.respondWith(Promise.race([online.catch(saved), new Promise((ok) => setTimeout(ok, 3000)).then(saved).then((r) => r || online)]));
    return;
  }
  // 带哈希的静态文件永不变，缓存优先；抠图工具、语音模型（public/ 下，文件名带版本或模型名）也走这里，用过一次以后不用网
  e.respondWith(
    // ignoreVary：脚本请求带 Origin 头、预缓存时不带，服务器回 Vary: Origin 时会对不上
    caches.match(req, { ignoreVary: true }).then(
      (hit) =>
        hit ||
        fetch(req).then((r) => {
          // 必须在交给页面之前复制：页面一开始读，再复制就会失败（2026-12-22 发现，之前这里的缓存从没写进去过）
          if (r.ok) {
            const copy = r.clone();
            caches.open(SHELL).then((c) => c.put(req, copy)).catch(() => {});
          }
          return r;
        }),
    ),
  );
});
